import type { AnalysisMode, AnalysisEvent, PromptConfig, Importance } from '../../shared/api.js'
import type { FileCheckpoint, DependencyFile, DependencyResolution } from '../storage/cache.js'
import type { SourceBlock, AstDefinition } from '../code/types.js'

export interface AnalyzeOptions {
  rootDir?: string
  relPath: string
  content: string
  model: string
  prompts?: Partial<PromptConfig>
  mode?: AnalysisMode
  force?: boolean
  targetStartLine?: number
  signal?: AbortSignal
  loadCheckpoint?: () => FileCheckpoint | null | Promise<FileCheckpoint | null>
  onCheckpoint?: (value: FileCheckpoint) => void | Promise<void>
  onProgress?: (event: AnalysisEvent) => void
}
export interface ModelBlock {
  id: number
  title: string
  role: string
  note?: string
  importance: Importance
  category: string
  why?: string
  keyLines?: { line: string; note: string }[]
  pitfalls?: string[]
}
export interface BatchPayload {
  numCtx: number
  batch: SourceBlock[]
  userContent: string
}
export interface DependencyDefinition extends AstDefinition {
  path: string
  code: string
  candidate?: boolean
  via?: string
  importSource?: string
}
export interface AnalysisContext {
  relPath: string
  content: string
  dependencies: Map<number, { definitions: DependencyDefinition[]; unresolved: string[]; enclosure: string }>
  manifest: DependencyFile[]
  resolutions: DependencyResolution[]
  unresolvedImports: string[]
  complexity: Map<number, { branches: number; depth: number }>
}
