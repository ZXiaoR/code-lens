import type {
  AtlasResponse,
  BrowseDirsResponse,
  CodeSegment,
  FileAnnotation,
  FileResponse,
  MetaResponse,
  PromptConfig,
  PromptsResponse,
  RecentRepoItem,
  TreeResponse,
  UsageResponse,
} from '../types'

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json()
  if (!res.ok) {
    throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`)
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

export async function switchRepo(targetPath: string): Promise<{
  rootDir: string
  repoName: string
  recentRepos: RecentRepoItem[]
}> {
  return jsonOrThrow(
    await fetch('/api/switch-repo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath }),
    }),
  )
}

export async function fetchTree(provider: string): Promise<TreeResponse> {
  return jsonOrThrow(await fetch(`/api/tree?provider=${encodeURIComponent(provider)}`))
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
): Promise<{ cached: boolean; annotation: FileAnnotation }> {
  return jsonOrThrow(
    await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: relPath, provider, force }),
    }),
  )
}

export type AnalysisMode = 'overview' | 'section' | 'full'

export type AnalyzeStreamEvent =
  | { type: 'init'; segments: CodeSegment[]; totalBatches: number; skippedCount?: number; annotation?: FileAnnotation; mode?: AnalysisMode }
  | { type: 'queued'; position: number }
  | { type: 'summarizing'; kind?: 'quick' | 'full' }
  | {
      type: 'overview'
      summary: string
      flow: string
      segments?: CodeSegment[]
      totalBatches?: number
      annotation?: FileAnnotation
    }
  | { type: 'batch'; batchIndex: number; totalBatches: number; segments: CodeSegment[]; annotation?: FileAnnotation }
  | { type: 'done'; cached: boolean; annotation: FileAnnotation }
  | { type: 'error'; error: string }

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
    body: JSON.stringify({ path: relPath, provider, force, mode: opts.mode || 'overview', targetStartLine: opts.targetStartLine }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new Error('浏览器不支持流式响应')

  const decoder = new TextDecoder()
  let buffer = ''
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
          opts.onEvent(evt)
        }
      }
      sepIdx = buffer.indexOf('\n\n')
    }
  }
}

export async function resolveImport(from: string, spec: string): Promise<string | null> {
  const res = await fetch(
    `/api/resolve-import?from=${encodeURIComponent(from)}&spec=${encodeURIComponent(spec)}`,
  )
  if (!res.ok) return null
  const data = (await res.json()) as { path?: string }
  return data.path ?? null
}

export async function resolveSymbol(
  from: string,
  spec: string,
  symbol: string,
): Promise<{ path: string; symbol: string } | null> {
  const res = await fetch(
    `/api/resolve-import?from=${encodeURIComponent(from)}&spec=${encodeURIComponent(spec)}&symbol=${encodeURIComponent(symbol)}`,
  )
  if (!res.ok) return null
  const data = (await res.json()) as { path?: string; symbol?: string }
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

export async function fetchAtlas(provider: string): Promise<AtlasResponse> {
  return jsonOrThrow(await fetch(`/api/atlas?provider=${encodeURIComponent(provider)}`))
}

export async function generateAtlas(provider: string, force = false): Promise<AtlasResponse> {
  return jsonOrThrow(
    await fetch('/api/atlas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, force }),
    }),
  )
}

export interface AskBlockParams {
  path: string
  startLine: number
  endLine: number
  blockTitle: string
  fileSummary: string
  fileFlow: string
  question: string
  provider: string
}

export async function askAboutBlock(params: AskBlockParams): Promise<{
  answer: string
  elapsedMs: number
  usage?: { input: number; output: number; total: number; estimated: boolean }
}> {
  return jsonOrThrow(
    await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    }),
  )
}
