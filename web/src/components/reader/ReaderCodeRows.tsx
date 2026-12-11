import type { ReactNode } from 'react'
import { applySearchMarksToHtml } from '../../lib/highlight'
import type { computeFileIndentGuides } from '../../lib/indentGuides'
import type { SearchMatchState } from '../FileSearchBar'
import type { HoveredKeyLine } from '../MarginaliaCard'
import type { HighlightRange, VisibleCardItem } from './types'
import { CodeLineRow } from './CodeLineRow'

export function ReaderCodeRows({ lines, foldRanges, foldedLines, indentGuides, searchMatches, highlightRange, hoveredKeyLine, activeCardItem,
  showNotes, hasNotes, lineAccentByLine, highlightedLines, toggleLineFold }: {
  lines: string[]; foldRanges: Map<number, number>; foldedLines: Set<number>; indentGuides: ReturnType<typeof computeFileIndentGuides>
  searchMatches: SearchMatchState; highlightRange: HighlightRange | null; hoveredKeyLine: HoveredKeyLine | null; activeCardItem: VisibleCardItem | null
  showNotes: boolean; hasNotes: boolean; lineAccentByLine: Map<number, { segKey: string; color: string }>; highlightedLines: string[]; toggleLineFold: (line: number) => void
}) {
  const rows: ReactNode[] = []
  let hiddenUntil = 0
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1
    if (lineNum <= hiddenUntil) continue

    const foldEnd = foldRanges.get(lineNum)
    const canFoldLine = foldEnd !== undefined && foldEnd > lineNum
    const isLineFolded = Boolean(canFoldLine && foldedLines.has(lineNum))
    if (isLineFolded && foldEnd) {
      hiddenUntil = Math.max(hiddenUntil, foldEnd)
    }

    const levelCount = indentGuides.levels[i] ?? 0
    const isSearchActive = searchMatches.activeLine === lineNum
    let isSearchMatch =
      !isSearchActive && searchMatches.matchedLines.has(lineNum)
    if (
      !isSearchActive &&
      !isSearchMatch &&
      isLineFolded &&
      foldEnd &&
      searchMatches.matchedLines.size > 0
    ) {
      for (let ln = lineNum + 1; ln <= foldEnd; ln++) {
        if (searchMatches.matchedLines.has(ln)) {
          isSearchMatch = true
          break
        }
      }
    }
    const isHighlighted =
      highlightRange !== null &&
      lineNum >= highlightRange.start &&
      lineNum <= highlightRange.end
    const isPreviewed =
      !isHighlighted &&
      hoveredKeyLine !== null &&
      lineNum >= hoveredKeyLine.startLine &&
      lineNum <= hoveredKeyLine.endLine
    const isCardScope =
      !isHighlighted &&
      !isPreviewed &&
      activeCardItem !== null &&
      lineNum >= activeCardItem.firstVisibleLine &&
      lineNum <= activeCardItem.lastVisibleLine

    const rowClass = isSearchActive
      ? 'search-active'
      : isSearchMatch
        ? 'search-match'
        : isHighlighted
          ? 'line-highlight'
          : isPreviewed
            ? 'line-preview'
            : isCardScope
              ? 'line-card-scope'
              : ''

    const lineAccent = showNotes && hasNotes ? lineAccentByLine.get(lineNum) : undefined
    const lineRanges = searchMatches.rangesByLine.get(lineNum)
    const baseHtml = highlightedLines[i] ?? ''
    const rowHtml = lineRanges ? applySearchMarksToHtml(baseHtml, lineRanges) : baseHtml

    rows.push(
      <CodeLineRow
        key={lineNum}
        lineNum={lineNum}
        html={rowHtml}
        indentSpanCh={levelCount * indentGuides.unit}
        canFold={canFoldLine}
        isFolded={isLineFolded}
        foldedHiddenCount={foldEnd ? foldEnd - lineNum : 0}
        rowClass={rowClass}
        accentColor={lineAccent?.color}
        onToggleFold={toggleLineFold}
      />,
    )
  }
  return rows
}
