import { useMemo } from 'react'
import type { CodeSegment, ParentGroup } from '../../types'
import type { extractFileSymbols } from '../../lib/symbolJump'
import type { VisibleCardItem } from './types'

const ACCENT_CYCLE = ['#4f46e5', '#0284c7', '#059669', '#d97706', '#7c3aed']

export function useReaderSegments({ baseSegments, symbolIndex, lines, foldRanges, visibleLineSet, showNotes }: {
  baseSegments: CodeSegment[] | undefined; symbolIndex: ReturnType<typeof extractFileSymbols> | null
  lines: string[]; foldRanges: Map<number, number>; visibleLineSet: Set<number>; showNotes: boolean
}) {
  const enrichedSegments = useMemo(() => {
    const rawSegs = baseSegments
    if (!rawSegs || rawSegs.length === 0) return []
    if (!symbolIndex || !rawSegs.some((s) => !s.parentGroup)) return rawSegs
    let enriched: CodeSegment[] | null = null
    for (const sym of symbolIndex.outline) {
      if (sym.kind !== 'fn' && sym.kind !== 'class') continue
      const rawLine = lines[sym.line - 1] || ''
      if (/^\s/.test(rawLine)) continue
      const bodyEnd = foldRanges.get(sym.line)
      if (!bodyEnd || bodyEnd <= sym.line) continue

      const source = enriched ?? rawSegs
      const idxs: number[] = []
      // Segments cover the file in order. Only visit cards inside this fold.
      let lo = 0, hi = source.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (source[mid].endLine < sym.line) lo = mid + 1
        else hi = mid
      }
      for (let i = lo; i < source.length && source[i].startLine <= bodyEnd; i++) {
        if (!source[i].parentGroup) idxs.push(i)
      }
      if (idxs.length >= 2) {
        enriched ??= rawSegs.slice()
        const gStart = enriched[idxs[0]].startLine
        const gEnd = enriched[idxs[idxs.length - 1]].endLine
        const gid = `auto-${sym.line}-${bodyEnd}`
        const gKind: ParentGroup['kind'] = sym.kind === 'class' ? 'class' : 'function'
        idxs.forEach((segIdx, partIdx) => {
          const parentGroup: ParentGroup = {
            id: gid,
            symbol: sym.name,
            kind: gKind,
            startLine: gStart,
            endLine: gEnd,
            partIndex: partIdx + 1,
            partCount: idxs.length,
          }
          enriched![segIdx] = { ...source[segIdx], parentGroup }
        })
      }
    }
    return enriched ?? rawSegs
  }, [baseSegments, symbolIndex, lines, foldRanges])

  const visibleCards = useMemo<VisibleCardItem[]>(() => {
    const out: VisibleCardItem[] = []
    let prevNonTrivialColor = ''
    let cycleIdx = 0

    for (const seg of enrichedSegments) {
      let firstVisibleNonBlank = 0
      let lastVisibleNonBlank = 0
      let visibleNonBlankCount = 0

      const maxLine = Math.min(lines.length, seg.endLine)
      for (let ln = Math.max(1, seg.startLine); ln <= maxLine; ln++) {
        if (!visibleLineSet.has(ln)) continue
        if ((lines[ln - 1] || '').trim().length > 0) {
          if (firstVisibleNonBlank === 0) firstVisibleNonBlank = ln
          lastVisibleNonBlank = ln
          visibleNonBlankCount++
        }
      }

      if (visibleNonBlankCount === 0) continue

      let accentColor = '#94a3b8'
      if (seg.importance !== 'trivial') {
        const preferred =
          seg.color && seg.color !== '#94a3b8'
            ? seg.color
            : ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
        if (preferred === prevNonTrivialColor) {
          cycleIdx++
          let candidate = ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
          if (candidate === prevNonTrivialColor) {
            cycleIdx++
            candidate = ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
          }
          accentColor = candidate
        } else {
          accentColor = preferred
        }
        prevNonTrivialColor = accentColor
        cycleIdx++
      }

      const segLen = seg.endLine - seg.startLine + 1
      const tailFolded = !visibleLineSet.has(maxLine)
      const codeFolded = tailFolded && visibleNonBlankCount <= 3 && segLen > 4

      out.push({
        seg,
        segKey: `${seg.startLine}-${seg.endLine}`,
        accentColor,
        firstVisibleLine: firstVisibleNonBlank,
        lastVisibleLine: lastVisibleNonBlank,
        codeFolded,
      })
    }
    return out
  }, [enrichedSegments, visibleLineSet, lines])

  const lineAccentByLine = useMemo(() => {
    if (!showNotes || !visibleCards.length) return
    const map = new Map<number, string>()
    for (const item of visibleCards) {
      if (item.seg.importance === 'trivial' && !item.seg.pending) continue
      for (let ln = item.seg.startLine; ln <= item.seg.endLine; ln++) {
        map.set(ln, item.accentColor)
      }
    }
    return map
  }, [showNotes, visibleCards])

  return { visibleCards, lineAccentByLine }
}
