import type {
  ApiError,
  AtlasResponse,
  BrowseDirsResponse,
  ClearCacheRequest,
  ClearCacheResponse,
  AnalysisMode,
  AnalyzeStreamEvent,
  AnalyzeFileRequest,
  AnalyzeFileResponse,
  AskBlockRequest,
  AskBlockResponse,
  GenerateAtlasRequest,
  ModuleGuideRequest,
  ApiResponseMap,
  SwitchRepoRequest,
  SwitchRepoResponse,
  ResolveImportResponse,
  FileResponse,
  MetaResponse,
  PromptConfig,
  PromptsResponse,
  TreeResponse,
  UsageResponse,
} from '../../../shared/api.js'
export type { AnalysisMode, AnalyzeStreamEvent, AskBlockRequest as AskBlockParams } from '../../../shared/api.js'

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json()
  if (!res.ok) {
    throw new Error((data as Partial<ApiError>)?.error || `HTTP ${res.status}`)
  }
  return data as T
}

export async function fetchMeta(): Promise<MetaResponse> {
  return jsonOrThrow(await fetch('/api/meta'))
}

export async function browseDirs(dir?: string): Promise<BrowseDirsResponse> {
  const qs = dir ? `?dir=${encodeURIComponent(dir)}` : ''
  return jsonOrThrow(await fetch(`/api/browse-dirs${qs}`))
}

export async function switchRepo(targetPath: string): Promise<SwitchRepoResponse> {
  return jsonOrThrow(
    await fetch('/api/switch-repo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath } satisfies SwitchRepoRequest),
    }),
  )
}

export async function fetchTree(provider: string): Promise<TreeResponse> {
  return jsonOrThrow(await fetch(`/api/tree?provider=${encodeURIComponent(provider)}`))
}

export async function clearProjectCache(rootDir: string): Promise<ClearCacheResponse> {
  return jsonOrThrow(await fetch('/api/cache/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rootDir } satisfies ClearCacheRequest),
  }))
}

export async function fetchFile(relPath: string, provider: string): Promise<FileResponse> {
  return jsonOrThrow(
    await fetch(
      `/api/file?path=${encodeURIComponent(relPath)}&provider=${encodeURIComponent(provider)}`,
    ),
  )
}

export async function analyzeFile(
  relPath: string,
  provider: string,
  force = false,
): Promise<AnalyzeFileResponse> {
  return jsonOrThrow(
    await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: relPath, provider, force } satisfies AnalyzeFileRequest),
    }),
  )
}

export async function analyzeFileStream(
  relPath: string,
  provider: string,
  force = false,
  opts: { signal?: AbortSignal; onEvent: (evt: AnalyzeStreamEvent) => void; mode?: AnalysisMode; targetStartLine?: number },
): Promise<void> {
  const res = await fetch('/api/analyze-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts.signal,
    body: JSON.stringify({ path: relPath, provider, force, mode: opts.mode || 'overview', targetStartLine: opts.targetStartLine } satisfies AnalyzeFileRequest),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as Partial<ApiError>)?.error || `HTTP ${res.status}`)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new Error('浏览器不支持流式响应')

  const decoder = new TextDecoder()
  let buffer = ''
  let completed = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let sepIdx = buffer.indexOf('\n\n')
      while (sepIdx !== -1) {
        const frame = buffer.slice(0, sepIdx)
        buffer = buffer.slice(sepIdx + 2)
        for (const line of frame.split('\n')) {
          if (line.startsWith('data: ')) {
            const raw = line.slice(6).trim()
            if (!raw) continue
            const evt = JSON.parse(raw) as AnalyzeStreamEvent
            if (evt.type === 'error') {
              throw new Error(evt.error || '分析失败')
            }
            if (evt.type === 'done') completed = true
            opts.onEvent(evt)
          }
        }
        sepIdx = buffer.indexOf('\n\n')
      }
    }
    if (!completed) throw new Error('分析连接已中断，可重新发起以继续已保存的进度')
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function resolveImport(from: string, spec: string): Promise<string | null> {
  const res = await fetch(
    `/api/resolve-import?from=${encodeURIComponent(from)}&spec=${encodeURIComponent(spec)}`,
  )
  if (!res.ok) return null
  const data = (await res.json()) as ResolveImportResponse
  return data.path ?? null
}

export async function resolveSymbol(
  from: string,
  spec: string,
  symbol: string,
): Promise<Required<ResolveImportResponse> | null> {
  const res = await fetch(
    `/api/resolve-import?from=${encodeURIComponent(from)}&spec=${encodeURIComponent(spec)}&symbol=${encodeURIComponent(symbol)}`,
  )
  if (!res.ok) return null
  const data = (await res.json()) as ResolveImportResponse
  if (!data.path) return null
  return { path: data.path, symbol: data.symbol || symbol }
}

export async function fetchUsage(): Promise<UsageResponse> {
  return jsonOrThrow(await fetch('/api/usage'))
}

export async function fetchPrompts(): Promise<PromptsResponse> {
  return jsonOrThrow(await fetch('/api/prompts'))
}

export async function savePrompts(cfg: PromptConfig): Promise<PromptsResponse> {
  return jsonOrThrow(
    await fetch('/api/prompts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    }),
  )
}

export async function fetchAtlas(provider: string, includeTree = false): Promise<AtlasResponse> {
  return jsonOrThrow(await fetch(`/api/atlas?provider=${encodeURIComponent(provider)}${includeTree ? '&includeTree=1' : ''}`))
}

export async function generateAtlas(provider: string, force = false, signal?: AbortSignal): Promise<AtlasResponse> {
  return jsonOrThrow(
    await fetch('/api/atlas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, force } satisfies GenerateAtlasRequest),
      signal,
    }),
  )
}

export async function generateModuleGuide(params: ModuleGuideRequest, signal?: AbortSignal): Promise<ApiResponseMap['/api/module-guide']> {
  return jsonOrThrow(await fetch('/api/module-guide', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal,
  }))
}

export async function askAboutBlock(params: AskBlockRequest, signal?: AbortSignal): Promise<AskBlockResponse> {
  return jsonOrThrow(
    await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal,
    }),
  )
}
