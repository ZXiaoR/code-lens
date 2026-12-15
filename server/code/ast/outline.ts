import type { Node } from 'web-tree-sitter'
import { describe } from './declarations.js'
import type { OutlineSymbol } from '../types.js'
import { nodeStartLine, getDeclarationName, CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, STRUCT_OR_ENUM_TYPES, TYPE_LIKE_TYPES } from './nodes.js'

export function extractOutlineFromTree(rootNode: Node, mode: 'reader' | 'identifiers' = 'reader', grammar = ''): OutlineSymbol[] {
  const outline: OutlineSymbol[] = []
  const seenKey = new Set()

  // Reader labels may be shortened. The repository index needs the literal identifier.
  const pushSym = (node: Node, kind: OutlineSymbol['kind'], label?: string | null) => {
    const line = nodeStartLine(node)
    const name = mode === 'reader' ? label ?? getDeclarationName(node) : node.childForFieldName('name')?.text
    if (!name || (mode === 'identifiers' && (name.length > 128 || !/^[_#$\p{ID_Start}][_$\p{ID_Continue}]*$/u.test(name)))) return
    const key = `${kind}:${name}:${line}`
    if (seenKey.has(key)) return
    seenKey.add(key)
    outline.push({ name, line, kind })
  }

  const walk = (node, depth) => {
    const type = node.type

    if (mode === 'reader' && ['dart', 'elixir', 'ocaml', 'ruby'].includes(grammar)) {
      const decl = describe(node, grammar)
      if (decl.kind === 'function') {
        pushSym(node, 'fn', decl.name)
        return
      }
      if (decl.kind === 'class' || decl.kind === 'namespace') {
        pushSym(node, 'class', decl.name)
        if (decl.body) walk(decl.body, depth + 1)
        return
      }
    }
    if (FUNCTION_LIKE_TYPES.has(type)) {
      pushSym(node, 'fn')
    } else if (CLASS_LIKE_TYPES.has(type) || STRUCT_OR_ENUM_TYPES.has(type)) {
      if (type !== 'impl_item') {
        pushSym(node, 'class')
      }
    } else if (TYPE_LIKE_TYPES.has(type)) {
      if (type === 'type_declaration') {
        for (let i = 0; i < node.namedChildCount; i++) {
          const spec = node.namedChild(i)
          if (spec?.type === 'type_spec') {
            const body = spec.childForFieldName('type')
            const kind = body?.type === 'struct_type' ? 'class' : 'type'
            pushSym(spec, kind)
          }
        }
      } else {
        pushSym(node, 'type')
      }
    } else if (
      type === 'variable_declarator' ||
      type === 'public_field_definition' ||
      type === 'field_definition'
    ) {
      const val = node.childForFieldName('value')
      if (val && (val.type === 'arrow_function' || val.type === 'function_expression' || val.type === 'func_literal')) {
        pushSym(node, 'fn')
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
      (mode === 'reader' && ['namespace_definition', 'namespace_declaration', 'template_body',
        'contract_body', 'body_statement', 'do_block', 'field_declaration_list'].includes(type)) ||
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
