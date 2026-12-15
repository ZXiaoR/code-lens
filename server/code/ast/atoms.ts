import type { Node } from 'web-tree-sitter'
import type { RawAtom } from '../types.js'
import { describe, type Declaration } from './declarations.js'
import { isCommentNode, isNode, nodeEndLine, nodeStartLine, OVERLOAD_OR_SIG_TYPES, unwrapExportOrDecorator } from './nodes.js'
import { documentSections, sectionName } from './documents.js'
import { partitioner } from './partition.js'

interface Entry extends Declaration {
  start: number
  end: number
  symbols?: string[]
  exportKind?: RawAtom['exportKind']
}

// A line belongs to exactly one card. Merge overlapping declarations before
// assigning whitespace, so a call on an import line cannot disappear.
function entries(nodes: Node[], grammar: string, document = false): Entry[] {
  const result: Entry[] = []
  let leading = 0
  let signature = false
  for (const node of nodes) {
    const start = nodeStartLine(node)
    const end = nodeEndLine(node)
    const prev = result.at(-1)
    if (isCommentNode(node)) {
      if (prev && start <= prev.end) prev.end = Math.max(prev.end, end)
      else leading ||= start
      continue
    }
    if (grammar === 'dart' && prev?.body?.id === node.id) continue
    if (grammar !== 'dart' && OVERLOAD_OR_SIG_TYPES.has(unwrapExportOrDecorator(node).type)) {
      leading ||= start
      signature = true
      continue
    }
    const declaration: Declaration = document
      ? { kind: 'section', name: sectionName(node, grammar), body: node }
      : describe(node, grammar)
    const entry: Entry = { ...declaration, start: leading || start, end }
    if (node.type === 'export_statement' && !node.hasError) {
      entry.exportKind = node.children.some(child => child?.type === 'default') ? 'default' : 'named'
    }
    leading = 0
    signature = false
    if (grammar === 'dart' && entry.body && entry.body.type === 'function_body') entry.end = nodeEndLine(entry.body)
    if (prev && (entry.start <= prev.end || (prev.localNote === 'import' && entry.localNote === 'import'))) {
      prev.end = Math.max(prev.end, entry.end)
      if (entry.localNote !== prev.localNote) prev.localNote = undefined
      if (entry.kind !== 'statement') prev.kind = entry.kind
      if (!prev.exportKind || entry.exportKind === 'default') prev.exportKind = entry.exportKind
      prev.body = undefined
      if (entry.name) {
        prev.symbols ??= prev.name ? [prev.name] : []
        prev.symbols.push(entry.name)
      }
    } else result.push(entry)
  }
  // Standalone signatures without an implementation still occupy source lines.
  if (signature) {
    const prev = result.at(-1)
    if (prev && leading <= prev.end) prev.localNote = undefined
    else result.push({ start: leading, end: nodeEndLine(nodes[nodes.length - 1]), kind: 'type', name: null })
  }
  return result
}

export function extractRawAtomsFromTree(root: Node, lines: string[], grammar: string): RawAtom[] {
  const atoms: RawAtom[] = []
  const { large, split } = partitioner(lines)
  const sections = documentSections(root, grammar)
  const nodes = sections ?? root.namedChildren.filter(isNode)
  // A long collection of scalar values should produce pages of complete
  // entries, without creating thousands of one-line cards.
  const collection = (grammar === 'json' || grammar === 'yaml') && nodes.length > 32
  const top = entries(collection ? [root] : nodes, grammar, !!sections)
  if (!top.length) {
    const comments = !root.hasError && nodes.every(isCommentNode) && (nodes.length || !lines.join('').trim())
    return [{ startLine: 1, endLine: lines.length, kind: 'minor', localNote: comments ? 'comment' : undefined }]
  }

  function emit(entry: Entry, start: number, end: number, parent?: RawAtom['scope']) {
    const { name, kind, body } = entry
    if (body && (kind === 'class' || kind === 'namespace')) {
      const children = entries(body.namedChildren.filter(isNode), grammar)
      const members = children.filter(c => c.kind !== 'statement')
      if (members.length) {
        // Keep short preambles with the first member. Do not detach fields
        // with their own initialization logic from a long preamble.
        if (large(start, members[0].start - 1)) members.unshift(...children.filter(c => c.start < members[0].start))
        const scope = kind === 'namespace' ? parent : {
          id: `class-${start}-${end}`, symbol: name || `L${start}-L${end}`, kind, startLine: start, endLine: end,
        }
        for (let i = 0; i < members.length; i++) {
          const from = i ? members[i].start : start
          const to = i + 1 < members.length ? members[i + 1].start - 1 : end
          emit({ ...members[i], localNote: undefined, exportKind: i ? undefined : entry.exportKind }, from, to, scope)
        }
        return
      }
    }

    const starts = body ? split(body, start, end) : [start]
    const scope = starts.length === 1 ? parent : {
      id: `fn-${start}-${end}`, symbol: name || `L${start}-L${end}`, kind: kind === 'function' ? 'function' : 'section', startLine: start, endLine: end,
    }
    const localNote = root.hasError ? undefined : entry.localNote
    for (let i = 0; i < starts.length; i++) {
      atoms.push({
        startLine: starts[i], endLine: i + 1 < starts.length ? starts[i + 1] - 1 : end,
        kind: localNote === 'import' ? 'import' : kind === 'statement' && starts.length === 1 ? 'minor' : 'major',
        symbol: name, symbols: entry.symbols, scope, localNote, exportKind: i ? undefined : entry.exportKind,
      })
    }
  }

  for (let i = 0; i < top.length; i++) {
    emit(top[i], i ? top[i].start : 1, i + 1 < top.length ? top[i + 1].start - 1 : lines.length)
  }
  return atoms
}
