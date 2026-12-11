import { useMemo, useState, useEffect, useCallback } from 'react'
import type { CodeSegment, FileResponse } from '../../types'
import { computeFoldRanges, getTopLevelFoldStarts } from '../../lib/foldRanges'

export function useReaderFolding(file: FileResponse | null, lines: string[], baseSegments: CodeSegment[] | undefined) {
  const [foldedLines, setFoldedLines] = useState<Set<number>>(new Set())
  useEffect(() => { setFoldedLines(new Set()) }, [file?.path])
  const foldRanges = useMemo(() => {
    const base =
      file?.foldRanges && file.foldRanges.length > 0
        ? new Map<number, number>(file.foldRanges)
        : computeFoldRanges(lines)
    if (baseSegments) {
      for (const seg of baseSegments) {
        if (seg.category === 'setup' && seg.startLine === 1 && seg.endLine > 2 && !base.has(1)) {
          base.set(1, seg.endLine)
        }
      }
    }
    return base
  }, [lines, file?.foldRanges, baseSegments])

  const topLevelFoldStarts = useMemo(() => getTopLevelFoldStarts(foldRanges), [foldRanges])

  const visibleLineSet = useMemo(() => {
    const set = new Set<number>()
    let hiddenUntil = 0
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1
      if (ln <= hiddenUntil) continue
      set.add(ln)
      const foldEnd = foldRanges.get(ln)
      if (foldEnd && foldEnd > ln && foldedLines.has(ln)) {
        hiddenUntil = Math.max(hiddenUntil, foldEnd)
      }
    }
    return set
  }, [lines.length, foldRanges, foldedLines])

  const unfoldRange = useCallback(
    (startLine: number, endLine: number) => {
      setFoldedLines((prev) => {
        if (prev.size === 0) return prev
        let changed = false
        const next = new Set(prev)
        for (const fStart of prev) {
          const fEnd = foldRanges.get(fStart)
          if (fEnd && fStart <= endLine && fEnd >= startLine) {
            next.delete(fStart)
            changed = true
          }
        }
        return changed ? next : prev
      })
    },
    [foldRanges],
  )

  const toggleLineFold = useCallback((startLine: number) => {
    setFoldedLines((prev) => {
      const next = new Set(prev)
      if (next.has(startLine)) next.delete(startLine)
      else next.add(startLine)
      return next
    })
  }, [])

  const canFoldAny = topLevelFoldStarts.length > 0
  const isAllFolded =
    topLevelFoldStarts.length > 0 && topLevelFoldStarts.every((ln) => foldedLines.has(ln))

  const toggleFoldAll = () => {
    if (topLevelFoldStarts.length === 0) return
    if (isAllFolded) setFoldedLines(new Set())
    else setFoldedLines(new Set(topLevelFoldStarts))
  }

  return { foldedLines, setFoldedLines, foldRanges, visibleLineSet, topLevelFoldStarts, unfoldRange, toggleLineFold, canFoldAny, isAllFolded, toggleFoldAll }
}
