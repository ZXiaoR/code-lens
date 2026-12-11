import type { OllamaStatus } from '../../shared/api.js'
export class ModelOutputError extends Error {}

export function getOllamaBaseUrl() {
  return (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '')
}

export function formatOllamaHttpError(status: number, errText: string, model: string) {
  let msg = String(errText || '').trim()
  try { msg = JSON.parse(msg)?.error || msg } catch {}
  if (status === 404 || /not found/i.test(msg)) {
    return `本地尚未安装模型 "${model}"，请先在终端执行：ollama pull ${model}`
  }
  return `Ollama 服务返回异常 (${status})：${String(msg).slice(0, 220)}`
}

interface ChatOptions {
  baseUrl: string
  model: string
  prompt: string
  userContent: string
  numCtx: number
  numPredict: number
  temperature?: number
  format?: object | 'json'
  signal?: AbortSignal
  formatHttpError?: (status: number, message: string, model: string) => string
}

// Keep AbortError intact even if cancellation happens while consuming the body.
// Transport/HTTP failures are never retried as malformed model output.
export async function requestOllamaChat({ baseUrl, model, prompt, userContent, numCtx, numPredict,
  temperature = 0.15, format, signal, formatHttpError = formatOllamaHttpError }: ChatOptions) {
  signal?.throwIfAborted()
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model, stream: false, think: false, keep_alive: '15m',
        ...(format ? { format } : {}),
        messages: [{ role: 'system', content: prompt }, { role: 'user', content: userContent }],
        options: { temperature, num_ctx: numCtx, num_predict: numPredict } }),
    })
    if (!res.ok) throw new OllamaRequestError(formatHttpError(res.status, await res.text(), model))
    let data
    try { data = await res.json() }
    catch (error) {
      if (error instanceof SyntaxError) throw new OllamaRequestError('Ollama 返回了无效的响应 JSON')
      throw error
    }
    signal?.throwIfAborted()
    if (data?.error) throw new OllamaRequestError(formatHttpError(500, String(data.error), model))
    if (typeof data?.message?.content !== 'string') throw new OllamaRequestError('Ollama 响应缺少 message.content')
    return data
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.name === 'AbortError' || error instanceof OllamaRequestError) throw error
    throw new OllamaRequestError(`无法连接本地 Ollama (${baseUrl})，请先确认 ollama serve 正在运行`)
  }
}
export class OllamaRequestError extends Error {}

export async function inspectOllamaStatus(preferredModel = 'qwen3:14b'): Promise<{ status: OllamaStatus; models: string[]; selectedModel: string }> {
  try {
    const res = await fetch(`${getOllamaBaseUrl()}/api/tags`, {
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) {
      return { status: 'offline', models: [], selectedModel: preferredModel }
    }
    const data = await res.json()
    const models = (data?.models || []).map((m) => m.name).filter(Boolean)
    if (models.length === 0) {
      return { status: 'no_models', models: [], selectedModel: preferredModel }
    }
    const selectedModel = models.includes(preferredModel) ? preferredModel : models[0]
    return { status: 'ready', models, selectedModel }
  } catch {
    return { status: 'offline', models: [], selectedModel: preferredModel }
  }
}

export async function listOllamaModels(fallbackModel) {
  const info = await inspectOllamaStatus(fallbackModel)
  return info.models
}
