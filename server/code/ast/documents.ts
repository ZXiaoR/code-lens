import type { Node } from 'web-tree-sitter'
import { isNode } from './nodes.js'

export const markup = new Set(['vue', 'svelte', 'html', 'xml'])
const structured = new Set(['css', 'scss', 'sql', 'dockerfile', 'json', 'yaml', 'toml', ...markup])

function elements(node: Node): Node[] {
  const children = node.namedChildren.filter(isNode)
  const tag = node.firstNamedChild?.firstNamedChild?.text.toLowerCase()
  // Unwrap the outer document, retaining nested component subtrees intact.
  if (node.type === 'template_element' || tag === 'html' || tag === 'body' || tag === 'head') {
    const sections = children.filter(child => !['start_tag', 'end_tag'].includes(child.type) && child.text.trim())
    if (sections.length) return sections.flatMap(elements)
  }
  return [node]
}

export function documentSections(root: Node, grammar: string) {
  if (!structured.has(grammar)) return
  const top = root.namedChildren.filter(isNode)
  if (grammar === 'json' || grammar === 'yaml') {
    let items = top
    while (items.length === 1 && ['document', 'block_node', 'block_mapping', 'flow_node', 'flow_mapping',
      'block_sequence', 'flow_sequence', 'object', 'array'].includes(items[0].type)) {
      const children = items[0].namedChildren.filter(isNode)
      if (!children.length) break
      items = children
    }
    return items
  }
  if (grammar === 'xml') {
    const content = root.childForFieldName('root')?.namedChildren.find(n => n?.type === 'content')
    const children = content?.namedChildren.filter(isNode).filter(n => n.type === 'element')
    return children?.length ? children : top
  }
  if (markup.has(grammar)) return top.filter(n => n.text.trim()).flatMap(elements)
  return top
}

export function sectionName(node: Node, grammar: string) {
  let label: string | undefined
  if (markup.has(grammar)) label = node.firstNamedChild?.firstNamedChild?.text
  else if (grammar === 'dockerfile') label = node.firstChild?.text
  else if (grammar === 'sql') label = node.firstNamedChild?.firstChild?.text
  else if (grammar === 'css' || grammar === 'scss' || grammar === 'toml') label = node.firstNamedChild?.text
  else label = node.childForFieldName('key')?.text
  return label?.trim().split('\n')[0].slice(0, 80) || null
}
