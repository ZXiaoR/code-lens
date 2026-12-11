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
  tint: string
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
export interface DependencyFile { path: string; hash: string }
export interface GuideEvidence { startLine: number; endLine: number; symbol: string | null }
export interface FileOverview {
  summary: string
  flow: string
  overviewKind?: 'quick' | 'full'
  guideEvidence?: GuideEvidence[]
}
export interface ContextStats {
  mode: string
  estimatedInputTokens: number
  actualInputTokens?: number
  actualOutputTokens?: number
  included: string[]
  omitted: string[]
  numCtx: number
}
export interface FileAnnotation extends FileOverview {
  provider: string
  segments: CodeSegment[]
  usage: TokenUsage
  elapsedMs: number
  prompt: string
  dependencyFiles: DependencyFile[]
  unresolvedImports: string[]
  analysisVersion: number
  sourceRoot?: string
  sourcePath?: string
  completedCount: number
  totalCount: number
  complete: boolean
  contextStats: ContextStats[]
  analyzedAt: string
}
export type AnalysisEvent =
  | { type: 'init'; segments: CodeSegment[]; annotation: FileAnnotation; mode: AnalysisMode; totalBatches: number; skippedCount: number }
  | { type: 'queued'; position: number }
  | { type: 'summarizing'; kind: 'quick' | 'full' }
  | { type: 'batch'; batchIndex: number; totalBatches: number; annotation: FileAnnotation; segments: CodeSegment[] }
  | { type: 'overview'; summary: string; flow: string; annotation: FileAnnotation; segments: CodeSegment[]; totalBatches: number }

export interface FileOutlineSymbol {
  name: string
  line: number
  kind: 'fn' | 'class' | 'type'
}

export interface FileSkeleton {
  segments: CodeSegment[]
  totalCount: number
}

export interface FileResponse {
  path: string
  content: string
  totalLines: number
  hash: string
  cached: boolean
  annotation: FileAnnotation | null
  skeleton?: FileSkeleton
  foldRanges?: [number, number][]
  outline?: FileOutlineSymbol[]
}

export interface RecentRepoItem {
  path: string
  name: string
}

export type OllamaStatus = 'ready' | 'no_models' | 'offline'

export interface MetaResponse {
  rootDir: string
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
  path: string
  provider: string
  elapsedMs?: number
  usage?: TokenUsage
  prompt?: string
}

export interface UsageResponse {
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

export interface RepoStaticInfo {
  repoName: string
  repoHash: string
  totalFiles: number
  totalCodeFiles: number
  stack: string[]
  modules: { name: string; fileCount: number; codeCount: number; sampleFiles: string[] }[]
  entrypoints: { path: string; outboundCount: number }[]
  topHubs: { path: string; inboundCount: number }[]
  moduleEdges: { from: string; to: string; count: number }[]
  subPackages: { dir: string; pkgName: string; description: string; internalDeps: string[] }[]
}

export interface RepoDiagram {
  layers: {
    name: string
    nodes: { id: string; label: string; sublabel?: string; focal?: boolean }[]
  }[]
  edges: { from: string; to: string; label?: string; dashed?: boolean }[]
}

export interface RepoAtlasData {
  tagline: string
  architectureFlow: string
  diagram?: RepoDiagram | null
  modules: { name: string; role: string; keyFiles: string[] }[]
  readingPath: { title: string; path: string; focus: string }[]
  provider: string
  elapsedMs?: number
  usage?: TokenUsage
  generatedAt?: string
  prompt?: string
}

export interface AtlasResponse {
  staticInfo: RepoStaticInfo
  atlas: RepoAtlasData | null
  cached: boolean
}

export interface ApiError { error: string }
export interface AnalyzeFileRequest {
  path: string
  provider?: string
  force?: boolean
  mode?: AnalysisMode
  targetStartLine?: number
}
export interface AnalyzeFileResponse { cached: boolean; annotation: FileAnnotation }
export type AnalyzeStreamEvent = AnalysisEvent
  | ({ type: 'done' } & AnalyzeFileResponse)
  | ({ type: 'error' } & ApiError)
export interface SwitchRepoRequest { path: string }
export interface SwitchRepoResponse { rootDir: string; repoName: string; recentRepos: RecentRepoItem[] }
export interface GenerateAtlasRequest { provider?: string; force?: boolean }
export interface ResolveImportRequest { from: string; spec: string; symbol?: string }
export interface ResolveImportResponse { path: string; symbol?: string }
export interface AskBlockRequest {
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
  '/api/analyze': AnalyzeFileResponse
  '/api/resolve-import': ResolveImportResponse
  '/api/usage': UsageResponse
  '/api/prompts': PromptsResponse
  '/api/atlas': AtlasResponse
  '/api/ask': AskBlockResponse
}

export interface ApiRequestMap {
  '/api/analyze': AnalyzeFileRequest
  '/api/analyze-stream': AnalyzeFileRequest
  '/api/switch-repo': SwitchRepoRequest
  '/api/atlas': GenerateAtlasRequest
  '/api/ask': AskBlockRequest
  '/api/prompts': PromptConfig
}
