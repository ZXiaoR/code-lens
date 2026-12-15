import type { EmbeddedLanguage, ParentGroup } from '../../shared/api.js'

type SourceScope = Omit<ParentGroup, 'partIndex' | 'partCount'>
export type LocalNote = 'import' | 'comment' | 'constant' | 'type' | 'reexport'
export interface RawAtom {
  localNote?: LocalNote
  exportKind?: 'default' | 'named'
  symbols?: string[]
  startLine: number
  endLine: number
  kind: string
  symbol?: string | null
  scope?: SourceScope | null
}
export interface AtomicUnit extends RawAtom {
  referenceLines?: number[]
  chars: number
  isThin: boolean
}
export interface SourceBlock {
  localNote?: LocalNote
  exportKind?: 'default' | 'named'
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
  bindingLine?: number
  imported?: AstImport
}
interface AstImport { local: string; imported: string; spec: string; declaration: string }
export interface AstContext {
  definitions: AstDefinition[]
  references: AstReference[]
  exports?: { name: string; local: string; line: number; spec?: string }[]
  controlFlow: { line: number; depth: number }[]
}
export interface OutlineSymbol { name: string; line: number; kind: 'fn' | 'class' | 'type' }
export interface AstAnalysis {
  embeddedLanguages?: EmbeddedLanguage[]
  hasAst: boolean
  hasErrors: boolean
  foldRanges: [number, number][]
  outline: OutlineSymbol[]
  rawAtoms: RawAtom[] | null
  context?: AstContext
}
