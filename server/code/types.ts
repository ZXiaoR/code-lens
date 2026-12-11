import type { ParentGroup } from '../../shared/api.js'

export type SourceScope = Omit<ParentGroup, 'partIndex' | 'partCount'>
export interface RawAtom {
  startLine: number
  endLine: number
  kind: string
  symbol?: string | null
  scope?: SourceScope | null
}
export interface AtomicUnit extends RawAtom {
  unitId: number
  isThin: boolean
  isHeavyCore: boolean
  codeLineCount: number
}
export interface SourceBlock {
  id: number
  startLine: number
  endLine: number
  kind: string
  symbol: string | null
  memberSymbols: string[]
  parentGroup: ParentGroup | null
  refs: string[]
  code: string
}
export interface AstDefinition {
  name: string
  startLine: number
  endLine: number
  owner: string | null
  functionStart: number | null
  type: string
}
export interface AstReference {
  name: string
  line: number
  owner: string | null
  functionStart: number | null
  member: boolean
  receiver?: string | null
  shadowed: boolean
}
export interface AstImport { local: string; imported: string; spec: string; declaration: string }
export interface AstContext {
  definitions: AstDefinition[]
  references: AstReference[]
  imports: AstImport[]
  controlFlow: { line: number; depth: number }[]
}
export interface OutlineSymbol { name: string; line: number; kind: 'fn' | 'class' | 'type' }
export interface AstAnalysis {
  hasAst: boolean
  foldRanges: [number, number][]
  outline: OutlineSymbol[]
  rawAtoms: RawAtom[] | null
  context?: AstContext
}
