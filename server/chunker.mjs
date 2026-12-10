import { analyzeSourceAstSync } from './ast.mjs'

export const PALETTE = {
  setup:  { color: '#94a3b8', tint: '#f8fafc' },
  core:   { color: '#4f46e5', tint: '#f5f6ff' },
  io:     { color: '#059669', tint: '#f2fdf7' },
  guard:  { color: '#e11d48', tint: '#fff5f7' },
  branch: { color: '#d97706', tint: '#fffdf5' },
  helper: { color: '#0284c7', tint: '#f0f9ff' },
}

const REGEX_PRECEDING_CHARS = new Set([
  '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '~', '^', '%', '<', '>',
])

function canStartRegex(line, slashIdx) {
  let k = slashIdx - 1
  while (k >= 0 && (line[k] === ' ' || line[k] === '\t')) k--
  if (k < 0) return true
  if (REGEX_PRECEDING_CHARS.has(line[k])) return true
  const before = line.slice(0, k + 1)
  return /\b(?:return|case|throw|typeof|void|delete|in|of|yield|await)$/.test(before)
}

function skipRegexLiteral(line, slashIdx) {
  let i = slashIdx + 1
  let inCharClass = false
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') inCharClass = true
    else if (ch === ']') inCharClass = false
    else if (ch === '/' && !inCharClass) {
      i++
      while (i < line.length && /[a-z]/i.test(line[i])) i++
      return i
    }
    i++
  }
  return -1
}

function isCommentOrBlank(line) {
  const t = line.trim()
  return (
    !t ||
    t.startsWith('//') ||
    t.startsWith('/*') ||
    t.startsWith('*') ||
    t.startsWith('*/') ||
    t.startsWith('#')
  )
}

export function createDelimiterScanner() {
  let mode = 'code' // 'code' | 'block_comment' | 'backtick' | 'py_d3' | 'py_s3'
  const tplExprStack = []

  return function scanLine(line) {
    const startedInMultiline = mode !== 'code'
    let braceDelta = 0
    let parenDelta = 0
    let inSingle = false
    let inDouble = false

    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      const next = line[i + 1]
      const next2 = line[i + 2]

      if (mode === 'block_comment') {
        if (ch === '*' && next === '/') {
          mode = 'code'
          i++
        }
        continue
      }

      if (mode === 'py_d3') {
        if (ch === '\\') { i++; continue }
        if (ch === '"' && next === '"' && next2 === '"') {
          mode = 'code'
          i += 2
        }
        continue
      }

      if (mode === 'py_s3') {
        if (ch === '\\') { i++; continue }
        if (ch === "'" && next === "'" && next2 === "'") {
          mode = 'code'
          i += 2
        }
        continue
      }

      if (mode === 'backtick') {
        if (ch === '\\') { i++; continue }
        if (ch === '$' && next === '{') {
          tplExprStack.push(0)
          mode = 'code'
          i++
          continue
        }
        if (ch === '`') {
          mode = 'code'
        }
        continue
      }

      if (inSingle) {
        if (ch === '\\') i++
        else if (ch === "'") inSingle = false
        continue
      }
      if (inDouble) {
        if (ch === '\\') i++
        else if (ch === '"') inDouble = false
        continue
      }

      if (ch === '/' && next === '/') break
      if (ch === '#') break
      if (ch === '/' && next === '*') {
        mode = 'block_comment'
        i++
        continue
      }
      if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(line, i)) {
        const afterRe = skipRegexLiteral(line, i)
        if (afterRe !== -1) {
          i = afterRe - 1
          continue
        }
      }
      if (ch === '"' && next === '"' && next2 === '"') {
        mode = 'py_d3'
        i += 2
        continue
      }
      if (ch === "'" && next === "'" && next2 === "'") {
        mode = 'py_s3'
        i += 2
        continue
      }
      if (ch === "'") { inSingle = true; continue }
      if (ch === '"') { inDouble = true; continue }
      if (ch === '`') { mode = 'backtick'; continue }

      if (ch === '{') {
        if (tplExprStack.length > 0) tplExprStack[tplExprStack.length - 1]++
        braceDelta++
      } else if (ch === '}') {
        if (tplExprStack.length > 0 && tplExprStack[tplExprStack.length - 1] === 0) {
          tplExprStack.pop()
          mode = 'backtick'
        } else {
          if (tplExprStack.length > 0) tplExprStack[tplExprStack.length - 1]--
          braceDelta--
        }
      } else if (ch === '(') {
        parenDelta++
      } else if (ch === ')') {
        parenDelta--
      }
    }

    return { braceDelta, parenDelta, startedInMultiline }
  }
}

function findImportSectionEnd(lines) {
  let lastImportEnd = 0
  let inMultiImport = false
  let braceDepth = 0
  let parenDepth = 0
  const scanLine = createDelimiterScanner()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (inMultiImport) {
      const { braceDelta, parenDelta } = scanLine(line)
      braceDepth = Math.max(0, braceDepth + braceDelta)
      parenDepth = Math.max(0, parenDepth + parenDelta)
      lastImportEnd = i + 1
      if (braceDepth === 0 && parenDepth === 0) inMultiImport = false
      continue
    }

    if (isCommentOrBlank(line) || trimmed.startsWith('/*')) {
      scanLine(line)
      continue
    }

    if (/^(package|import|from\s+\S+\s+import|use|using)\b/.test(trimmed)) {
      const { braceDelta, parenDelta } = scanLine(line)
      braceDepth = Math.max(0, braceDelta)
      parenDepth = Math.max(0, parenDelta)
      lastImportEnd = i + 1
      if (braceDepth > 0 || parenDepth > 0) inMultiImport = true
      continue
    }

    break
  }

  return lastImportEnd
}

const MAJOR_DECL_RE =
  /^(export\s+(default\s+)?)?(async\s+)?(function|abstract\s+class|class|func|def|fn|pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait)|struct|impl|interface)\b/
const MINOR_DECL_RE =
  /^(export\s+)?(type|const|let|var|enum)\b/

const CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'else', 'try', 'do', 'return',
  'throw', 'new', 'delete', 'typeof', 'void', 'yield', 'await',
])

const CLASS_METHOD_HEAD_RE =
  /^(?:(?:public|private|protected|static|readonly|override|abstract|async|pub(?:\([^)]*\))?|unsafe|const|fn|def)\s+)*(?:(?:get|set)\s+)?(?:\[[^\]]+\]|[A-Za-z_$#][\w$]*)\s*(?:<|\()/

const CLASS_ARROW_METHOD_RE =
  /^(?:(?:public|private|protected|static|readonly|override)\s+)*[A-Za-z_$#][\w$]*\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/

function attachLeadingComments(lines, declLine1, floorLine1) {
  let start = declLine1
  while (start > floorLine1) {
    const prev = lines[start - 2]?.trim() ?? ''
    if (!prev) break
    if (
      prev.startsWith('//') ||
      prev.startsWith('/*') ||
      prev.startsWith('*') ||
      prev.startsWith('*/') ||
      prev.startsWith('#') ||
      prev.startsWith('@') ||
      prev.startsWith('#[')
    ) {
      start--
    } else {
      break
    }
  }
  return start
}

function detectUnitParentKind(lines, startLine, endLine) {
  for (let ln = startLine; ln <= endLine; ln++) {
    const t = lines[ln - 1].trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('#') || t.startsWith('@')) {
      continue
    }
    if (/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?(?:class|impl)\b/.test(t)) {
      const m = t.match(/\b(?:class|impl(?:\s*<[^>]+>)?)\s+([A-Za-z_$][\w$]*)/)
      return { parentKind: 'class', symbol: m ? m[1] : null, headerLine: ln }
    }
    if (
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|func|def|fn|pub(?:\([^)]*\))?\s+(?:async\s+)?fn)\b/.test(t)
    ) {
      const m =
        t.match(/\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/) ||
        t.match(/\b(?:function|def|fn)\s+([A-Za-z_$][\w$]*)/)
      return { parentKind: 'function', symbol: m ? m[1] : null, headerLine: ln }
    }
    const arrowM = t.match(
      /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/,
    )
    if (arrowM) {
      return { parentKind: 'function', symbol: arrowM[1], headerLine: ln }
    }
    break
  }
  return { parentKind: null, symbol: null, headerLine: startLine }
}

function indentCols(s) {
  let col = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === ' ') col++
    else if (s[i] === '\t') col += 4 - (col % 4)
    else break
  }
  return col
}

function extractSymbolName(code) {
  for (const line of code.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('#')) continue
    const m =
      t.match(/\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/) ||
      t.match(
        /^(?:export\s+(?:default\s+)?)?(?:async\s+|abstract\s+)?(?:function|class|interface|type|const|let|var|def|fn|pub(?:\([^)]*\))?\s+(?:async\s+)?fn|struct|enum|trait|impl)\s+([A-Za-z_$][\w$]*)/,
      ) ||
      t.match(
        /^(?:(?:public|private|protected|static|readonly|override|abstract|async|pub(?:\([^)]*\))?|unsafe|const|fn|def)\s+)*(?:(?:get|set)\s+)?([A-Za-z_$#][\w$]*)\s*(?:<|\(|=)/,
      )
    if (m && m[1] && !CONTROL_WORDS.has(m[1])) return m[1]
    break
  }
  return null
}

function classifyAtomComplexity(lines, startLine, endLine, kind) {
  if (kind === 'import') {
    return { isThin: false, isHeavyCore: false, codeLineCount: endLine - startLine + 1 }
  }
  const codeLines = []
  for (let ln = startLine; ln <= endLine; ln++) {
    const t = lines[ln - 1].trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('*/') || t.startsWith('#')) {
      continue
    }
    codeLines.push(t)
  }
  const codeLineCount = codeLines.length
  if (codeLineCount === 0) {
    return { isThin: true, isHeavyCore: false, codeLineCount: 0 }
  }

  const joined = codeLines.join('\n')
  const hasControlFlow = /\b(?:if|for|while|switch|try|catch|match|select)\b/.test(joined)
  const firstCode = codeLines[0]
  const isTypeOrInterface = /^(?:export\s+)?(?:interface|type|enum)\b/.test(firstCode)

  if (isTypeOrInterface && !hasControlFlow && codeLineCount <= 36) {
    return { isThin: codeLineCount <= 16, isHeavyCore: false, codeLineCount }
  }
  if (kind === 'minor' && !hasControlFlow && codeLineCount <= 26) {
    return { isThin: true, isHeavyCore: false, codeLineCount }
  }
  // Thin 1-2 statement getter/setter/delegation wrapper without branching or nested closures
  if (!hasControlFlow && !/=>/.test(joined) && codeLineCount <= 6) {
    return { isThin: true, isHeavyCore: false, codeLineCount }
  }

  const totalSpan = endLine - startLine + 1
  const isHeavyCore = hasControlFlow && (codeLineCount >= 16 || totalSpan >= 22)
  return { isThin: false, isHeavyCore, codeLineCount }
}

/**
 * Splits a single top-level unit `[startLine..endLine]` into raw indivisible syntax atoms:
 * - Classes (> 40 lines): class header/fields atom + 1 atom per complete member method (overloads attached, NEVER cut mid-method!)
 * - Very long functions (> 140 lines): clean blank-line-separated phase atoms (NEVER stranding `}`)
 * - Everything else: 1 intact atom `[startLine..endLine]`
 */
function expandTopUnitIntoAtoms(lines, startLine, endLine, kind) {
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
    const atomicMethods = []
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
      const out = []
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

/**
 * Stage 0: Extracts raw indivisible Atomic Syntax Units `U1 .. UM` covering lines `1..total`.
 * Powered by Tree-sitter AST (`server/ast.mjs`) for 35+ languages, with deterministic fallback for plain/unknown files.
 */
export function extractAtomicUnits(lines, relPath = 'file.ts') {
  const total = lines.length
  if (total === 0) return []

  const astResult = analyzeSourceAstSync(lines.join('\n'), relPath)
  let rawAtoms = astResult.hasAst && Array.isArray(astResult.rawAtoms) ? astResult.rawAtoms : null

  if (!rawAtoms) {
    const topUnits = []
    const importEnd = findImportSectionEnd(lines)
    let bodyStart = 1

    if (importEnd > 0) {
      topUnits.push({ startLine: 1, endLine: importEnd, kind: 'import' })
      bodyStart = importEnd + 1
      while (bodyStart <= total && !lines[bodyStart - 1].trim()) {
        topUnits[0].endLine = bodyStart
        bodyStart++
      }
    }

    if (bodyStart <= total) {
      const declStarts = [{ startLine: bodyStart, kind: 'minor' }]
      let braceDepth = 0
      let parenDepth = 0
      const scanLine = createDelimiterScanner()

      for (let i = bodyStart - 1; i < total; i++) {
        const line = lines[i]
        const prevBrace = braceDepth
        const prevParen = parenDepth
        const { braceDelta, parenDelta, startedInMultiline } = scanLine(line)
        braceDepth = Math.max(0, braceDepth + braceDelta)
        parenDepth = Math.max(0, parenDepth + parenDelta)

        if (!startedInMultiline && prevBrace === 0 && prevParen === 0 && !/^\s/.test(line)) {
          const trimmed = line.trim()
          const isMajor = MAJOR_DECL_RE.test(trimmed)
          const isMinor = !isMajor && MINOR_DECL_RE.test(trimmed)
          if (isMajor || isMinor) {
            const start = attachLeadingComments(lines, i + 1, bodyStart)
            const last = declStarts[declStarts.length - 1]
            if (start > last.startLine) {
              declStarts.push({ startLine: start, kind: isMajor ? 'major' : 'minor' })
            } else if (start === last.startLine && isMajor) {
              last.kind = 'major'
            }
          }
        }
      }

      for (let i = 0; i < declStarts.length; i++) {
        const s = declStarts[i].startLine
        const e = i + 1 < declStarts.length ? declStarts[i + 1].startLine - 1 : total
        if (s <= e) {
          topUnits.push({ startLine: s, endLine: e, kind: declStarts[i].kind })
        }
      }
    }

    rawAtoms = []
    for (const u of topUnits) {
      if (u.kind === 'import') {
        rawAtoms.push({ startLine: u.startLine, endLine: u.endLine, kind: 'import', scope: null })
      } else {
        for (const atom of expandTopUnitIntoAtoms(lines, u.startLine, u.endLine, u.kind)) {
          rawAtoms.push(atom)
        }
      }
    }
  }

  return rawAtoms.map((a, idx) => {
    const code = lines.slice(a.startLine - 1, a.endLine).join('\n')
    const symbol =
      a.kind === 'import'
        ? null
        : a.symbol || extractSymbolName(code) || a.scope?.symbol || null
    const { isThin, isHeavyCore, codeLineCount } = classifyAtomComplexity(
      lines,
      a.startLine,
      a.endLine,
      a.kind,
    )
    return {
      unitId: idx + 1,
      startLine: a.startLine,
      endLine: a.endLine,
      kind: a.kind,
      symbol,
      scope: a.scope,
      isThin,
      isHeavyCore,
      codeLineCount,
    }
  })
}

function findInFileReferences(lines, symbol, startLine, endLine) {
  if (!symbol || symbol.length < 3) return []
  const re = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  const refs = []
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1
    if (ln >= startLine && ln <= endLine) continue
    if (re.test(lines[i])) {
      refs.push(`L${ln}`)
      if (refs.length >= 6) break
    }
  }
  return refs
}

function canAtomsCoalesceDeterministically(groupAtoms, nextAtom) {
  const first = groupAtoms[0]
  if (first.kind === 'import' || nextAtom.kind === 'import') return false
  if ((first.scope?.id ?? null) !== (nextAtom.scope?.id ?? null)) return false

  const groupSpan = groupAtoms[groupAtoms.length - 1].endLine - first.startLine + 1
  const nextSpan = nextAtom.endLine - nextAtom.startLine + 1

  // Inside a class, coalesce consecutive thin getters/setters/one-liner wrappers up to ~95 lines
  if (
    first.scope?.kind === 'class' &&
    groupAtoms.every((a) => a.isThin) &&
    nextAtom.isThin &&
    groupSpan + nextSpan <= 95
  ) {
    return true
  }

  // Merge adjacent minor declarations (types/constants)
  if (
    groupAtoms.every((a) => a.kind === 'minor' && a.isThin) &&
    nextAtom.kind === 'minor' &&
    nextAtom.isThin &&
    groupSpan + nextSpan <= 48
  ) {
    return true
  }

  return false
}

function materializeBlocksFromAtomGroups(lines, atomGroups) {
  // Count how many resulting blocks belong to each `scope.id` so `parentGroup` partIndex/partCount are exact!
  const scopeCounts = new Map()
  for (const grp of atomGroups) {
    const sid = grp[0].scope?.id
    if (sid) scopeCounts.set(sid, (scopeCounts.get(sid) || 0) + 1)
  }

  const scopeProgress = new Map()
  return atomGroups.map((grp, idx) => {
    const first = grp[0]
    const last = grp[grp.length - 1]
    const startLine = first.startLine
    const endLine = last.endLine
    const kind = first.kind === 'import'
      ? 'import'
      : grp.some((a) => a.kind === 'major')
        ? 'major'
        : 'minor'

    let parentGroup = null
    const sc = first.scope
    if (sc && (scopeCounts.get(sc.id) || 0) >= 2) {
      const pIdx = (scopeProgress.get(sc.id) || 0) + 1
      scopeProgress.set(sc.id, pIdx)
      parentGroup = {
        id: sc.id,
        symbol: sc.symbol,
        kind: sc.kind,
        startLine: sc.startLine,
        endLine: sc.endLine,
        partIndex: pIdx,
        partCount: scopeCounts.get(sc.id),
      }
    }

    const code = lines.slice(startLine - 1, endLine).join('\n')
    const symbols = Array.from(new Set(grp.map((a) => a.symbol).filter(Boolean)))
    const symbol =
      kind === 'import'
        ? null
        : symbols.length === 1
          ? symbols[0]
          : symbols.length > 1
            ? `${symbols[0]} 等 ${symbols.length} 项`
            : extractSymbolName(code)
    const primarySym = symbols[0] || null
    const refStart = parentGroup ? parentGroup.startLine : startLine
    const refEnd = parentGroup ? parentGroup.endLine : endLine
    const refs = primarySym ? findInFileReferences(lines, primarySym, refStart, refEnd) : []

    return {
      id: idx + 1,
      startLine,
      endLine,
      kind,
      symbol,
      memberSymbols: symbols,
      parentGroup,
      refs,
      code,
    }
  })
}

/**
 * Deterministic baseline grouping over `extractAtomicUnits(lines)` (0ms, no LLM needed):
 * keeps every heavy function/method 1-to-1 while automatically coalescing runs of thin getters/setters/wrappers/constants.
 */
export function groupAtomsDeterministically(atoms) {
  if (atoms.length === 0) return []
  const groups = [[atoms[0]]]
  for (let i = 1; i < atoms.length; i++) {
    const curGroup = groups[groups.length - 1]
    const atom = atoms[i]
    if (canAtomsCoalesceDeterministically(curGroup, atom)) {
      curGroup.push(atom)
    } else {
      groups.push([atom])
    }
  }
  return groups
}

/**
 * Validates and applies Pass-1 LLM semantic sections `[{ from, to }]` onto `atoms`, enforcing hard invariants:
 * 1. `import` unit is never merged with code units.
 * 2. Never merges across class/function `scope.id` boundaries.
 * 3. Never merges two heavy core functions/methods (`isHeavyCore`) together into one giant blob.
 * 4. Caps merged multi-atom chapter height at `MAX_MERGED_LINES` (110 lines).
 * 5. Any uncovered atoms fall back seamlessly to `canAtomsCoalesceDeterministically`.
 */
export function applySemanticSections(lines, atoms, rawSections) {
  if (!atoms || atoms.length === 0) return []
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    return materializeBlocksFromAtomGroups(lines, groupAtomsDeterministically(atoms))
  }

  const MAX_MERGED_LINES = 110
  // Build map from `unitId` -> requested target end `unitId`
  const requestedEndByStart = new Map()
  for (const item of rawSections) {
    const from = Number(item?.from ?? item?.startUnit ?? (Array.isArray(item) ? item[0] : 0))
    const to = Number(item?.to ?? item?.endUnit ?? (Array.isArray(item) ? item[1] : from))
    if (Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && from <= atoms.length) {
      const clampedTo = Math.min(atoms.length, to)
      const prev = requestedEndByStart.get(from)
      if (!prev || clampedTo > prev) {
        requestedEndByStart.set(from, clampedTo)
      }
    }
  }

  const groups = []
  let idx = 0
  while (idx < atoms.length) {
    const startAtom = atoms[idx]
    // Core heavy functions/methods always stand alone as a dedicated 1-to-1 card
    if (startAtom.kind === 'import' || startAtom.isHeavyCore) {
      groups.push([startAtom])
      idx++
      continue
    }

    const reqEndId = requestedEndByStart.get(startAtom.unitId)
    if (reqEndId && reqEndId > startAtom.unitId) {
      const grp = [startAtom]
      let j = idx + 1
      while (j < atoms.length && atoms[j].unitId <= reqEndId) {
        const cand = atoms[j]
        if (cand.kind === 'import') break
        // Fence 1: never cross class/function scope boundary
        if ((cand.scope?.id ?? null) !== (startAtom.scope?.id ?? null)) break
        // Fence 2: never swallow a heavy core function/method into a multi-unit merged group
        if (cand.isHeavyCore) break
        // Fence 3: cap multi-atom merged chapter span
        const span = cand.endLine - startAtom.startLine + 1
        const allThin = grp.every((a) => a.isThin) && cand.isThin
        if (span > (allThin ? 125 : MAX_MERGED_LINES)) break

        grp.push(cand)
        j++
      }
      groups.push(grp)
      idx = j
      continue
    }

    // Fallback for uncovered atom: coalesce with previous group only if both are thin in same scope
    if (groups.length > 0 && canAtomsCoalesceDeterministically(groups[groups.length - 1], startAtom)) {
      groups[groups.length - 1].push(startAtom)
    } else {
      groups.push([startAtom])
    }
    idx++
  }

  return materializeBlocksFromAtomGroups(lines, groups)
}

export function chunkSourceIntoBlocks(lines, relPath = 'file.ts') {
  const atoms = extractAtomicUnits(lines, relPath)
  return materializeBlocksFromAtomGroups(lines, groupAtomsDeterministically(atoms))
}

export function isAnnotationAlignedToAtoms(segments, lines, relPath = 'file.ts') {
  if (!Array.isArray(segments) || segments.length === 0) return false
  const atoms = extractAtomicUnits(lines, relPath)
  if (atoms.length === 0) return false
  const validStarts = new Set(atoms.map((a) => a.startLine))
  const validEnds = new Set(atoms.map((a) => a.endLine))

  if (segments[0].startLine !== atoms[0].startLine) return false
  if (segments[segments.length - 1].endLine !== atoms[atoms.length - 1].endLine) return false

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    if (!validStarts.has(s.startLine) || !validEnds.has(s.endLine)) return false
    if (i > 0 && s.startLine !== segments[i - 1].endLine + 1) return false
  }
  return true
}

/**
 * Compact numbered catalog of Atomic Units for Pass 1 (`summary` + `flow` + semantic `sections`).
 */
export function buildAtomicCatalogForPass1(lines, atoms) {
  return atoms
    .map((a) => {
      const span = a.endLine - a.startLine + 1
      if (a.kind === 'import') {
        const impPreview = lines
          .slice(a.startLine - 1, Math.min(a.endLine, a.startLine + 6))
          .join('\n')
        return `U${a.unitId} (L${a.startLine}-L${a.endLine}, ${span}行) [import]:\n${impPreview}`
      }
      const scopeTag = a.scope
        ? ` [${a.scope.kind === 'class' ? 'class' : 'fn'} ${a.scope.symbol}]`
        : ''
      const thinTag = a.isThin ? ' [薄封装/简单声明]' : a.isHeavyCore ? ' [核心逻辑]' : ''
      const codePreview = lines
        .slice(a.startLine - 1, a.endLine)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('*') && !l.startsWith('*/'))
        .slice(0, 3)
        .join(' | ')
      return `U${a.unitId} (L${a.startLine}-L${a.endLine}, ${span}行)${scopeTag}${thinTag}: ${codePreview.slice(0, 160)}`
    })
    .join('\n')
}

function formatParentHint(b) {
  if (!b.parentGroup) return ''
  const kindLabel = b.parentGroup.kind === 'class' ? '所属类' : '所属外层函数'
  const unitLabel = b.parentGroup.kind === 'class' ? '章节' : '阶段'
  return ` | ${kindLabel}: ${b.parentGroup.symbol} (L${b.parentGroup.startLine}-L${b.parentGroup.endLine}) · ${unitLabel} ${b.parentGroup.partIndex}/${b.parentGroup.partCount}`
}

export function buildSkeletonContext(blocks) {
  return blocks
    .map((b) => {
      if (b.kind === 'import') {
        return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}) [IMPORTS] ===\n${b.code}`
      }
      const preview = b.code
        .split('\n')
        .filter((l) => l.trim())
        .slice(0, 6)
        .join('\n')
      const parentHint = formatParentHint(b)
      const refHint = b.refs.length ? ` | 同文件引用: ${b.refs.join(', ')}` : ''
      return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}${parentHint}${refHint}) ===\n${preview}\n...`
    })
    .join('\n\n')
}

export function formatNumberedBlock(b) {
  const numbered = b.code
    .split('\n')
    .map((l, i) => `L${b.startLine + i}| ${l}`)
    .join('\n')
  const parentHint = formatParentHint(b)
  const refHint = b.refs.length ? ` | 本文件内被引用位置: ${b.refs.join(', ')}` : ''
  return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}${parentHint}${refHint}) ===\n${numbered}`
}

export function buildLocalTrivialSegment(b) {
  if (b.kind === 'import') {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '依赖与类型导入',
      category: 'setup',
      ...PALETTE.setup,
      note: `引入本文件依赖的模块与类型（共 ${b.endLine - b.startLine + 1} 行）。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  if (b.kind !== 'minor') return null

  const codeLines = b.code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*') && !l.startsWith('*/'))

  if (codeLines.length === 0) {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '注释与说明',
      category: 'setup',
      ...PALETTE.setup,
      note: '文件内说明性注释。',
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  const isPureReExport = codeLines.every((l) => /^export\s+(type\s+)?(\*|\{)/.test(l))
  if (isPureReExport) {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '符号重导出',
      category: 'setup',
      ...PALETTE.setup,
      note: `对外统一暴露 ${b.symbol ? `\`${b.symbol}\` 等` : '相关'}类型或模块接口。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  const joined = codeLines.join('\n')
  const isType = /^(export\s+)?(type|enum)\b/.test(codeLines[0])
  const hasCall = !isType && /[A-Za-z_$][\w$]*\s*\(/.test(joined)
  const hasLogic =
    hasCall || /=>|\bfunction\b|\b(if|for|while|switch|try|await|new)\b/.test(joined)
  if (!hasLogic && codeLines.length <= 12) {
    const label = b.symbol ? `\`${b.symbol}\`` : isType ? '类型' : '常量'
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: isType ? `类型定义 ${b.symbol || ''}`.trim() : `静态常量 ${b.symbol || ''}`.trim(),
      category: 'setup',
      ...PALETTE.setup,
      note: isType
        ? `声明 ${label} 类型约束，供本文件或调用方复用。`
        : `定义静态配置/默认常量 ${label}${b.refs.length ? `（本文件引用：${b.refs.slice(0, 3).join(', ')}）` : ''}。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  return null
}

export function buildPendingSegment(b) {
  const stageSuffix = b.parentGroup
    ? ` (${b.parentGroup.partIndex}/${b.parentGroup.partCount})`
    : ''
  return {
    startLine: b.startLine,
    endLine: b.endLine,
    parentGroup: b.parentGroup || undefined,
    importance: b.kind === 'major' ? 'normal' : 'trivial',
    title: `${b.symbol ? b.symbol : `区块 ${b.id}`}${stageSuffix}`,
    category: 'setup',
    ...PALETTE.setup,
    note: '',
    why: '',
    keyLines: [],
    pitfalls: [],
    pending: true,
  }
}
