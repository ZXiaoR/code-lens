import type { CodeSegment, FileResponse } from '../../types'

export interface CodeReaderProps {
  questionReset?: number
  file: FileResponse | null
  provider: string
  ollamaReady: boolean
  recommendedModel: string
  isBusy: boolean
  statusText: string
  statusKind: '' | 'loading' | 'error'
  canCancel?: boolean
  onCancel?: () => void
  onRunGuide: (force?: boolean) => void
  onRunFull: (force?: boolean) => void
  onAnalyzeSection: (startLine: number, force?: boolean) => void
  canAnalyzeSection: boolean
  analyzingStartLine?: number
  canGoBack: boolean
  onGoBack: () => void
  onClickImport: (spec: string) => void
  onClickSymbol: (spec: string, symbol: string) => void
  jumpTarget?: { symbol?: string; line?: number; seq: number } | null
  onAddTokens: (tokens: number) => void
}

export interface VisibleCardItem {
  seg: CodeSegment
  segKey: string
  accentColor: string
  firstVisibleLine: number
  lastVisibleLine: number
  codeFolded: boolean
}

export interface HighlightRange { start: number; end: number }
