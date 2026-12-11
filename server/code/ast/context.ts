import type Parser from 'web-tree-sitter'
import type { AstContext, AstDefinition, AstImport, AstReference } from '../types.js'
import { nodeStartLine, nodeEndLine, getDeclarationName, FUNCTION_LIKE_TYPES, CLASS_LIKE_TYPES, TYPE_LIKE_TYPES, STRUCT_OR_ENUM_TYPES } from './nodes.js'

// Keep only serializable source facts; Tree-sitter nodes are freed after parsing.
export function extractContextMetadata(root: Parser.SyntaxNode): AstContext {
  const definitions: AstDefinition[] = []
  const references: AstReference[] = []
  const imports: AstImport[] = []
  const controlFlow: { line: number; depth: number }[] = []
  const branchTypes = new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement',
    'do_statement', 'switch_case', 'catch_clause', 'conditional_expression', 'if_expression', 'match_arm'])
  const functions = new Set([...FUNCTION_LIKE_TYPES, 'arrow_function', 'function_expression', 'lambda'])
  const declarationTypes = new Set([...FUNCTION_LIKE_TYPES, ...CLASS_LIKE_TYPES,
    ...TYPE_LIKE_TYPES, ...STRUCT_OR_ENUM_TYPES, 'variable_declarator',
    'public_field_definition', 'field_definition'])
  const walk = (node: Parser.SyntaxNode, owner: string | null = null, fn: {startLine: number; bound: Set<string>; parent: any} | null = null, depth = 0) => {
    if (functions.has(node.type)) depth = 0
    if (branchTypes.has(node.type)) {
      depth++
      controlFlow.push({ line: nodeStartLine(node), depth })
    }
    if (node.type === 'import_statement') {
      const spec = node.childForFieldName('source')?.text?.slice(1, -1)
      if (spec) {
        const visitImport = (child) => {
          if (child.type === 'import_specifier') {
            const name = child.childForFieldName('name')?.text
            const alias = child.childForFieldName('alias')?.text || name
            if (name) imports.push({ local: alias, imported: name, spec, declaration: node.text })
            return
          }
          if (child.type === 'namespace_import') {
            const local = child.namedChildren.find((item) => item.type === 'identifier')?.text
            if (local) imports.push({ local, imported: '*', spec, declaration: node.text })
            return
          }
          if (child.type === 'import_clause') {
            const local = child.namedChildren.find((item) => item.type === 'identifier')?.text
            if (local) imports.push({ local, imported: 'default', spec, declaration: node.text })
          }
          for (const sub of child.namedChildren) visitImport(sub)
        }
        visitImport(node)
      }
      return
    }
    let nextOwner = owner
    if (CLASS_LIKE_TYPES.has(node.type)) nextOwner = getDeclarationName(node)
    if (declarationTypes.has(node.type)) {
      const name = getDeclarationName(node)
      const parentNode = node.parent
      const sourceNode = node.type === 'variable_declarator' && parentNode &&
        ['lexical_declaration', 'variable_declaration'].includes(parentNode.type) ? parentNode : node
      if (name) definitions.push({ name, startLine: nodeStartLine(sourceNode), endLine: nodeEndLine(sourceNode),
        owner, functionStart: fn?.startLine || null, type: node.type })
    }
    let nextFn = fn
    if (functions.has(node.type)) {
      const bound = new Set<string>()
      const collectNames = (part) => {
        if (!part) return
        if (part.type === 'identifier') { bound.add(part.text); return }
        // Parameter types and default expressions are references, not bindings.
        if (['required_parameter', 'optional_parameter', 'assignment_pattern'].includes(part.type)) {
          collectNames(part.childForFieldName('pattern') || part.childForFieldName('left'))
          return
        }
        for (const child of part.namedChildren) collectNames(child)
      }
      collectNames(node.childForFieldName('parameters') || node.childForFieldName('parameter'))
      nextFn = { startLine: nodeStartLine(node), bound, parent: fn }
    }
    if (node.type === 'identifier' || node.type === 'type_identifier' || node.type === 'property_identifier') {
      const parent = node.parent
      const isName = parent?.childForFieldName('name')?.id === node.id
      const isProperty = node.type === 'property_identifier'
      const receiver = isProperty ? parent?.childForFieldName('object')?.text : null
      let shadowed = false
      for (let scope = nextFn; scope; scope = scope.parent) {
        if (scope.bound.has((isProperty ? receiver : node.text) || '')) shadowed = true
      }
      if (!isName && (!isProperty || receiver)) {
        references.push({ name: node.text, line: nodeStartLine(node), owner: nextOwner,
          functionStart: nextFn?.startLine || null, member: isProperty, receiver,
          shadowed })
      }
    }
    for (const child of node.namedChildren) walk(child, nextOwner, nextFn, depth)
  }
  walk(root)
  return { definitions, references, imports, controlFlow }
}
