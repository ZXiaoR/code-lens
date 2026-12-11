import type Parser from 'web-tree-sitter'
import { nodeStartLine, nodeEndLine, isCommentNode, CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, TYPE_LIKE_TYPES, STRUCT_OR_ENUM_TYPES, IMPORT_NODE_TYPES } from './nodes.js'

const CHAIN_CLAUSE_TYPES = new Set([
  'else_clause',
  'elif_clause',
  'catch_clause',
  'except_clause',
  'finally_clause',
])

const FOLDABLE_NODE_TYPES = new Set([
  ...CLASS_LIKE_TYPES,
  ...FUNCTION_LIKE_TYPES,
  ...TYPE_LIKE_TYPES,
  ...STRUCT_OR_ENUM_TYPES,
  ...CHAIN_CLAUSE_TYPES,
  ...IMPORT_NODE_TYPES,
  'export_statement',
  'decorated_definition',
  'lexical_declaration',
  'variable_declaration',
  'const_declaration',
  'var_declaration',
  'if_statement',
  'if_expression',
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'enhanced_for_statement',
  'for_expression',
  'while_statement',
  'while_expression',
  'loop_expression',
  'do_statement',
  'switch_statement',
  'switch_expression',
  'switch_case',
  'switch_default',
  'case_clause',
  'default_clause',
  'match_expression',
  'match_arm',
  'try_statement',
  'with_statement',
  'select_statement',
  'statement_block',
  'block',
  'compound_statement',
  'class_body',
  'declaration_list',
  'interface_body',
  'enum_body',
  'object_type',
  'field_declaration_list',
  'import_spec_list',
  'named_imports',
  'object',
  'array',
  'dictionary',
  'list',
  'jsx_element',
  'element',
  'arrow_function',
  'function_expression',
  'func_literal',
  'closure_expression',
  'block_mapping_pair',
  'block_sequence_item',
])

/**
 * Crash-proof VS Code indentation-based folding fallback for unknown file extensions.
 * Purely stateless per line indentation: a weird string/quote on one line can never poison later lines.
 */
export function computeIndentFoldRanges(lines: string[]): [number, number][] {
  const ranges = new Map<number, number>()
  if (lines.length < 3) return []

  const nonEmpty: { lineNum: number; indent: number; isClosingOnly: boolean }[] = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (!trimmed) continue
    let col = 0
    for (let k = 0; k < raw.length; k++) {
      if (raw[k] === ' ') col++
      else if (raw[k] === '\t') col += 4 - (col % 4)
      else break
    }
    const isClosingOnly = /^[\]})]+[,;]?$/.test(trimmed)
    nonEmpty.push({ lineNum: i + 1, indent: col, isClosingOnly })
  }

  for (let idx = 0; idx < nonEmpty.length - 1; idx++) {
    const cur = nonEmpty[idx]
    const next = nonEmpty[idx + 1]
    if (cur.isClosingOnly || next.indent <= cur.indent) continue

    let endLine = next.lineNum
    for (let j = idx + 1; j < nonEmpty.length; j++) {
      const sub = nonEmpty[j]
      if (sub.indent > cur.indent) {
        endLine = sub.lineNum
      } else if (sub.indent === cur.indent && sub.isClosingOnly) {
        endLine = sub.lineNum
        break
      } else {
        break
      }
    }
    if (endLine > cur.lineNum) {
      ranges.set(cur.lineNum, endLine)
    }
  }

  return Array.from(ranges.entries()).sort((a, b) => a[0] - b[0])
}

export function extractFoldRangesFromTree(rootNode: Parser.SyntaxNode): [number, number][] {
  const rangeMap = new Map<number, number>()
  const setRange = (start, end) => {
    if (end <= start) return
    const prev = rangeMap.get(start)
    if (!prev || end > prev) {
      rangeMap.set(start, end)
    }
  }

  const walk = (node) => {
    const type = node.type
    const sLine = nodeStartLine(node)
    const eLine = nodeEndLine(node)

    if (isCommentNode(node)) {
      if (eLine - sLine >= 2) {
        setRange(sLine, eLine)
      }
      return
    }

    if (eLine > sLine && FOLDABLE_NODE_TYPES.has(type)) {
      // Check if this is an `if_statement` / `try_statement` with `else_clause` / `catch_clause` / `finally_clause`
      let firstContinuationLine = 0
      for (let i = 0; i < node.namedChildCount; i++) {
        const ch = node.namedChild(i)
        if (ch && CHAIN_CLAUSE_TYPES.has(ch.type)) {
          const cs = nodeStartLine(ch)
          if (cs > sLine) {
            firstContinuationLine = cs
            break
          }
        }
      }

      if (firstContinuationLine > 0) {
        if (firstContinuationLine - 1 > sLine) {
          setRange(sLine, firstContinuationLine - 1)
        }
      } else {
        // Skip redundant inner body block fold on closing `) {` line of a multi-line function/if header
        const isBodyBlock =
          type === 'statement_block' ||
          type === 'block' ||
          type === 'compound_statement' ||
          type === 'class_body' ||
          type === 'declaration_list'
        const parent = node.parent
        const redundantBodyOnMultiHeader =
          isBodyBlock &&
          parent &&
          nodeStartLine(parent) < sLine &&
          nodeEndLine(parent) === eLine &&
          !CHAIN_CLAUSE_TYPES.has(parent.type)

        if (!redundantBodyOnMultiHeader && (eLine - sLine >= 2 || CHAIN_CLAUSE_TYPES.has(type))) {
          setRange(sLine, eLine)
        }
      }
    }

    // Group consecutive single-line comments (3+ lines) inside block containers
    let cRunStart = 0
    let cRunEnd = 0
    const flushComments = () => {
      if (cRunStart > 0 && cRunEnd - cRunStart >= 2) {
        setRange(cRunStart, cRunEnd)
      }
      cRunStart = 0
      cRunEnd = 0
    }

    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i)
      if (!child) continue
      if (isCommentNode(child)) {
        const cs = nodeStartLine(child)
        const ce = nodeEndLine(child)
        if (ce === cs && (cRunStart === 0 || cs === cRunEnd + 1)) {
          if (cRunStart === 0) cRunStart = cs
          cRunEnd = ce
        } else {
          flushComments()
          if (ce - cs >= 2) setRange(cs, ce)
          else {
            cRunStart = cs
            cRunEnd = ce
          }
        }
      } else {
        flushComments()
        walk(child)
      }
    }
    flushComments()
  }

  walk(rootNode)
  return Array.from(rangeMap.entries()).sort((a, b) => a[0] - b[0])
}
