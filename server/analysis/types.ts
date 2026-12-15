import type { AnalysisMode, AnalysisEvent, BatchDeltaEvent, PromptConfig, Importance } from '../../shared/api.js'
import type { FileCheckpoint, CheckpointDelta, DependencyFile, DependencyResolution } from '../storage/cache.js'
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
  onIncompleteUsage?: (usage: FileCheckpoint['usage'], prompt: string) => void
  onCheckpoint?: (value: FileCheckpoint, moreBatches?: boolean) => void | Promise<void>
  onCheckpointDelta?: (value: CheckpointDelta) => void | Promise<void>
  onBatchDelta?: (event: BatchDeltaEvent) => void
  onProgress?: (event: AnalysisEvent) => void
}
export interface ModelBlock {
  id: number
  title: string
  role: string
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
