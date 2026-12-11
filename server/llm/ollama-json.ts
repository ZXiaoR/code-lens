import { DEFAULT_CONTEXT_BUDGET, ContextBudgetError, estimateTokens } from './budget.js'

import { ModelOutputError, requestOllamaChat, formatOllamaHttpError } from './ollama-client.js'
export { ModelOutputError } from './ollama-client.js'

export interface OllamaJsonOptions {
  baseUrl: string
  model: string
  prompt: string
  userContent: string
  numPredict?: number
  fixedNumCtx?: number
  signal?: AbortSignal
  stage?: string
  validate?: (value: any) => boolean
  onUsage?: (input: number, cached: number, output: number, promptLength: number, userLength: number, rawLength: number) => void
  schema?: object
  maxOutputTokens?: number
  formatHttpError?: (status: number, message: string, model: string) => string
}

function extractJson(raw) {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/i)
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
  signal, stage = '文件分析', validate = () => true, onUsage, schema,
  maxOutputTokens = DEFAULT_CONTEXT_BUDGET.maxOutputTokens,
  formatHttpError = formatOllamaHttpError,
}: OllamaJsonOptions) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted()
    const budget = Math.min(maxOutputTokens, numPredict * (attempt + 1))
    const system = prompt + (attempt
      ? '\n上次输出未通过校验。请重新输出完整 JSON 对象，正确转义字符串中的引号和换行，数组元素间必须有逗号。文字简洁，不要省略结尾括号，不要输出额外文字。'
      : '')
    const estTokens = estimateTokens(system + userContent) + estimateTokens(JSON.stringify(schema || {})) + 256
    const numCtx = fixedNumCtx || DEFAULT_CONTEXT_BUDGET.numCtx
    if (estTokens + budget + DEFAULT_CONTEXT_BUDGET.safetyTokens > numCtx) {
      throw new ContextBudgetError(`${stage}超过上下文预算（估算输入 ${estTokens}，输出 ${budget}，上下文 ${numCtx}）；未发送截断源码`)
    }
    const data = await requestOllamaChat({ baseUrl, model, signal, prompt: system, userContent,
      numCtx, numPredict: budget, format: schema || 'json', formatHttpError })
    signal?.throwIfAborted()
    const raw = typeof data?.message?.content === 'string' ? data.message.content : ''
    onUsage?.(Number(data?.prompt_eval_count || 0), Number(data?.prompt_eval_cached_count || 0),
      Number(data?.eval_count || 0), system.length, userContent.length, raw.length)
    try {
      // A truncated answer can still contain a complete nested object: never
      // accept that object as the full result even if it happens to parse.
      if (data.done_reason === 'length') throw new Error(`输出达到 ${budget} tokens 上限，被截断`)
      const parsed = extractJson(raw)
      if (!validate(parsed)) throw new Error('JSON 字段结构或区块编号不完整')
      return { parsed, inputTokens: Number(data.prompt_eval_count || 0), outputTokens: Number(data.eval_count || 0),
        doneReason: data.done_reason || 'unknown', numCtx }
    } catch (err) {
      lastError = new ModelOutputError(`${stage}失败：${err.message}（模型 ${model}，结束原因 ${data.done_reason || '未知'}）`)
      // Do not log source or the complete model response.
      console.warn(`[code-lens] ${lastError.message}；尝试 ${attempt + 1}/2；响应长度 ${raw.length}`)
    }
  }
  throw lastError
}
