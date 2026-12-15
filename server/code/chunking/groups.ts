import type { AtomicUnit, SourceBlock } from '../types.js'
import type { ParentGroup } from '../../../shared/api.js'
import { MAX_CHARS } from '../ast/partition.js'
import { extractSymbolName } from './atom-metadata.js'

function canAtomsCoalesceDeterministically(groupAtoms: AtomicUnit[], nextAtom: AtomicUnit) {
  const first = groupAtoms[0]
  if (first.localNote !== nextAtom.localNote) return false
  if (first.kind === 'import' || nextAtom.kind === 'import') return false
  if ((first.scope?.id ?? null) !== (nextAtom.scope?.id ?? null)) return false

  const groupSpan = groupAtoms[groupAtoms.length - 1].endLine - first.startLine + 1
  const nextSpan = nextAtom.endLine - nextAtom.startLine + 1

  // Merge adjacent minor declarations (types/constants)
  if (
    groupAtoms.every((a) => a.kind === 'minor' && a.isThin) &&
    nextAtom.kind === 'minor' &&
    nextAtom.isThin &&
    groupSpan + nextSpan <= 48 &&
    groupAtoms.reduce((sum, atom) => sum + atom.chars + 1, nextAtom.chars) <= MAX_CHARS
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
    const symbols = Array.from(new Set(grp.flatMap((a) => a.symbols ?? [a.symbol]).filter((symbol): symbol is string => Boolean(symbol))))
    const symbol =
      kind === 'import'
        ? null
        : symbols.length === 1
          ? symbols[0]
          : symbols.length > 1
            ? `${symbols[0]} 等 ${symbols.length} 项`
            : extractSymbolName(code)
    const refStart = parentGroup ? parentGroup.startLine : startLine
    const refEnd = parentGroup ? parentGroup.endLine : endLine
    const refs = [...new Set(grp.flatMap(a => a.referenceLines ?? []))]
      .filter(line => line < refStart || line > refEnd).sort((a, b) => a - b).slice(0, 6).map(line => 'L' + line)

    return {
      id: idx + 1,
      startLine,
      endLine,
      kind,
      symbol,
      memberSymbols: symbols,
      exportKind: grp.some(a => a.exportKind === 'default') ? 'default' : grp.find(a => a.exportKind)?.exportKind,
      localNote: grp.every(a => a.localNote === first.localNote) ? first.localNote : undefined,
      parentGroup,
      refs,
      code,
    }
  })
}

// Preserve named functions, methods and sections. Only adjacent small
// statements sharing the same scope and local-note eligibility may merge.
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
