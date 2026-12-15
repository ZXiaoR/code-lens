import type { RawAtom } from '../types.js'
import { createDelimiterScanner } from './delimiter-scanner.js'
import { attachLeadingComments } from './atom-metadata.js'
import { expandTopUnitIntoAtoms } from './fallback-scopes.js'

const MAJOR_DECL_RE =
  /^(?:(export\s+(default\s+)?)?(async\s+)?(function|abstract\s+class|class|func|def|fn|pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait)|struct|impl|interface)\b|[A-Za-z_][\w-]*\s*\(\s*\)\s*\{)/
const MINOR_DECL_RE =
  /^(export\s+)?(type|const|let|var|enum)\b/

export function extractFallbackAtoms(lines: string[]): RawAtom[] {
  const total = lines.length
  if (!total) return []
  const declStarts = [{ startLine: 1, kind: 'minor' }]
  let braceDepth = 0
  let parenDepth = 0
  const scanLine = createDelimiterScanner()

  for (let i = 0; i < total; i++) {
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
        const start = attachLeadingComments(lines, i + 1, 1)
        const last = declStarts[declStarts.length - 1]
        if (start > last.startLine) {
          declStarts.push({ startLine: start, kind: isMajor ? 'major' : 'minor' })
        } else if (start === last.startLine && isMajor) {
          last.kind = 'major'
        }
      }
    }
  }

  return declStarts.flatMap(({ startLine, kind }, index) => {
    const endLine = index + 1 < declStarts.length ? declStarts[index + 1].startLine - 1 : total
    return expandTopUnitIntoAtoms(lines, startLine, endLine, kind)
  })
}
