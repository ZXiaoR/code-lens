import type { Node } from 'web-tree-sitter'
import { isCommentNode, isNode, nodeEndLine, nodeStartLine } from './nodes.js'

// Both limits are local reading constraints. A statement with no safe inner
// boundary stays intact even if it exceeds the target.
const MAX_LINES = 96
export const MAX_CHARS = 6000
const statementLists = new Set(['block', 'statement_block', 'compound_statement', 'body_statement',
  'statements', 'function_body', 'do_block', 'declaration_list', 'switch_body', 'class_body',
  'statement_list', 'element', 'jsx_element', 'content', 'list', 'dictionary',
  'array', 'object', 'block_mapping', 'block_sequence', 'field_declaration_list', 'flow_sequence', 'flow_mapping'])

export function partitioner(lines: string[]) {
  const prefix = [0]
  for (const line of lines) prefix.push(prefix[prefix.length - 1] + line.length + 1)
  const large = (start: number, end: number) =>
    end - start + 1 > MAX_LINES || prefix[end] - prefix[start - 1] > MAX_CHARS

  function split(body: Node, start: number, end: number) {
    if (!large(start, end)) return [start]
    const candidates: number[] = []
    function collect(node: Node) {
      if (['template_string', 'string', 'heredoc_body', 'regex'].includes(node.type)) return
      const items = node.namedChildren.filter(isNode)
      if (statementLists.has(node.type)) {
        let previousEnd = 0
        let commentStart = 0
        for (const child of items) {
          if (['start_tag', 'end_tag', 'jsx_opening_element', 'jsx_closing_element'].includes(child.type)) continue
          const line = nodeStartLine(child)
          if (isCommentNode(child)) {
            if (!commentStart && line > previousEnd) commentStart = line
            if (!commentStart) previousEnd = nodeEndLine(child)
            continue
          }
          const from = commentStart || line
          if (previousEnd && from > previousEnd && !child.hasError) candidates.push(from)
          previousEnd = nodeEndLine(child)
          commentStart = 0
        }
      }
      for (const item of items) {
        if (!item.hasError && large(nodeStartLine(item), nodeEndLine(item))) collect(item)
      }
    }
    collect(body)
    candidates.sort((a, b) => a - b)
    const starts = [start]
    let index = 0
    while (large(starts[starts.length - 1], end)) {
      const last = starts[starts.length - 1]
      let best = 0
      let preferred = 0
      let resume = index
      while (index < candidates.length) {
        const line = candidates[index]
        if (line > end) break
        if (line > last && large(last, line - 1) && best) break
        index++
        if (line <= last) continue
        best = line
        if (!lines[line - 2]?.trim() && (line - last >= MAX_LINES / 2 ||
          prefix[line - 1] - prefix[last - 1] >= MAX_CHARS / 2)) {
          preferred = line
          resume = index
        }
      }
      if (!best) break
      if (preferred) index = resume
      starts.push(preferred || best)
    }
    return starts
  }
  return { large, split }
}
