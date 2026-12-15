import type { Node } from 'web-tree-sitter'
import type { AstAnalysis, AstContext, RawAtom } from '../types.js'
import { isNode, nodeEndLine, nodeStartLine } from './nodes.js'

function language(element: Node) {
  const attrs = new Map<string, string>()
  for (const attr of element.firstNamedChild?.namedChildren ?? []) {
    if (attr?.type !== 'attribute') continue
    const key = attr.firstNamedChild?.text.toLowerCase()
    if (key) attrs.set(key, attr.namedChild(1)?.text.replace(/^["']|["']$/g, '').trim().toLowerCase() ?? '')
  }
  const hint = attrs.get('lang') || attrs.get('type') || ''
  if (element.type === 'style_element') {
    if (['', 'css', 'text/css'].includes(hint)) return 'css'
    if (hint === 'scss') return 'scss'
  } else {
    if (['', 'module', 'js', 'jsx', 'javascript', 'text/javascript', 'application/javascript'].includes(hint)) return 'javascript'
    if (['ts', 'typescript', 'text/typescript'].includes(hint)) return 'typescript'
    if (hint === 'tsx') return 'tsx'
  }
}

function offsetContext(context: AstContext, offset: number): AstContext {
  const functionStart = (line: number | null) => line === null ? null : line + offset
  return {
    definitions: context.definitions.map(d => ({ ...d, startLine: d.startLine + offset, endLine: d.endLine + offset,
      functionStart: functionStart(d.functionStart) })),
    references: context.references.map(r => ({ ...r, line: r.line + offset,
      bindingLine: r.bindingLine && r.bindingLine + offset, functionStart: functionStart(r.functionStart) })),
    controlFlow: context.controlFlow.map(c => ({ ...c, line: c.line + offset })),
  }
}

// Use the host grammar's raw-text ranges. Text in comments or template
// strings must never become a separate script by matching a tag with regex.
export function includeEmbedded(root: Node, host: AstAnalysis, parse: (source: string, grammar: string) => AstAnalysis | null) {
  const atoms = host.rawAtoms!
  const folds = new Map(host.foldRanges)
  const scripts: AstContext[] = []
  for (const element of root.descendantsOfType(['script_element', 'style_element']).filter(isNode)) {
    const raw = element.namedChildren.find(n => n?.type === 'raw_text')
    if (!raw?.text.trim()) continue
    const grammar = language(element)
    const inner = grammar && parse(raw.text, grammar)
    if (!grammar || !inner?.rawAtoms?.length) {
      host.hasErrors = true
      continue
    }
    // Lines shared with a markup tag use the host highlighter.
    const first = nodeEndLine(element.firstNamedChild!) + 1
    const last = nodeStartLine(element.lastNamedChild!) - 1
    if (first <= last) {
      host.embeddedLanguages ??= []
      host.embeddedLanguages.push({ startLine: first, endLine: last, language: grammar })
    }
    host.hasErrors ||= inner.hasErrors
    const offset = nodeStartLine(raw) - 1
    for (const item of inner.outline) host.outline.push({ ...item, line: item.line + offset })
    for (const [from, to] of inner.foldRanges) {
      folds.set(from + offset, Math.max(folds.get(from + offset) ?? 0, to + offset))
    }
    if (element.type === 'script_element' && inner.context) scripts.push(offsetContext(inner.context, offset))

    const start = nodeStartLine(element)
    const end = nodeEndLine(element)
    const index = atoms.findIndex(atom => atom.startLine <= start && atom.endLine >= end)
    if (index < 0) continue
    const outer = atoms[index]
    const parts: RawAtom[] = inner.rawAtoms.map((atom, i, list) => {
      const scope = atom.scope
      return {
        ...atom,
        startLine: i === 0 ? outer.startLine : atom.startLine + offset,
        endLine: i === list.length - 1 ? outer.endLine : atom.endLine + offset,
        scope: scope && { ...scope, id: offset + '-' + scope.id,
          startLine: scope.startLine + offset, endLine: scope.endLine + offset },
        // The opening and closing tags may share a line with host code.
        kind: 'major', localNote: undefined,
      }
    })
    atoms.splice(index, 1, ...parts)
  }
  host.foldRanges = [...folds].sort(([a], [b]) => a - b)
  host.outline.sort((a, b) => a.line - b.line)
  // Separate script blocks may bind the same name to different symbols.
  if (scripts.length === 1) host.context = scripts[0]
}
