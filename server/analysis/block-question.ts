import type { AskBlockRequest } from '../../shared/api.js'
import { getOllamaBaseUrl, requestOllamaChat, ModelOutputError } from '../llm/ollama-client.js'
import { runModelTask } from '../llm/model-tasks.js'
import { DEFAULT_PROMPTS } from './prompts.js'

type AskBlockOptions = Omit<AskBlockRequest, 'path' | 'provider'> & {
  relPath: string
  code: string
  model: string
  askPrompt?: string
  signal?: AbortSignal
}

export async function askAboutBlockWithOllama({
  relPath,
  fileSummary,
  fileFlow,
  blockTitle,
  startLine,
  endLine,
  code,
  question,
  model,
  askPrompt,
  signal,
}: AskBlockOptions) {
  const startedAt = Date.now()
  const baseUrl = getOllamaBaseUrl()
  const numbered = code
    .split('\n')
    .map((l, i) => `L${startLine + i}| ${l}`)
    .join('\n')

  const systemPrompt = askPrompt || DEFAULT_PROMPTS.ask

  const userContent = [
    `【文件】${relPath}`,
    fileSummary ? `【文件摘要】${fileSummary}` : '',
    fileFlow ? `【主流程】${fileFlow}` : '',
    blockTitle ? `【当前区块】${blockTitle} (L${startLine}-L${endLine})` : '',
    ``,
    `【代码片段】`,
    numbered,
    ``,
    `【用户追问】${question}`,
  ]
    .filter(Boolean)
    .join('\n')

  return runModelTask(async () => {
    const data = await requestOllamaChat({ baseUrl, model, prompt: systemPrompt, userContent,
      numCtx: 8192, numPredict: 1024, temperature: 0.2, signal })
    if (data.done_reason === 'length') throw new ModelOutputError(`区块追问输出达到上限，被截断（模型 ${model}）`)
    if (!data.message.content.trim()) throw new ModelOutputError(`区块追问返回空内容（模型 ${model}）`)
    const answer = String(data?.message?.content || '').trim()
    const elapsedMs = Date.now() - startedAt
    const input = Number(data?.prompt_eval_count || 0)
    const output = Number(data?.eval_count || 0)
    const estIn = Math.ceil((systemPrompt.length + userContent.length) / 3.5)
    const estOut = Math.ceil(answer.length / 3.5)
    const usage =
      input > 0 || output > 0
        ? { input, cachedInput: 0, output, total: input + output, estimated: false }
        : { input: estIn, cachedInput: 0, output: estOut, total: estIn + estOut, estimated: true }

    return { answer, elapsedMs, usage, prompt: `${systemPrompt}\n\n${userContent}` }
  }, { signal })
}
