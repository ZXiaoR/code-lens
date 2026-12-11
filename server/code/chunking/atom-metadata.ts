import type { AtomicUnit } from '../types.js'

export const CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'else', 'try', 'do', 'return',
  'throw', 'new', 'delete', 'typeof', 'void', 'yield', 'await',
])

export function isCommentOrBlank(line: string): boolean {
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

export function attachLeadingComments(lines: string[], declLine1: number, floorLine1: number): number {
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

export function detectUnitParentKind(lines: string[], startLine: number, endLine: number): { parentKind: 'class' | 'function' | null; symbol: string | null; headerLine: number } {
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

export function indentCols(s: string): number {
  let col = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === ' ') col++
    else if (s[i] === '\t') col += 4 - (col % 4)
    else break
  }
  return col
}

export function extractSymbolName(code: string): string | null {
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

export function classifyAtomComplexity(lines: string[], startLine: number, endLine: number, kind: string): Pick<AtomicUnit, 'isThin' | 'isHeavyCore' | 'codeLineCount'> {
  if (kind === 'import') {
    return { isThin: false, isHeavyCore: false, codeLineCount: endLine - startLine + 1 }
  }
  const codeLines: string[] = []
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
