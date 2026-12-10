const REGEX_PRECEDING_CHARS = new Set([
  '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '~', '^', '%', '<', '>',
])

function canStartRegex(line: string, slashIdx: number): boolean {
  let k = slashIdx - 1
  while (k >= 0 && (line[k] === ' ' || line[k] === '\t')) k--
  if (k < 0) return true
  if (REGEX_PRECEDING_CHARS.has(line[k])) return true
  const before = line.slice(0, k + 1)
  return /\b(?:return|case|throw|typeof|void|delete|in|of|yield|await)$/.test(before)
}

function skipRegexLiteral(line: string, slashIdx: number): number {
  let i = slashIdx + 1
  let inCharClass = false
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') {
      inCharClass = true
    } else if (ch === ']') {
      inCharClass = false
    } else if (ch === '/' && !inCharClass) {
      i++
      while (i < line.length && /[a-z]/i.test(line[i])) i++
      return i
    }
    i++
  }
  return -1
}

/**
 * Computes IDE-style foldable line ranges (1-based `startLine -> endLine`) for:
 * - Brace/bracket/paren blocks (`if`, `else`, `for`, `while`, `switch`, `try/catch`, functions, classes, structs, Go `import (...)`, JSX `return (...)`, arrays/objects)
 * - Multi-line signatures (`func foo(\n...\n) {` or `if (\n...\n) {`) merged onto the opening line
 * - Multi-line block comments (`/* ... *\/`) and consecutive line-comment groups (3+ lines)
 * - Indentation blocks (`def ...:`, `if ...:`, `for ...:`, YAML keys) for Python/YAML
 */
export function computeFoldRanges(lines: string[]): Map<number, number> {
  const ranges = new Map<number, number>()
  if (lines.length < 3) return ranges

  const setRange = (start: number, end: number) => {
    if (end <= start) return
    const prev = ranges.get(start)
    if (!prev || end > prev) {
      ranges.set(start, end)
    }
  }

  interface OpenTok {
    ch: '{' | '[' | '('
    line: number
  }

  const stack: OpenTok[] = []
  let inBlockComment = false
  let blockCommentStart = 0
  let inTripleQuote: '"""' | "'''" | null = null
  let inBacktick = false

  let commentRunStart = 0
  let commentRunEnd = 0
  const flushCommentRun = () => {
    if (commentRunStart > 0 && commentRunEnd - commentRunStart >= 2) {
      setRange(commentRunStart, commentRunEnd)
    }
    commentRunStart = 0
    commentRunEnd = 0
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1
    const line = lines[idx]
    const trimmed = line.trim()

    if (!inBlockComment && !inTripleQuote && !inBacktick) {
      if (trimmed.startsWith('//') || (trimmed.startsWith('#') && !trimmed.startsWith('#!'))) {
        if (commentRunStart === 0) commentRunStart = lineNum
        commentRunEnd = lineNum
        continue
      }
      flushCommentRun()
    } else {
      flushCommentRun()
    }

    let closedMultilineParenStart = 0

    let i = 0
    while (i < line.length) {
      if (inBlockComment) {
        const closeIdx = line.indexOf('*/', i)
        if (closeIdx === -1) break
        if (lineNum - blockCommentStart >= 2) {
          setRange(blockCommentStart, lineNum)
        }
        inBlockComment = false
        i = closeIdx + 2
        continue
      }

      if (inTripleQuote) {
        const closeIdx = line.indexOf(inTripleQuote, i)
        if (closeIdx === -1) break
        inTripleQuote = null
        i = closeIdx + 3
        continue
      }

      if (inBacktick) {
        const ch = line[i]
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '`') {
          inBacktick = false
        }
        i++
        continue
      }

      const ch = line[i]
      const next = line[i + 1]

      if (ch === '/' && next === '/') break
      if (ch === '#') break

      if (ch === '/' && next === '*') {
        inBlockComment = true
        blockCommentStart = lineNum
        i += 2
        continue
      }

      // Regex literal `/.../`
      if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(line, i)) {
        const afterRe = skipRegexLiteral(line, i)
        if (afterRe !== -1) {
          i = afterRe
          continue
        }
      }

      if (
        (ch === '"' && next === '"' && line[i + 2] === '"') ||
        (ch === "'" && next === "'" && line[i + 2] === "'")
      ) {
        inTripleQuote = (ch + ch + ch) as '"""' | "'''"
        i += 3
        continue
      }

      if (ch === '"' || ch === "'") {
        const quote = ch
        i++
        while (i < line.length) {
          if (line[i] === '\\') {
            i += 2
            continue
          }
          if (line[i] === quote) {
            i++
            break
          }
          i++
        }
        continue
      }

      if (ch === '`') {
        inBacktick = true
        i++
        continue
      }

      if (ch === '(' || ch === '[') {
        stack.push({ ch, line: lineNum })
      } else if (ch === '{') {
        const effectiveStart = closedMultilineParenStart > 0 ? closedMultilineParenStart : lineNum
        if (closedMultilineParenStart > 0 && ranges.get(closedMultilineParenStart) === lineNum) {
          ranges.delete(closedMultilineParenStart)
        }
        stack.push({ ch: '{', line: effectiveStart })
      } else if (ch === ')' || ch === ']' || ch === '}') {
        const expected = ch === ')' ? '(' : ch === ']' ? '[' : '{'
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].ch === expected) {
            const open = stack[s]
            stack.length = s

            if (ch === ')' && lineNum > open.line) {
              if (closedMultilineParenStart === 0 || open.line < closedMultilineParenStart) {
                closedMultilineParenStart = open.line
              }
              if (lineNum - open.line >= 2) {
                setRange(open.line, lineNum)
              }
            } else if (ch === ']' && lineNum - open.line >= 2) {
              setRange(open.line, lineNum)
            } else if (ch === '}' && lineNum > open.line) {
              const restOfLine = line.slice(i + 1).trim()
              const continuesChain = /^(?:else|catch|finally|except|elif)\b/.test(restOfLine)
              const endLine = continuesChain ? lineNum - 1 : lineNum
              if (endLine > open.line && (lineNum - open.line >= 2 || continuesChain)) {
                setRange(open.line, endLine)
              }
            }
            break
          }
        }
      }

      i++
    }
  }
  flushCommentRun()

  const indentOf = (s: string): number => {
    let col = 0
    for (let k = 0; k < s.length; k++) {
      if (s[k] === ' ') col++
      else if (s[k] === '\t') col += 4 - (col % 4)
      else break
    }
    return col
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1
    if (ranges.has(lineNum)) continue
    const raw = lines[idx]
    const stripped = raw.replace(/#.*$/, '').trimEnd()
    if (!stripped || !stripped.endsWith(':')) continue
    const baseIndent = indentOf(raw)
    let lastBodyLine = 0
    for (let j = idx + 1; j < lines.length; j++) {
      const sub = lines[j]
      if (sub.trim().length === 0) continue
      const subIndent = indentOf(sub)
      if (subIndent <= baseIndent) break
      lastBodyLine = j + 1
    }
    if (lastBodyLine >= lineNum + 1) {
      setRange(lineNum, lastBodyLine)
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
