import type { AtomicUnit, SourceBlock } from './types.js'
import { analyzeSourceAstSync } from './ast.js'
import { extractFallbackAtoms } from './chunking/fallback-atoms.js'
import { classifyAtomComplexity, extractSymbolName } from './chunking/atom-metadata.js'
import { groupAtomsDeterministically, materializeBlocksFromAtomGroups } from './chunking/groups.js'
import { buildLocalTrivialSegment, buildPendingSegment } from './chunking/segments.js'

// Keep orchestration and compatibility at this entry; helpers depend downward.
export { createDelimiterScanner } from './chunking/delimiter-scanner.js'
export { applySemanticSections, groupAtomsDeterministically } from './chunking/groups.js'
export { PALETTE, formatNumberedBlock, buildLocalTrivialSegment, buildPendingSegment } from './chunking/segments.js'

/**
 * Stage 0: Extracts raw indivisible Atomic Syntax Units `U1 .. UM` covering lines `1..total`.
 * Powered by Tree-sitter AST (`server/code/ast.ts`) for 35+ languages, with deterministic fallback for plain/unknown files.
 */
export function extractAtomicUnits(lines: string[], relPath = 'file.ts'): AtomicUnit[] {
  const total = lines.length
  if (total === 0) return []

  const astResult = analyzeSourceAstSync(lines.join('\n'), relPath)
  const rawAtoms = astResult.hasAst && Array.isArray(astResult.rawAtoms)
    ? astResult.rawAtoms : extractFallbackAtoms(lines)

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

export function chunkSourceIntoBlocks(lines: string[], relPath = 'file.ts'): SourceBlock[] {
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

export function buildFileSkeleton(content, relPath = 'file.ts') {
  const lines = content.split('\n')
  const blocks = chunkSourceIntoBlocks(lines, relPath)
  let totalCount = 0
  const segments = blocks.map((b) => {
    const local = buildLocalTrivialSegment(b)
    if (local) return local
    totalCount++
    return buildPendingSegment(b)
  })
  return { segments, totalCount }
}
