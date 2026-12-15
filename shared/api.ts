// JSON-serializable API contracts shared by the browser and local server.
// Keep Node APIs, React state, AST nodes and analysis execution options out.
export type AnalysisMode = 'overview' | 'section' | 'full'
export type Importance = 'core' | 'normal' | 'trivial'
export interface ParentGroup {
  id: string
  symbol: string
  kind: string
  startLine: number
  endLine: number
  partIndex: number
  partCount: number
}
export interface TreeNode { name: string; path: string; type: 'dir' | 'file'; children?: TreeNode[] }
export interface KeyLine {
  line: string
  startLine: number
  endLine: number
  note: string
}
export interface CodeSegment {
  startLine: number
  endLine: number
  parentGroup?: ParentGroup
  importance: Importance
  title: string
  category: string
  color: string
  note: string
  why?: string
  keyLines?: KeyLine[]
  pitfalls?: string[]
  pending?: boolean
  /** Older cached annotations may contain bullet notes. */
  points?: string[]
}
export interface TokenUsage {
  input: number
  cachedInput: number
  output: number
  total: number
  estimated: boolean
}
export interface GuideEvidence { startLine: number; endLine: number; symbol: string | null }
export interface FileOverview {
  summary: string
  flow: string
  overviewKind?: 'quick' | 'full'
  guideEvidence?: GuideEvidence[]
}
export interface FileAnnotation extends FileOverview {
  provider: string
  segments: CodeSegment[]
  usage: TokenUsage
  elapsedMs: number
  completedCount: number
  totalCount: number
  complete: boolean
}
export type AnalysisEvent =
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'init'; annotation: FileAnnotation; totalBatches: number }
  | { type: 'queued'; position: number }
  | { type: 'summarizing'; kind: 'quick' | 'full' }
  | { type: 'batch'; batchIndex: number; totalBatches: number; annotation: FileAnnotation }

// Only opted-in HTTP clients receive deltas. UI consumers still see full snapshots.
export interface BatchDelta extends Pick<FileAnnotation, 'usage' | 'elapsedMs' | 'completedCount' | 'complete'> {
  resetOverview?: boolean
  changes: { index: number; segment: CodeSegment }[]
}
export interface BatchDeltaEvent {
  type: 'batch-delta'
  batchIndex: number
  totalBatches: number
  delta: BatchDelta
}

/** Source line is one-based. Column is a zero-based UTF-16 offset. */
export type SymbolLink = { line: number; column: number; name: string } &
  ({ targetLine: number } | { spec: string; symbol: string })

export interface FileOutlineSymbol {
  name: string
  line: number
  kind: 'fn' | 'class' | 'type'
}

export interface FileSkeleton {
  segments: CodeSegment[]
  totalCount: number
}

export interface EmbeddedLanguage {
  startLine: number
  endLine: number
  language: 'javascript' | 'typescript' | 'tsx' | 'css' | 'scss'
}

/** Stable repository identity plus the exact source snapshot opened by the reader. */
export interface SourceVersion {
  repoKey: string
  fileHash: string
}

export interface FileResponse extends SourceVersion {
  embeddedLanguages?: EmbeddedLanguage[]
  parseStatus?: 'parsed' | 'partial' | 'fallback'
  path: string
  content: string
  totalLines: number
  cached: boolean
  annotation: FileAnnotation | null
  skeleton?: FileSkeleton
  foldRanges?: [number, number][]
  outline?: FileOutlineSymbol[]
  symbolLinks?: SymbolLink[]
}

export interface RecentRepoItem {
  path: string
  name: string
}

export type OllamaStatus = 'ready' | 'no_models' | 'offline'

export interface MetaResponse {
  rootDir: string
  repoKey: string
  repoName: string
  defaultProvider: string
  availableProviders: string[]
  ollamaStatus: OllamaStatus
  recommendedModel: string
  recentRepos: RecentRepoItem[]
}

export interface BrowseDirsResponse {
  currentDir: string
  parentDir: string | null
  subdirs: { name: string; path: string }[]
}

export interface TreeResponse {
  tree: TreeNode[]
  cachedPaths: string[]
}

export interface UsageEntry {
  ts: string
  repo: string
  repoKey?: string
  startLine?: number
  endLine?: number
  path: string
  provider: string
  elapsedMs?: number
  usage?: TokenUsage
  prompt?: string
}

export interface UsageResponse {
  currentRepo?: { rootDir: string; key: string }
  totalTokens: number
  todayTokens: number
  totalCalls: number
  byProvider: Record<string, number>
  entries: UsageEntry[]
}

export interface PromptConfig {
  block: string
  overview: string
  ask: string
}

export interface PromptPreset {
  id: string
  name: string
  prompts: Partial<PromptConfig>
}

export interface PromptsResponse {
  current: PromptConfig
  defaults: PromptConfig
  presets: PromptPreset[]
  isCustom: boolean
}

export interface RepoFactPage {
  total: number
  limit: number
  items: ({ section: 'symbols'; file: string } & FileOutlineSymbol)[]
}

export interface HomeAtlasResponse {
  staticInfo: {
    repoName: string
    repoHash: string
    totalCodeFiles: number
    stack: string[]
    summary: string
    facts: { extensions: { name: string; count: number }[] }
  }
  /** GET with includeTree=1 shares the same repository snapshot with the sidebar. */
  fileTree?: TreeResponse
}

export interface ApiError { error: string }
// Legacy callers may omit both fields. The reader always supplies the pair.
export interface AnalyzeFileRequest extends Partial<SourceVersion> {
  path: string
  batchDeltas?: boolean
  provider?: string
  force?: boolean
  mode?: AnalysisMode
  targetStartLine?: number
}
export interface AnalyzeFileResponse { cached: boolean; annotation: FileAnnotation }
export type AnalyzeStreamEvent = AnalysisEvent
  | ({ type: 'done' } & AnalyzeFileResponse)
  | ({ type: 'error'; stale?: boolean } & ApiError)
export interface SwitchRepoRequest { path: string }
export interface SwitchRepoResponse { rootDir: string; repoKey: string; repoName: string; recentRepos: RecentRepoItem[] }
export interface ClearCacheRequest { rootDir: string }
export interface ClearCacheResponse { removed: number }
export interface ResolveImportResponse { path: string; symbol?: string; line?: number }
export interface AskBlockRequest extends Partial<SourceVersion> {
  path: string
  startLine: number
  endLine: number
  blockTitle?: string
  fileSummary?: string
  fileFlow?: string
  question: string
  provider: string
}
export interface AskBlockResponse { answer: string; elapsedMs: number; usage: TokenUsage }

// Every JSON success response has a single contract for both HTTP producers
// and clients. Errors use ApiError; streaming progress uses AnalyzeStreamEvent.
export interface ApiResponseMap {
  '/api/meta': MetaResponse
  '/api/browse-dirs': BrowseDirsResponse
  '/api/switch-repo': SwitchRepoResponse
  '/api/tree': TreeResponse
  '/api/file': FileResponse
  '/api/resolve-import': ResolveImportResponse
  '/api/usage': UsageResponse
  '/api/prompts': PromptsResponse
  '/api/atlas': HomeAtlasResponse
  '/api/facts': RepoFactPage
  '/api/cache/clear': ClearCacheResponse
  '/api/ask': AskBlockResponse
}

export interface ApiRequestMap {
  '/api/analyze-stream': AnalyzeFileRequest
  '/api/switch-repo': SwitchRepoRequest
  '/api/cache/clear': ClearCacheRequest
  '/api/ask': AskBlockRequest
  '/api/prompts': PromptConfig
}
