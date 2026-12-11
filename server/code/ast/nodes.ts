import type Parser from 'web-tree-sitter'

export function nodeStartLine(node: Parser.SyntaxNode): number {
  return node.startPosition.row + 1
}

export function nodeEndLine(node: Parser.SyntaxNode): number {
  const { startPosition, endPosition } = node
  if (endPosition.column === 0 && endPosition.row > startPosition.row) {
    return endPosition.row
  }
  return endPosition.row + 1
}

export function isCommentNode(node: Parser.SyntaxNode): boolean {
  return node.type === 'comment' || node.type === 'line_comment' || node.type === 'block_comment'
}

export const IMPORT_NODE_TYPES = new Set([
  'package_clause',
  'package_declaration',
  'import_statement',
  'import_from_statement',
  'import_declaration',
  'use_declaration',
  'preproc_include',
])

export const CLASS_LIKE_TYPES = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'class_definition',
  'class_specifier',
  'impl_item',
])

export const FUNCTION_LIKE_TYPES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_definition',
  'function_item',
  'method_definition',
  'method_declaration',
  'constructor_declaration',
])

export const OVERLOAD_OR_SIG_TYPES = new Set([
  'method_signature',
  'function_signature',
  'abstract_method_signature',
])

export const TYPE_LIKE_TYPES = new Set([
  'interface_declaration',
  'type_alias_declaration',
  'trait_item',
  'type_item',
  'type_declaration',
])

export const STRUCT_OR_ENUM_TYPES = new Set([
  'struct_item',
  'struct_specifier',
  'enum_item',
  'enum_declaration',
  'enum_specifier',
])

export function getDeclarationName(node: Parser.SyntaxNode | null | undefined): string | null {
  if (!node) return null
  const nameNode = node.childForFieldName('name')
  if (nameNode) {
    // Strip generics if any (e.g. `Engine<'a>` -> `Engine`)
    const text = nameNode.text.trim()
    const m = text.match(/^([A-Za-z_$#][\w$]*)/)
    return m ? m[1] : text || null
  }
  if (node.type === 'impl_item') {
    const typeNode = node.childForFieldName('type')
    if (typeNode) {
      const m = typeNode.text.trim().match(/^([A-Za-z_]\w*)/)
      return m ? m[1] : null
    }
  }
  if (node.type === 'type_declaration') {
    // Go `type Foo struct` wraps `type_spec`
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i)
      if (ch?.type === 'type_spec') return getDeclarationName(ch)
    }
  }
  if (
    node.type === 'lexical_declaration' ||
    node.type === 'variable_declaration' ||
    node.type === 'const_declaration' ||
    node.type === 'var_declaration'
  ) {
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i)
      if (ch && (ch.type === 'variable_declarator' || ch.type === 'const_spec' || ch.type === 'var_spec')) {
        const n = getDeclarationName(ch)
        if (n) return n
      }
    }
  }
  return null
}

export function unwrapExportOrDecorator(node: Parser.SyntaxNode): Parser.SyntaxNode {
  let cur = node
  while (
    cur &&
    (cur.type === 'export_statement' ||
      cur.type === 'decorated_definition' ||
      cur.type === 'attributed_item')
  ) {
    const inner =
      cur.childForFieldName('declaration') ||
      cur.childForFieldName('definition') ||
      (() => {
        for (let i = 0; i < cur.namedChildCount; i++) {
          const ch = cur.namedChild(i)
          if (ch && ch.type !== 'decorator' && ch.type !== ' export' && !isCommentNode(ch)) {
            return ch
          }
        }
        return null
      })()
    if (!inner) break
    cur = inner
  }
  return cur
}
