import type { Node } from 'web-tree-sitter'
import { indexBindings } from './bindings.js'
import type { AstContext, AstDefinition, AstReference } from '../types.js'
import { nodeStartLine, nodeEndLine, getDeclarationName, FUNCTION_LIKE_TYPES, CLASS_LIKE_TYPES, TYPE_LIKE_TYPES, STRUCT_OR_ENUM_TYPES } from './nodes.js'

// Keep only serializable source facts; Tree-sitter nodes are freed after parsing.
export function extractContextMetadata(root: Node, grammar: string): AstContext {
  const definitions: AstDefinition[] = []
  const references: AstReference[] = []
  const script = ['javascript', 'typescript', 'tsx'].includes(grammar)
  const symbolLinks: AstContext['symbolLinks'] = script ? [] : undefined
  const bindings = script && !root.hasError ? indexBindings(root) : undefined
  const exports: AstContext['exports'] = []
  for (const [name, target] of bindings?.exposed ?? []) {
    if (!target) continue
    if (target.kind === 'import') exports.push({ name, local: target.name, spec: target.spec, line: target.line })
    else exports.push({ name, local: target.name, line: target.line })
  }
  const controlFlow: { line: number; depth: number }[] = []
  const branchTypes = new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement',
    'do_statement', 'switch_case', 'catch_clause', 'conditional_expression', 'if_expression', 'match_arm'])
  const functions = new Set([...FUNCTION_LIKE_TYPES, 'arrow_function', 'function_expression', 'lambda'])
  const declarationTypes = new Set([...FUNCTION_LIKE_TYPES, ...CLASS_LIKE_TYPES,
    ...TYPE_LIKE_TYPES, ...STRUCT_OR_ENUM_TYPES, 'variable_declarator',
    'public_field_definition', 'field_definition'])
  const walk = (node: Node, owner: string | null = null, fn: number | null = null, depth = 0) => {
    if (functions.has(node.type)) depth = 0
    if (branchTypes.has(node.type)) {
      depth++
      controlFlow.push({ line: nodeStartLine(node), depth })
    }
    if (node.type === 'import_statement') return
    let nextOwner = owner
    if (CLASS_LIKE_TYPES.has(node.type)) nextOwner = getDeclarationName(node)
    if (declarationTypes.has(node.type)) {
      const name = getDeclarationName(node)
      const parentNode = node.parent
      const sourceNode = node.type === 'variable_declarator' && parentNode &&
        ['lexical_declaration', 'variable_declaration'].includes(parentNode.type) ? parentNode : node
      if (name) definitions.push({ name, startLine: nodeStartLine(sourceNode), endLine: nodeEndLine(sourceNode),
        owner, functionStart: fn })
    }
    const nextFn = functions.has(node.type) ? nodeStartLine(node) : fn
    if (['identifier', 'shorthand_property_identifier', 'type_identifier', 'property_identifier'].includes(node.type)) {
      const parent = node.parent
      const isName = parent?.childForFieldName('name')?.id === node.id
      const member = node.type === 'property_identifier'
      const object = member ? parent?.childForFieldName('object') : null
      const receiver = object && ['identifier', 'this', 'self'].includes(object.type) ? object.text : null
      if (!isName && (!member || receiver)) {
        const ref: AstReference = { name: node.text, line: nodeStartLine(node), owner: nextOwner,
          functionStart: nextFn, member, receiver }
        const binding = bindings?.bindingOf(object ?? node)
        if (binding?.kind === 'import') {
          if (member === (binding.name === '*')) ref.imported = {
            local: member ? receiver + '.' + ref.name : ref.name, imported: member ? ref.name : binding.name,
            spec: binding.spec, declaration: binding.declaration,
          }
        } else if (binding && !member) {
          ref.bindingLine = binding.line
        }
        if (symbolLinks && bindings) {
          const position = { line: ref.line, column: node.startPosition.column, name: ref.name }
          if (ref.imported && /^(?:\.{1,2}|@|~)\//.test(ref.imported.spec)) {
            symbolLinks.push({ ...position, spec: ref.imported.spec, symbol: ref.imported.imported })
          } else if (!member) {
            const targetLine = ref.bindingLine ?? bindings.parameterLine(node)
            if (targetLine && targetLine !== ref.line) symbolLinks.push({ ...position, targetLine })
          }
        }
        // Unbound JS identifiers (including shadowed names and type-only imports)
        // never fall through to name matching. Other grammars only supply hints.
        if (!script || ref.imported || ref.bindingLine || receiver === 'this') references.push(ref)
      }
    }
    for (const child of node.namedChildren) if (child) walk(child, nextOwner, nextFn, depth)
  }
  walk(root)
  return { definitions, references, exports, controlFlow, symbolLinks }
}
