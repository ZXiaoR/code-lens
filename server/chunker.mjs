export const PALETTE = {
  setup:  { color: '#94a3b8', tint: '#f8fafc' },
  core:   { color: '#4f46e5', tint: '#f5f6ff' },
  io:     { color: '#059669', tint: '#f2fdf7' },
  guard:  { color: '#e11d48', tint: '#fff5f7' },
  branch: { color: '#d97706', tint: '#fffdf5' },
  helper: { color: '#0284c7', tint: '#f0f9ff' },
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

      // mode === 'code'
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
      if (ch === '/' && next === '*') {
        mode = 'block_comment'
        i++
        continue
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
  /^(export\s+(default\s+)?)?(async\s+)?(function|class|func|def|fn|pub\s+fn|struct|impl|interface)\b/
const MINOR_DECL_RE =
  /^(export\s+)?(type|const|let|var|enum)\b/

function subSplitLargeBlock(lines, startLine, endLine) {
  const len = endLine - startLine + 1
  if (len <= 60) return [{ startLine, endLine }]

  const subStarts = [startLine]
  let lastSplit = startLine
  for (let ln = startLine + 18; ln <= endLine - 14; ln++) {
    const prev = lines[ln - 2]?.trim() ?? ''
    const cur = lines[ln - 1]?.trim() ?? ''
    const gap = ln - lastSplit
    const isGoodBoundary =
      prev === '' &&
      cur !== '' &&
      (cur.startsWith('//') ||
        cur.startsWith('/*') ||
        /^(if|for|while|switch|try|return|const|let)\b/.test(cur))
    if ((isGoodBoundary && gap >= 24) || gap >= 48) {
      subStarts.push(ln)
      lastSplit = ln
    }
  }

  const out = []
  for (let i = 0; i < subStarts.length; i++) {
    const s = subStarts[i]
    const e = i + 1 < subStarts.length ? subStarts[i + 1] - 1 : endLine
    if (s <= e) out.push({ startLine: s, endLine: e })
  }
  return out
}

function attachLeadingComments(lines, declLine1, floorLine1) {
  let start = declLine1
  while (start > floorLine1) {
    const prev = lines[start - 2].trim()
    if (!prev) break
    if (
      prev.startsWith('//') ||
      prev.startsWith('/*') ||
      prev.startsWith('*') ||
      prev.startsWith('*/') ||
      prev.startsWith('#') ||
      prev.startsWith('@')
    ) {
      start--
    } else {
      break
    }
  }
  return start
}

function extractSymbolName(code) {
  for (const line of code.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue
    const m = t.match(
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|const|let|var|func|def|fn|pub\s+fn|struct|enum)\s+([A-Za-z_$][\w$]*)/,
    )
    if (m) return m[1]
    break
  }
  return null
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

export function chunkSourceIntoBlocks(lines) {
  const total = lines.length
  if (total === 0) return []

  const units = []
  const importEnd = findImportSectionEnd(lines)
  let bodyStart = 1

  if (importEnd > 0) {
    units.push({ startLine: 1, endLine: importEnd, kind: 'import' })
    bodyStart = importEnd + 1
    while (bodyStart <= total && !lines[bodyStart - 1].trim()) {
      units[0].endLine = bodyStart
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
      if (s > e) continue
      const kind = declStarts[i].kind
      const prev = units[units.length - 1]
      const len = e - s + 1
      const prevLen = prev ? prev.endLine - prev.startLine + 1 : 999
      if (kind === 'minor' && prev && prev.kind === 'minor' && len < 12 && prevLen < 25) {
        prev.endLine = e
      } else {
        units.push({ startLine: s, endLine: e, kind })
      }
    }
  }

  const finalBlocks = []
  for (const u of units) {
    if (u.kind === 'import') {
      finalBlocks.push({ startLine: u.startLine, endLine: u.endLine, kind: 'import' })
    } else {
      for (const sub of subSplitLargeBlock(lines, u.startLine, u.endLine)) {
        finalBlocks.push({ startLine: sub.startLine, endLine: sub.endLine, kind: u.kind })
      }
    }
  }

  return finalBlocks.map((b, idx) => {
    const code = lines.slice(b.startLine - 1, b.endLine).join('\n')
    const symbol = b.kind === 'import' ? null : extractSymbolName(code)
    const refs = symbol ? findInFileReferences(lines, symbol, b.startLine, b.endLine) : []
    return {
      id: idx + 1,
      startLine: b.startLine,
      endLine: b.endLine,
      kind: b.kind,
      symbol,
      refs,
      code,
    }
  })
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
        .slice(0, 5)
        .join('\n')
      const refHint = b.refs.length ? ` | 同文件引用: ${b.refs.join(', ')}` : ''
      return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}${refHint}) ===\n${preview}\n...`
    })
    .join('\n\n')
}

export function formatNumberedBlock(b) {
  const numbered = b.code
    .split('\n')
    .map((l, i) => `L${b.startLine + i}| ${l}`)
    .join('\n')
  const refHint = b.refs.length ? ` | 本文件内被引用位置: ${b.refs.join(', ')}` : ''
  return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}${refHint}) ===\n${numbered}`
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
  if (!hasLogic && codeLines.length <= 10) {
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
  return {
    startLine: b.startLine,
    endLine: b.endLine,
    importance: b.kind === 'major' ? 'normal' : 'trivial',
    title: b.symbol ? `${b.symbol}` : `区块 ${b.id}`,
    category: 'setup',
    ...PALETTE.setup,
    note: '',
    why: '',
    keyLines: [],
    pitfalls: [],
    pending: true,
  }
}
