import { useEffect, useMemo, useState } from 'react'
import type { FileResponse } from '../../types'
import { detectLanguage, highlightCodeLine, needsHighlighter } from '../../lib/highlight'
import { computeFileIndentGuides } from '../../lib/indentGuides'
import { extractFileSymbols, linkifySymbolsInHtml } from '../../lib/symbolJump'

export function useReaderSource(file: FileResponse | null) {
  const lines = useMemo(() => (file ? file.content.split('\n') : []), [file?.content])
  const language = useMemo(() => (file ? detectLanguage(file.path) : null), [file?.path])
  const regions = file?.embeddedLanguages
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (loaded || !language || !(needsHighlighter(language) || regions?.some(r => needsHighlighter(r.language)))) return
    let active = true
    void import('../../lib/reader-languages').then(() => {
      if (active) setLoaded(true)
    }).catch(() => {}) // Source remains readable if the extra chunk is unavailable.
    return () => { active = false }
  }, [language, regions, loaded])
  const symbolIndex = useMemo(
    () => (file ? extractFileSymbols(file.content, file.outline, language, file.symbolLinks) : null),
    [file?.content, file?.outline, language, file?.symbolLinks],
  )
  const highlightedLines = useMemo(
    () => {
      let index = 0
      return lines.map((line, i) => {
        while (regions?.[index] && regions[index].endLine < i + 1) index++
        const region = regions?.[index]
        const syntax = region && region.startLine <= i + 1 ? region.language : language
        const base = highlightCodeLine(line, syntax === 'tsx' ? 'typescript' : syntax)
        return symbolIndex ? linkifySymbolsInHtml(base, i + 1, symbolIndex) : base
      })
    },
    [lines, language, symbolIndex, regions, loaded],
  )
  const indentGuides = useMemo(() => computeFileIndentGuides(lines), [lines])

  const baseSegments = file?.annotation?.segments ?? file?.skeleton?.segments

  return { lines, symbolIndex, highlightedLines, indentGuides, baseSegments }
}
