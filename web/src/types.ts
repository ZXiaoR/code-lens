export interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  children?: TreeNode[]
}

export interface TokenUsage {
  input: number
  cachedInput: number
  output: number
  total: number
  estimated: boolean
}

export interface KeyLineNote {
  line: string
  startLine: number
  endLine: number
  note: string
}

export interface ParentGroupInfo {
  id: string
  symbol: string
  kind: 'function' | 'class'
  startLine: number
  endLine: number
  partIndex: number
  partCount: number
}

export interface CodeSegment {
  startLine: number
  endLine: number
  parentGroup?: ParentGroupInfo
  importance?: 'core' | 'normal' | 'trivial'
  title: string
  category: string
  color: string
  tint: string
  note: string
  why?: string
  keyLines?: KeyLineNote[]
  pitfalls?: string[]
  points?: string[]
  pending?: boolean
}

export interface FileAnnotation {
  summary: string
  flow?: string
  provider: string
  elapsedMs?: number
  usage?: TokenUsage
  prompt?: string
  analyzedAt?: string
  overviewKind?: 'quick' | 'full'
  guideEvidence?: { startLine: number; endLine: number; symbol?: string | null }[]
  complete?: boolean
  completedCount?: number
  totalCount?: number
  segments: CodeSegment[]
}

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
  ollamaStatus?: OllamaStatus
  recommendedModel?: string
  recentRepos?: RecentRepoItem[]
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
}

export interface AtlasResponse {
  staticInfo: RepoStaticInfo
  atlas: RepoAtlasData | null
  cached: boolean
}
