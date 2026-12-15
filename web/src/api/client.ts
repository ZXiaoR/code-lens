import type {
  ApiError,
  HomeAtlasResponse,
  BrowseDirsResponse,
  ClearCacheRequest,
  ClearCacheResponse,
  AnalysisMode,
  AnalyzeStreamEvent,
  BatchDeltaEvent,
  FileAnnotation,
  AnalyzeFileRequest,
  AskBlockRequest,
  AskBlockResponse,
  ApiResponseMap,
  SwitchRepoRequest,
  SwitchRepoResponse,
  ResolveImportResponse,
  SourceVersion,
  FileResponse,
  MetaResponse,
  PromptConfig,
  PromptsResponse,
  TreeResponse,
  UsageResponse,
} from '../../../shared/api.js'
export type { AnalysisMode, AnalyzeStreamEvent } from '../../../shared/api.js'

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json()
  if (!res.ok) {
    throw new Error((data as Partial<ApiError>)?.error || `HTTP ${res.status}`)
  }
  return data as T
}

function repoUrl(route: string, params: Record<string, string>, repoKey?: string) {
  const query = new URLSearchParams(params)
  if (repoKey !== undefined) query.set('repoKey', repoKey)
  return query.size ? route + '?' + query : route
}

export async function fetchMeta(repoKey?: string): Promise<MetaResponse> {
  return jsonOrThrow(await fetch(repoUrl('/api/meta', {}, repoKey)))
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

export async function fetchTree(provider: string, repoKey?: string): Promise<TreeResponse> {
  return jsonOrThrow(await fetch(repoUrl('/api/tree', { provider }, repoKey)))
}

export async function clearProjectCache(rootDir: string): Promise<ClearCacheResponse> {
  return jsonOrThrow(await fetch('/api/cache/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rootDir } satisfies ClearCacheRequest),
  }))
}

export async function fetchFile(relPath: string, provider: string, repoKey?: string): Promise<FileResponse> {
  const file = await jsonOrThrow<FileResponse>(await fetch(repoUrl('/api/file', { path: relPath, provider }, repoKey)))
  if (file.path !== relPath || (repoKey && (file.repoKey !== repoKey || !file.fileHash))) {
    throw new Error('文件版本与当前项目不符，请刷新页面后重试')
  }
  return file
}

export class StaleAnalysisError extends Error {}

export async function analyzeFileStream(
  relPath: string,
  provider: string,
  force = false,
  opts: { signal?: AbortSignal; onEvent: (evt: AnalyzeStreamEvent) => void; mode?: AnalysisMode; targetStartLine?: number; version?: SourceVersion },
): Promise<void> {
  const res = await fetch('/api/analyze-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts.signal,
    body: JSON.stringify({ path: relPath, provider, force, mode: opts.mode || 'overview', targetStartLine: opts.targetStartLine,
      repoKey: opts.version?.repoKey, fileHash: opts.version?.fileHash, batchDeltas: true } satisfies AnalyzeFileRequest),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    if (res.status === 409) throw new StaleAnalysisError(data.error || '文件已变化，请重新打开')
    throw new Error((data as Partial<ApiError>)?.error || `HTTP ${res.status}`)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new Error('浏览器不支持流式响应')

  const decoder = new TextDecoder()
  let buffer = ''
  let completed = false
  let current: FileAnnotation | undefined
  let nextBatch = 1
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
            let evt = JSON.parse(raw) as AnalyzeStreamEvent | BatchDeltaEvent
            if (evt.type === 'batch-delta') {
              if (!current || evt.batchIndex !== nextBatch) throw new Error('精读进度不连续，请重新打开文件')
              const { changes, resetOverview, ...progress } = evt.delta
              const segments = current.segments.slice()
              for (const { index, segment } of changes) {
                const old = segments[index]
                if (!old || old.startLine !== segment.startLine || old.endLine !== segment.endLine) {
                  throw new Error('精读段落已变化，请重新打开文件')
                }
                segments[index] = segment
              }
              evt = { type: 'batch', batchIndex: evt.batchIndex, totalBatches: evt.totalBatches,
                annotation: { ...current, ...progress, segments,
                  ...(resetOverview && { summary: '', flow: '', overviewKind: undefined, guideEvidence: [] }) } }
            }
            if (evt.type === 'init' || evt.type === 'batch') current = evt.annotation
            if (evt.type === 'batch') nextBatch = evt.batchIndex + 1
            if (evt.type === 'error') {
              if (evt.stale) throw new StaleAnalysisError(evt.error)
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

async function resolveTarget(from: string, spec: string, version?: SourceVersion, symbol?: string) {
  const params: Record<string, string> = { from, spec }
  if (symbol) params.symbol = symbol
  if (version?.fileHash) params.fileHash = version.fileHash
  const res = await fetch(repoUrl('/api/resolve-import', params, version?.repoKey))
  if (res.status === 404) return null
  return jsonOrThrow<ResolveImportResponse>(res)
}

export async function resolveImport(from: string, spec: string, version?: SourceVersion): Promise<string | null> {
  return (await resolveTarget(from, spec, version))?.path ?? null
}

export async function resolveSymbol(
  from: string,
  spec: string,
  symbol: string,
  version?: SourceVersion,
): Promise<(ResolveImportResponse & { symbol: string }) | null> {
  const data = await resolveTarget(from, spec, version, symbol)
  if (!data?.path) return null
  return { ...data, symbol: data.symbol || symbol }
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

export async function fetchFacts(repoHash: string, q: string, page: number, signal?: AbortSignal, repoKey?: string): Promise<ApiResponseMap['/api/facts']> {
  const url = repoUrl('/api/facts', { repoHash, section: 'symbols', q, page: String(page) }, repoKey)
  return jsonOrThrow(await fetch(url, { signal }))
}

export async function fetchAtlas(provider: string, includeTree = false, repoKey?: string): Promise<HomeAtlasResponse> {
  const params: Record<string, string> = { provider }
  if (includeTree) params.includeTree = '1'
  return jsonOrThrow(await fetch(repoUrl('/api/atlas', params, repoKey)))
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
