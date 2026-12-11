import type { RawAtom } from '../types.js'
import { createDelimiterScanner } from './delimiter-scanner.js'
import { CONTROL_WORDS, isCommentOrBlank, attachLeadingComments, detectUnitParentKind, indentCols } from './atom-metadata.js'

const CLASS_METHOD_HEAD_RE =
  /^(?:(?:public|private|protected|static|readonly|override|abstract|async|pub(?:\([^)]*\))?|unsafe|const|fn|def)\s+)*(?:(?:get|set)\s+)?(?:\[[^\]]+\]|[A-Za-z_$#][\w$]*)\s*(?:<|\()/

const CLASS_ARROW_METHOD_RE =
  /^(?:(?:public|private|protected|static|readonly|override)\s+)*[A-Za-z_$#][\w$]*\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/

/**
 * Splits a single top-level unit `[startLine..endLine]` into raw indivisible syntax atoms:
 * - Classes (> 40 lines): class header/fields atom + 1 atom per complete member method (overloads attached, NEVER cut mid-method!)
 * - Very long functions (> 140 lines): clean blank-line-separated phase atoms (NEVER stranding `}`)
 * - Everything else: 1 intact atom `[startLine..endLine]`
 */
export function expandTopUnitIntoAtoms(lines: string[], startLine: number, endLine: number, kind: string): RawAtom[] {
  const len = endLine - startLine + 1
  const { parentKind, symbol, headerLine } = detectUnitParentKind(lines, startLine, endLine)

  if (parentKind === 'class') {
    if (len <= 40) {
      return [{ startLine, endLine, kind, scope: null }]
    }
  } else if (len <= 140) {
    return [{ startLine, endLine, kind, scope: null }]
  }

  const scanner = createDelimiterScanner()
  const meta = new Array(len)
  let braceDepth = 0
  let parenDepth = 0
  let bodyOpenLine = 0

  for (let idx = 0; idx < len; idx++) {
    const ln = startLine + idx
    const prevBrace = braceDepth
    const prevParen = parenDepth
    const { braceDelta, parenDelta, startedInMultiline } = scanner(lines[ln - 1])
    braceDepth = Math.max(0, braceDepth + braceDelta)
    parenDepth = Math.max(0, parenDepth + parenDelta)
    meta[idx] = { ln, prevBrace, afterBrace: braceDepth, prevParen, afterParen: parenDepth, startedInMultiline }
    if (bodyOpenLine === 0 && ln >= headerLine && braceDepth >= 1 && parenDepth === 0) {
      bodyOpenLine = ln
    }
  }

  const scopeInfo = {
    id: `grp-${startLine}-${endLine}`,
    symbol: symbol || `L${startLine}-L${endLine}`,
    kind: parentKind === 'class' ? 'class' : 'function',
    startLine,
    endLine,
  }

  // Case 1: Brace-delimited Class / Rust impl -> 1 raw atom per complete method (no premature line-count merging!)
  if (parentKind === 'class' && bodyOpenLine > 0) {
    const bodyStartIdx = bodyOpenLine - startLine + 1
    const atomicMethods: { startLine: number; endLine: number }[] = []
    let pendingOverloadStart = 0
    let floor = bodyOpenLine + 1

    let idx = bodyStartIdx
    while (idx < len) {
      const m = meta[idx]
      if (m.startedInMultiline || m.prevBrace !== 1 || m.prevParen !== 0) {
        idx++
        continue
      }
      const trimmed = lines[m.ln - 1].trim()
      if (!trimmed || trimmed.startsWith('}') || isCommentOrBlank(trimmed)) {
        idx++
        continue
      }

      const nameMatch = trimmed.match(
        /^(?:(?:public|private|protected|static|readonly|override|abstract|async|pub(?:\([^)]*\))?|unsafe|const|fn|def)\s+)*(?:(?:get|set)\s+)?([A-Za-z_$#][\w$]*)/,
      )
      const memberName = nameMatch?.[1] || ''
      const isMethodHead =
        !CONTROL_WORDS.has(memberName) &&
        (CLASS_METHOD_HEAD_RE.test(trimmed) || CLASS_ARROW_METHOD_RE.test(trimmed))

      if (!isMethodHead) {
        pendingOverloadStart = 0
        let j = idx
        while (j < len && (meta[j].afterBrace > 1 || meta[j].afterParen > 0)) {
          j++
        }
        floor = (meta[j]?.ln ?? m.ln) + 1
        idx = j + 1
        continue
      }

      const memberLeadStart = pendingOverloadStart || attachLeadingComments(lines, m.ln, floor)

      let j = idx
      let openedBody = false
      while (j < len) {
        const cur = meta[j]
        const curTrim = lines[cur.ln - 1].trim()
        if (cur.afterBrace >= 2) openedBody = true
        if (openedBody && cur.afterBrace <= 1 && cur.afterParen === 0 && !cur.startedInMultiline) {
          break
        }
        if (!openedBody && cur.afterBrace === 1 && cur.afterParen === 0 && !cur.startedInMultiline) {
          if (curTrim.endsWith(';')) break
          const nextTrim = j + 1 < len ? lines[meta[j + 1].ln - 1].trim() : ''
          if (
            !nextTrim.startsWith('{') &&
            !nextTrim.startsWith('where') &&
            !curTrim.endsWith(',') &&
            !curTrim.endsWith('->') &&
            j > idx
          ) {
            break
          }
        }
        j++
      }

      const endIdx = Math.min(j, len - 1)
      const memberEndLn = meta[endIdx].ln

      if (!openedBody) {
        pendingOverloadStart = memberLeadStart
        idx = endIdx + 1
        continue
      }

      pendingOverloadStart = 0
      atomicMethods.push({ startLine: memberLeadStart, endLine: memberEndLn })
      floor = memberEndLn + 1
      idx = endIdx + 1
    }

    if (atomicMethods.length >= 2) {
      const out: RawAtom[] = []
      const preHeaderLen = atomicMethods[0].startLine - startLine
      if (preHeaderLen >= 14) {
        out.push({ startLine, endLine: atomicMethods[0].startLine - 1, kind: 'minor', scope: scopeInfo })
      }
      for (let k = 0; k < atomicMethods.length; k++) {
        const s = k === 0 && preHeaderLen < 14 ? startLine : atomicMethods[k].startLine
        const e = k + 1 < atomicMethods.length ? atomicMethods[k + 1].startLine - 1 : endLine
        out.push({ startLine: s, endLine: e, kind: 'major', scope: scopeInfo })
      }
      return out
    }

    return [{ startLine, endLine, kind, scope: null }]
  }

  // Case 2: Brace-delimited Monster Function (> 140 lines)
  if (bodyOpenLine > 0) {
    const collectPhaseStarts = (targetDepth, minGap) => {
      const starts = [startLine]
      let lastSplit = startLine

      for (let idx = 0; idx < len; idx++) {
        const m = meta[idx]
        if (m.ln <= bodyOpenLine + 14 || m.startedInMultiline) continue
        if (m.prevBrace !== targetDepth || m.prevParen !== 0) continue

        const trimmed = lines[m.ln - 1].trim()
        if (!trimmed || isCommentOrBlank(trimmed)) continue
        if (/^[})\]]/.test(trimmed) || /^(?:else|catch|finally|while\s*\([^)]*\)\s*;?)\b/.test(trimmed)) {
          continue
        }

        const candStart = attachLeadingComments(lines, m.ln, lastSplit + 4)
        if (candStart - lastSplit < minGap) continue
        if (endLine - candStart + 1 < 30) continue
        if ((lines[candStart - 2]?.trim() ?? '') !== '') continue

        const hasCommentLead = candStart < m.ln
        const isPhaseKeyword =
          hasCommentLead ||
          /^(?:if|for|while|switch|try|return|const|let|var|await|defer|go|select|match|loop)\b/.test(trimmed)

        if (isPhaseKeyword) {
          starts.push(candStart)
          lastSplit = candStart
        }
      }
      return starts
    }

    let starts = collectPhaseStarts(1, 42)
    if (starts.length < 2) {
      starts = collectPhaseStarts(2, 44)
    }
    if (starts.length < 2) {
      starts = collectPhaseStarts(3, 48)
    }

    if (starts.length >= 2) {
      return starts.map((s, i) => ({
        startLine: s,
        endLine: i + 1 < starts.length ? starts[i + 1] - 1 : endLine,
        kind: 'major',
        scope: scopeInfo,
      }))
    }
    return [{ startLine, endLine, kind, scope: null }]
  }

  // Case 3: Python class (> 40L) or monster function (> 140L)
  const baseIndent = indentCols(lines[headerLine - 1] || '')
  let bodyIndent = -1
  for (let ln = headerLine + 1; ln <= endLine; ln++) {
    const t = lines[ln - 1].trim()
    if (!t || t.startsWith('#')) continue
    const ind = indentCols(lines[ln - 1])
    if (ind > baseIndent) {
      bodyIndent = ind
      break
    }
  }

  if (bodyIndent > baseIndent) {
    const minGap = parentKind === 'class' ? 4 : 42
    const starts = [startLine]
    let lastSplit = startLine
    for (let ln = headerLine + 2; ln <= endLine - 8; ln++) {
      const raw = lines[ln - 1]
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      if (indentCols(raw) !== bodyIndent) continue
      if (/^(?:else|elif|except|finally)\b/.test(trimmed)) continue
      if (parentKind === 'class' && !/^(?:async\s+)?def\b/.test(trimmed)) continue

      const candStart = attachLeadingComments(lines, ln, lastSplit + 1)
      if (parentKind === 'class' && starts.length === 1 && candStart - startLine < 10) continue
      if (candStart - lastSplit < minGap) continue
      if (parentKind !== 'class' && (lines[candStart - 2]?.trim() ?? '') !== '') continue
      if (parentKind !== 'class' && endLine - candStart + 1 < 24) continue

      starts.push(candStart)
      lastSplit = candStart
    }

    if (starts.length >= 2) {
      return starts.map((s, i) => ({
        startLine: s,
        endLine: i + 1 < starts.length ? starts[i + 1] - 1 : endLine,
        kind: 'major',
        scope: scopeInfo,
      }))
    }
  }

  return [{ startLine, endLine, kind, scope: null }]
}
