import type { AtomicUnit, SourceBlock } from './types.js'
import { analyzeSourceAstSync } from './ast.js'
import { extractFallbackAtoms } from './chunking/fallback-atoms.js'
import { isThinDeclaration, extractSymbolName } from './chunking/atom-metadata.js'
import { groupAtomsDeterministically, materializeBlocksFromAtomGroups } from './chunking/groups.js'
import { buildLocalTrivialSegment, buildPendingSegment } from './chunking/segments.js'

// Keep orchestration and compatibility at this entry; helpers depend downward.
export { createDelimiterScanner } from './chunking/delimiter-scanner.js'
export { PALETTE, formatNumberedBlock, buildLocalTrivialSegment, buildPendingSegment } from './chunking/segments.js'

function lineRangeChars(lines: string[], startLine: number, endLine: number): number {
  let chars = endLine - startLine
  for (let line = startLine; line <= endLine; line++) chars += (lines[line - 1] ?? '').length
  return chars
}

function extractGroupingAtoms(lines: string[], relPath: string, content = lines.join('\n')) {
  if (lines.length === 0) return { astResult: null, atoms: [] as AtomicUnit[] }
  const astResult = analyzeSourceAstSync(content, relPath)
  const rawAtoms = astResult.hasAst && Array.isArray(astResult.rawAtoms)
    ? astResult.rawAtoms : extractFallbackAtoms(lines)
  const atoms: AtomicUnit[] = rawAtoms.map((a) => ({
    chars: lineRangeChars(lines, a.startLine, a.endLine),
    localNote: a.localNote,
    exportKind: a.exportKind,
    symbols: a.symbols,
    startLine: a.startLine,
    endLine: a.endLine,
    kind: a.kind,
    symbol: a.symbol ?? null,
    scope: a.scope,
    isThin: a.kind === 'minor' && isThinDeclaration(lines, a.startLine, a.endLine),
  }))
  return { astResult, atoms }
}

/**
 * Stage 0: Extracts raw indivisible Atomic Syntax Units `U1 .. UM` covering lines `1..total`.
 * Powered by Tree-sitter AST (`server/code/ast.ts`) with deterministic fallback for plain/unknown files.
 */
export function extractAtomicUnits(lines: string[], relPath = 'file.ts', content = lines.join('\n')): AtomicUnit[] {
  const { astResult, atoms } = extractGroupingAtoms(lines, relPath, content)
  if (atoms.length === 0) return atoms

  // Index only references tied to a declaration by the lexical scope pass.
  const references = new Map<number, Set<number>>()
  for (const ref of astResult?.context?.references ?? []) {
    if (!ref.bindingLine) continue
    if (!references.has(ref.bindingLine)) references.set(ref.bindingLine, new Set())
    references.get(ref.bindingLine)!.add(ref.line)
  }
  return atoms.map((a) => {
    const referenceLines: number[] = []
    for (let line = a.startLine; line <= a.endLine; line++) {
      for (const use of references.get(line) ?? []) referenceLines.push(use)
    }
    const symbol =
      a.kind === 'import'
        ? null
        : a.symbol || extractSymbolName(lines.slice(a.startLine - 1, a.endLine).join('\n')) || a.scope?.symbol || null
    return { ...a, referenceLines, symbol }
  })
}

export function chunkSourceIntoBlocks(lines: string[], relPath = 'file.ts', content?: string): SourceBlock[] {
  const atoms = extractAtomicUnits(lines, relPath, content)
  return materializeBlocksFromAtomGroups(lines, groupAtomsDeterministically(atoms))
}

export function isAnnotationAlignedToAtoms(segments, lines: string[], relPath: string, totalCount: number, content?: string) {
  if (!Array.isArray(segments) || segments.length === 0) return false
  const { atoms } = extractGroupingAtoms(lines, relPath, content)
  if (atoms.length === 0) return false
  // A previous splitter can have legal atom boundaries but collapse several
  // current chapters, or label executable code as a completed local note.
  const groups = groupAtomsDeterministically(atoms)
  return groups.length === segments.length && groups.filter(group => !group[0].localNote).length === totalCount &&
    groups.every((group, i) => group[0].startLine === segments[i]?.startLine && group.at(-1)!.endLine === segments[i]?.endLine)
}

export function buildFileSkeleton(content: string, relPath = 'file.ts', lines = content.split('\n')) {
  const blocks = chunkSourceIntoBlocks(lines, relPath, content)
  let totalCount = 0
  const segments = blocks.map((b) => {
    const local = buildLocalTrivialSegment(b)
    if (local) return local
    totalCount++
    return buildPendingSegment(b)
  })
  return { segments, totalCount }
}
