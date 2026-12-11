import type { AnalysisMode, AnalysisEvent, FileAnnotation, PromptConfig, ContextStats, Importance, DependencyFile } from '../../shared/api.js'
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
  seed?: FileAnnotation | null
  loadCheckpoint?: () => FileAnnotation | null | Promise<FileAnnotation | null>
  onCheckpoint?: (value: FileAnnotation) => void | Promise<void>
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
export interface BatchPayload extends ContextStats {
  batch: SourceBlock[]
  userContent: string
}
export interface DependencyDefinition extends AstDefinition {
  path: string
  code: string
  via?: string
  importSource?: string
}
export interface AnalysisContext {
  relPath: string
  content: string
  blocks: SourceBlock[]
  dependencies: Map<number, { definitions: DependencyDefinition[]; unresolved: string[]; enclosure: string }>
  manifest: DependencyFile[]
  unresolvedImports: string[]
  hasAst: boolean
  complexity: Map<number, { branches: number; depth: number }>
}
