export class ModelOutputError extends Error {}

function extractJson(raw) {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('未找到完整 JSON 对象')
  return JSON.parse(candidate.slice(start, end + 1))
}

// Retry only model output errors. Network failures, HTTP errors and cancellation
// must retain their original meaning rather than trigger more inference requests.
export async function requestOllamaJson({
  baseUrl, model, prompt, userContent, numPredict = 1536, fixedNumCtx,
  signal, stage = '文件分析', validate = () => true, onUsage,
  formatHttpError = (status, text) => `Ollama 服务返回异常 (${status})：${text.slice(0, 220)}`,
}) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted()
    const budget = Math.min(16384, numPredict * (attempt + 1))
    const system = prompt + (attempt
      ? '\n上次输出未通过校验。请重新输出完整 JSON 对象，正确转义字符串中的引号和换行，数组元素间必须有逗号。文字简洁，不要省略结尾括号，不要输出额外文字。'
      : '')
    const estTokens = Math.ceil((system.length + userContent.length) / 2.5)
    const numCtx = Math.min(32768, Math.max(fixedNumCtx || 8192,
      Math.ceil((estTokens + budget) / 4096) * 4096))
    let res
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({
          model, stream: false, format: 'json', think: false, keep_alive: '15m',
          messages: [{ role: 'system', content: system }, { role: 'user', content: userContent }],
          options: { temperature: 0.15, num_ctx: numCtx, num_predict: budget },
        }),
      })
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err
      throw new Error(`无法连接本地 Ollama (${baseUrl})，请先在终端运行 ollama serve`)
    }
    if (!res.ok) throw new Error(formatHttpError(res.status, await res.text().catch(() => ''), model))
    const data = await res.json()
    const raw = typeof data?.message?.content === 'string' ? data.message.content : ''
    onUsage?.(Number(data?.prompt_eval_count || 0), Number(data?.prompt_eval_cached_count || 0),
      Number(data?.eval_count || 0), system.length, userContent.length, raw.length)
    try {
      // A truncated answer can still contain a complete nested object: never
      // accept that object as the full result even if it happens to parse.
      if (data.done_reason === 'length') throw new Error(`输出达到 ${budget} tokens 上限，被截断`)
      const parsed = extractJson(raw)
      if (!validate(parsed)) throw new Error('JSON 字段结构或区块编号不完整')
      return { parsed }
    } catch (err) {
      lastError = new ModelOutputError(`${stage}失败：${err.message}（模型 ${model}，结束原因 ${data.done_reason || '未知'}）`)
      // Do not log source or the complete model response.
      console.warn(`[code-lens] ${lastError.message}；尝试 ${attempt + 1}/2；响应长度 ${raw.length}`)
    }
  }
  throw lastError
}
