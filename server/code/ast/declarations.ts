import type { Node } from 'web-tree-sitter'
import type { LocalNote } from '../types.js'
import {
  CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, IMPORT_NODE_TYPES, STRUCT_OR_ENUM_TYPES, TYPE_LIKE_TYPES,
  getDeclarationName, isCommentNode, isNode, unwrapExportOrDecorator,
} from './nodes.js'

export interface Declaration {
  kind: 'function' | 'class' | 'namespace' | 'type' | 'section' | 'statement'
  name: string | null
  body?: Node | null
  localNote?: LocalNote
}

const script = new Set(['javascript', 'typescript', 'tsx'])
const literal = new Set(['number', 'true', 'false', 'string', 'null'])
const containers = new Set(['namespace_declaration', 'namespace_definition', 'internal_module'])
const bodies = new Set(['class_body', 'declaration_list', 'block', 'compound_statement',
  'statement_block', 'function_body', 'template_body', 'contract_body', 'field_declaration_list', 'body_statement'])

function bodyOf(node: Node) {
  return node.childForFieldName('body') ?? node.namedChildren.find(n => n && bodies.has(n.type))
}

function localNote(outer: Node, node: Node, grammar: string): LocalNote | undefined {
  if (outer.hasError) return
  if (IMPORT_NODE_TYPES.has(outer.type)) return 'import'
  if (!script.has(grammar)) return
  if (outer.type === 'export_statement' && outer.childForFieldName('source')) return 'reexport'
  if (node.type === 'type_alias_declaration' || node.type === 'interface_declaration') return 'type'
  if (node.type !== 'lexical_declaration' || node.firstChild?.type !== 'const') return
  const items = node.namedChildren.filter(isNode).filter(n => !isCommentNode(n))
  if (items.length && items.every(d => d.type === 'variable_declarator' && d.childForFieldName('name')?.type === 'identifier'
    && literal.has(d.childForFieldName('value')?.type ?? ''))) return 'constant'
}

// Grammar-specific wrappers are resolved here. The line partitioner only
// needs the declaration category, its actual name and its child container.
export function describe(outer: Node, grammar: string): Declaration {
  const node = unwrapExportOrDecorator(outer)
  const name = getDeclarationName(node)
  const note = localNote(outer, node, grammar)
  if (containers.has(node.type)) return { kind: 'namespace', name, body: bodyOf(node) }
  if (CLASS_LIKE_TYPES.has(node.type) || (grammar === 'ruby' && ['class', 'module'].includes(node.type))) {
    return { kind: 'class', name, body: bodyOf(node) }
  }
  if (FUNCTION_LIKE_TYPES.has(node.type)) return { kind: 'function', name, body: bodyOf(node) }
  if (TYPE_LIKE_TYPES.has(node.type) || STRUCT_OR_ENUM_TYPES.has(node.type)) return { kind: 'type', name, localNote: note }
  if (script.has(grammar)) {
    const field = node.type === 'public_field_definition' || node.type === 'field_definition'
    const decl = field ? node : node.namedChildren.find(d => d?.type === 'variable_declarator')
    const value = decl?.childForFieldName('value')
    if (value && ['arrow_function', 'function_expression', 'generator_function'].includes(value.type)) {
      return { kind: 'function', name: getDeclarationName(decl), body: bodyOf(value) }
    }
  }
  if (grammar === 'dart' && ['method_signature', 'function_signature'].includes(node.type)) {
    const signature = node.type === 'method_signature' ? node.firstNamedChild : node
    const body = node.nextNamedSibling
    return { kind: 'function', name: getDeclarationName(signature), body: body?.type === 'function_body' ? body : null }
  }
  if (grammar === 'ocaml' && node.type === 'value_definition') {
    const binding = node.firstNamedChild
    if (binding?.type === 'let_binding' && binding.namedChildren.some(child => child?.type === 'parameter')) {
      return { kind: 'function', name: binding.childForFieldName('pattern')?.text ?? null, body: binding.childForFieldName('body') }
    }
  }
  if (grammar === 'elixir' && node.type === 'call') {
    const target = node.childForFieldName('target')
    const first = node.namedChildren.find(c => c?.type === 'arguments')?.firstNamedChild
    const body = node.namedChildren.find(c => c?.type === 'do_block')
    if (target?.type === 'identifier' && target.text === 'defmodule' && first?.type === 'alias') {
      return { kind: 'namespace', name: first.text, body }
    }
    if (target?.type === 'identifier' && ['def', 'defp', 'defmacro', 'defmacrop'].includes(target.text)) {
      const id = first?.type === 'call' ? first.childForFieldName('target') : first
      if (id?.type === 'identifier') return { kind: 'function', name: id.text, body }
    }
  }
  return { kind: 'statement', name, body: note ? undefined : node, localNote: note }
}
