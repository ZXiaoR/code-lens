import Parser from 'web-tree-sitter'
import { detectGrammarForPath, getLoadedGrammar } from './ast/grammar.js'
import { CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, getDeclarationName, nodeEndLine, nodeStartLine } from './ast/nodes.js'

type Node = Parser.SyntaxNode
interface SymbolBlock {
  name: string
  owner: string
  line: number
  end: number
  score: number
}

const definitions = [...FUNCTION_LIKE_TYPES, ...CLASS_LIKE_TYPES, 'variable_declarator', 'public_field_definition']
const wrappers = new Set(['export_statement', 'decorated_definition', 'lexical_declaration', 'variable_declaration'])

function identifier(node: Node) {
  return getDeclarationName(node) || node.namedChildren.find(n => n.type === 'simple_identifier' || n.type === 'type_identifier')?.text || ''
}

export function words(text: string) {
  const tokens = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]{3,}/g) || []
  return tokens.map(t => t.length > 5 ? t.replace(/(?:ing|ed|ion|s|e)$/, '') : t)
}

// Only declaration starts can become jump targets. Keep helpers nested inside a
// function out of the ranking, but consider methods of a class or Rust impl.
function symbols(root: Node, offset: number, terms: Set<string>, imported: Set<string>) {
  const result: SymbolBlock[] = []
  for (const node of root.descendantsOfType(definitions)) {
    const isClass = CLASS_LIKE_TYPES.has(node.type)
    const value = node.childForFieldName('value')
    const arrow = value && ['arrow_function', 'function_expression', 'function'].includes(value.type)
    if (!isClass && !arrow && !FUNCTION_LIKE_TYPES.has(node.type)) continue
    const body = (arrow ? value : node).childForFieldName('body')
      || node.namedChildren.find(n => n.type === 'function_body' || n.type === 'class_body')
    if (!body || body.isMissing() || node.type === 'impl_item') continue
    const name = identifier(node)
    if (!name) continue
    let parent = node.parent
    let exported = false
    while (parent && wrappers.has(parent.type)) {
      exported ||= parent.type === 'export_statement'
      parent = parent.parent
    }
    const enclosing = parent?.parent
    const owner = enclosing && CLASS_LIKE_TYPES.has(enclosing.type) ? identifier(enclosing) : ''
    if (parent?.id !== root.id && !owner) continue
    const line = nodeStartLine(node) + offset
    const end = nodeEndLine(node) + offset
    const tokens = new Set(words(name))
    const relevance = [...tokens].filter(t => terms.has(t)).length
    const header = node.firstChild?.text || ''
    const visible = exported || /^(?:pub\b|public\b)/.test(header) || /^[A-Z]/.test(name)
    const privateMember = /^(?:private\b|#|_)/.test(header) || /^[_#]/.test(name)
    const ownerMatch = owner && words(owner).some(t => terms.has(t))
    const action = /^(?:create|run|execute|start|load|handle|connect|serve|render|stream|compile)(?:[A-Z_]|$)/.test(name)
    const score = (visible ? 2 : 0) + (ownerMatch ? 3 : 0) + (privateMember ? -4 : 0) + (imported.has(name) ? 3 : 0)
      + Math.min(6, relevance * 3) + Math.min(3, Math.log2(1 + end - line))
      + (name === 'main' ? 8 : action ? 3 : 0)
      - (isClass ? 3 : 0) - (/^(?:is|has|get|set|copy|parse|before|after)(?:[A-Z_]|$)/.test(name) ? 2 : 0)
      - (owner && !action && !relevance ? 1 : 0)
    result.push({ name, owner, line, end, score })
  }
  return result
}

/** Parse only shortlisted files. No syntax nodes survive disposal of the tree. */
export function implementationBlocks(file: string, content: string, terms: Set<string>, imported: Set<string>) {
  const component = /\.(vue|svelte)$/i.test(file)
  const lang = getLoadedGrammar(component ? 'typescript' : detectGrammarForPath(file))
  if (!lang) return []
  const parser = new Parser()
  function parse(text: string, offset: number) {
    const tree = parser.parse(text)
    try { return symbols(tree.rootNode, offset, terms, imported) }
    finally { tree.delete() }
  }
  try {
    parser.setLanguage(lang)
    if (!component) return parse(content, 0)
    const blocks = /<!--[\s\S]*?-->|<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi
    return [...content.matchAll(blocks)].flatMap(m => {
      const start = m.index + m[0].indexOf('>') + 1
      return m[1] ? parse(m[1], content.slice(0, start).split('\n').length - 1) : []
    })
  } finally { parser.delete() }
}

// Short definitions stay intact. For long definitions retain the signature,
// a contiguous body window and the end, marking omitted lines explicitly.
export function blockText(lines: string[], block: SymbolBlock, limit: number) {
  const part = lines.slice(block.line - 1, block.end)
  const prefix = block.owner ? '[' + block.owner + '] ' : ''
  const text = prefix + part.join('\n').trim()
  if (text.length <= limit) return text
  const gap = '\n…\n'
  const budget = limit - gap.length - prefix.length
  let head = part[0].trim(), tail = ''
  if (head.length > budget) return ''
  for (let i = part.length - 1; i > 0; i--) {
    if (tail.length + part[i].length + 1 > budget * 0.34) break
    tail = part[i] + '\n' + tail
  }
  for (const line of part.slice(1)) {
    if (head.length + line.length + 1 + tail.length > budget) break
    head += '\n' + line
  }
  return prefix + head + gap + tail.trimEnd()
}
