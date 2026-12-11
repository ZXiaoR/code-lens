import type { AtomicUnit, SourceBlock } from '../types.js'
import type { ParentGroup } from '../../../shared/api.js'
import { extractSymbolName } from './atom-metadata.js'

function findInFileReferences(lines, symbol, startLine, endLine) {
  if (!symbol || symbol.length < 3) return []
  const re = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  const refs: string[] = []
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

export function materializeBlocksFromAtomGroups(lines: string[], atomGroups: AtomicUnit[][]): SourceBlock[] {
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

    let parentGroup: ParentGroup | null = null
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
    const symbols = Array.from(new Set(grp.map((a) => a.symbol).filter((symbol): symbol is string => Boolean(symbol))))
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
export function groupAtomsDeterministically(atoms: AtomicUnit[]): AtomicUnit[][] {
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
export function applySemanticSections(lines: string[], atoms: AtomicUnit[], rawSections: any): SourceBlock[] {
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

  const groups: AtomicUnit[][] = []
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
