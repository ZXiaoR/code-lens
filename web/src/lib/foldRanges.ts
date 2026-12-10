/**
 * Stateless VS Code indentation-based folding fallback (used only when no Tree-sitter AST
 * fold ranges are returned for an unknown/plain file extension).
 * Because it inspects per-line indentation without stateful quote/comment lexing,
 * an unusual token on one line can never corrupt folding for subsequent lines.
 */
export function computeFoldRanges(lines: string[]): Map<number, number> {
  const ranges = new Map<number, number>()
  if (lines.length < 3) return ranges

  const nonEmpty: Array<{ lineNum: number; indent: number; isClosingOnly: boolean }> = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (!trimmed) continue
    let col = 0
    for (let k = 0; k < raw.length; k++) {
      if (raw[k] === ' ') col++
      else if (raw[k] === '\t') col += 4 - (col % 4)
      else break
    }
    const isClosingOnly = /^[\]})]+[,;]?$/.test(trimmed)
    nonEmpty.push({ lineNum: i + 1, indent: col, isClosingOnly })
  }

  for (let idx = 0; idx < nonEmpty.length - 1; idx++) {
    const cur = nonEmpty[idx]
    const next = nonEmpty[idx + 1]
    if (cur.isClosingOnly || next.indent <= cur.indent) continue

    let endLine = next.lineNum
    for (let j = idx + 1; j < nonEmpty.length; j++) {
      const sub = nonEmpty[j]
      if (sub.indent > cur.indent) {
        endLine = sub.lineNum
      } else if (sub.indent === cur.indent && sub.isClosingOnly) {
        endLine = sub.lineNum
        break
      } else {
        break
      }
    }
    if (endLine > cur.lineNum) {
      ranges.set(cur.lineNum, endLine)
    }
  }

  return ranges
}

export function getTopLevelFoldStarts(ranges: Map<number, number>): number[] {
  const entries = Array.from(ranges.entries()).sort((a, b) => a[0] - b[0])
  const top: number[] = []
  let coveredUntil = 0
  for (const [start, end] of entries) {
    if (start > coveredUntil) {
      top.push(start)
      coveredUntil = end
    }
  }
  return top
}
