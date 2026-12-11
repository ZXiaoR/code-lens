import type Parser from 'web-tree-sitter'
import type { OutlineSymbol } from '../types.js'
import { nodeStartLine, getDeclarationName, CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, STRUCT_OR_ENUM_TYPES, TYPE_LIKE_TYPES } from './nodes.js'

export function extractOutlineFromTree(rootNode: Parser.SyntaxNode): OutlineSymbol[] {
  const outline: OutlineSymbol[] = []
  const seenKey = new Set()

  const pushSym = (name, line, kind) => {
    if (!name || name.length < 2) return
    const key = `${kind}:${name}:${line}`
    if (seenKey.has(key)) return
    seenKey.add(key)
    outline.push({ name, line, kind })
  }

  const walk = (node, depth) => {
    const type = node.type

    if (FUNCTION_LIKE_TYPES.has(type)) {
      const name = getDeclarationName(node)
      if (name) pushSym(name, nodeStartLine(node), 'fn')
    } else if (CLASS_LIKE_TYPES.has(type) || STRUCT_OR_ENUM_TYPES.has(type)) {
      if (type !== 'impl_item') {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'class')
      }
    } else if (TYPE_LIKE_TYPES.has(type)) {
      if (type === 'type_declaration') {
        for (let i = 0; i < node.namedChildCount; i++) {
          const spec = node.namedChild(i)
          if (spec?.type === 'type_spec') {
            const name = getDeclarationName(spec)
            const body = spec.childForFieldName('type')
            const kind = body?.type === 'struct_type' ? 'class' : 'type'
            if (name) pushSym(name, nodeStartLine(spec), kind)
          }
        }
      } else {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'type')
      }
    } else if (
      type === 'variable_declarator' ||
      type === 'public_field_definition' ||
      type === 'field_definition'
    ) {
      const val = node.childForFieldName('value')
      if (val && (val.type === 'arrow_function' || val.type === 'function_expression' || val.type === 'func_literal')) {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'fn')
      }
    }

    // Recurse into top-level, export wrappers, namespaces/modules, and class/impl bodies (skip diving deep inside function expressions)
    if (
      depth === 0 ||
      type === 'export_statement' ||
      type === 'decorated_definition' ||
      type === 'lexical_declaration' ||
      type === 'variable_declaration' ||
      CLASS_LIKE_TYPES.has(type) ||
      type === 'class_body' ||
      type === 'declaration_list' ||
      type === 'block' ||
      type === 'module' ||
      type === 'internal_module'
    ) {
      // Only recurse into Python `block` if parent is `class_definition`
      if (type === 'block' && node.parent && !CLASS_LIKE_TYPES.has(node.parent.type)) {
        return
      }
      for (let i = 0; i < node.namedChildCount; i++) {
        const ch = node.namedChild(i)
        if (ch) walk(ch, depth + 1)
      }
    }
  }

  walk(rootNode, 0)
  return outline.sort((a, b) => a.line - b.line)
}
