import { useMemo } from 'react'
import type { FileResponse } from '../../types'
import { detectLanguage, highlightCodeLine } from '../../lib/highlight'
import { computeFileIndentGuides } from '../../lib/indentGuides'
import { extractFileSymbols, linkifySymbolsInHtml } from '../../lib/symbolJump'

export function useReaderSource(file: FileResponse | null) {
  const lines = useMemo(() => (file ? file.content.split('\n') : []), [file?.content])
  const language = useMemo(() => (file ? detectLanguage(file.path) : null), [file?.path])
  const symbolIndex = useMemo(
    () => (file ? extractFileSymbols(file.content, file.outline) : null),
    [file?.content, file?.outline],
  )
  const highlightedLines = useMemo(
    () =>
      lines.map((line, i) => {
        const base = highlightCodeLine(line, language)
        return symbolIndex ? linkifySymbolsInHtml(base, i + 1, symbolIndex) : base
      }),
    [lines, language, symbolIndex],
  )
  const indentGuides = useMemo(() => computeFileIndentGuides(lines), [lines])

  const baseSegments = file?.annotation?.segments ?? file?.skeleton?.segments

  return { lines, symbolIndex, highlightedLines, indentGuides, baseSegments }
}
