import type { RawAtom } from '../types.js'
import { createDelimiterScanner } from './delimiter-scanner.js'
import { isCommentOrBlank, attachLeadingComments } from './atom-metadata.js'
import { expandTopUnitIntoAtoms } from './fallback-scopes.js'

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

export function extractFallbackAtoms(lines: string[]): RawAtom[] {
  const total = lines.length
  const topUnits: RawAtom[] = []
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

  const rawAtoms: RawAtom[] = []
  for (const u of topUnits) {
    if (u.kind === 'import') {
      rawAtoms.push({ startLine: u.startLine, endLine: u.endLine, kind: 'import', scope: null })
    } else {
      for (const atom of expandTopUnitIntoAtoms(lines, u.startLine, u.endLine, u.kind)) {
        rawAtoms.push(atom)
      }
    }
  }
  return rawAtoms
}
