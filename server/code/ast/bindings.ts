import type { Node } from 'web-tree-sitter'
import { FUNCTION_LIKE_TYPES, isNode, nodeStartLine } from './nodes.js'

const functionTypes = new Set([...FUNCTION_LIKE_TYPES, 'function_expression', 'generator_function', 'arrow_function'])
const typeOnly = new Set([
  'ambient_declaration', 'interface_declaration', 'type_alias_declaration', 'type_annotation',
  'type_arguments', 'type_parameters', 'type_query', 'object_type', 'abstract_method_signature',
  'method_signature', 'function_signature', 'implements_clause',
])

type Definition = { kind: 'definition'; name: string; line: number }
type Import = { kind: 'import'; spec: string; name: string; line: number; declaration: string }
type Binding = Definition | Import | null
type Scope = { parent?: Scope; names: Map<string, Binding>; parameters?: Map<string, number | null>; boundary: boolean }
type Forward = { kind: 'local'; name: string }

function declare<T>(names: Map<string, T | null>, name: string, value: T | null) {
  if (name) names.set(name, names.has(name) ? null : value)
}

function lookup(scope: Scope | undefined, name: string): Scope | undefined {
  while (scope && !scope.names.has(name)) scope = scope.parent
  return scope
}

function boundary(scope: Scope) {
  while (!scope.boundary && scope.parent) scope = scope.parent
  return scope
}

function patternNames(pattern: Node | null, visit: (name: string, node: Node) => void) {
  if (!pattern) return
  switch (pattern.type) {
    case 'identifier': case 'shorthand_property_identifier_pattern': visit(pattern.text, pattern); break
    case 'required_parameter': case 'optional_parameter': patternNames(pattern.childForFieldName('pattern'), visit); break
    case 'object_assignment_pattern': case 'assignment_pattern': patternNames(pattern.childForFieldName('left'), visit); break
    case 'pair_pattern': patternNames(pattern.childForFieldName('value'), visit); break
    case 'object_pattern': case 'array_pattern': case 'rest_pattern': case 'formal_parameters':
      for (const child of pattern.namedChildren.filter(isNode)) patternNames(child, visit)
  }
}

function definition(node: Node | null, fallback = ''): Definition | null {
  if (!node || !['function_declaration', 'function_expression', 'arrow_function', 'generator_function',
    'generator_function_declaration', 'class_declaration', 'class'].includes(node.type)) return null
  return { kind: 'definition', name: node.childForFieldName('name')?.text || fallback, line: nodeStartLine(node) }
}

function moduleStatement(node: Node, scope: Scope, exports: Map<string, Binding | Forward>) {
  const spec = node.childForFieldName('source')?.text.slice(1, -1)
  const line = nodeStartLine(node)
  const declaration = node.type === 'import_statement' ? node.text : ''
  const imported = (name: string): Import => ({ kind: 'import', spec: spec!, name, line, declaration })
  const tokens = node.children.filter(isNode).filter(c => c.type !== 'comment')
  const types = tokens[1]?.type === 'type'
  if (node.type === 'import_statement') {
    const required = node.namedChildren.find(n => n?.type === 'import_require_clause')
    const alias = required?.firstNamedChild
    if (alias?.type === 'identifier') declare(scope.names, alias.text, null)
    const clause = node.namedChildren.filter(isNode).find(n => n.type === 'import_clause')
    if (!clause || !spec) return
    function bind(local: string, name: string, typeOnly = false) {
      declare(scope.names, local, types || typeOnly ? null : imported(name))
    }
    for (const child of clause.namedChildren.filter(isNode)) {
      if (child.type === 'identifier') bind(child.text, 'default')
      if (child.type === 'namespace_import') bind(child.lastNamedChild!.text, '*')
      if (child.type === 'named_imports') for (const item of child.namedChildren.filter(isNode)) {
        const name = item.childForFieldName('name')?.text
        if (name) bind(item.childForFieldName('alias')?.text || name, name, item.firstChild?.type === 'type')
      }
    }
    return
  }
  if (types) return
  const local = (name: string): Forward => ({ kind: 'local', name })
  const value = node.childForFieldName('value')
  const decl = node.childForFieldName('declaration')
  // An overload signature and its implementation share a name. Only the
  // implementation can provide a runtime export or a callable body.
  if (decl && typeOnly.has(decl.type)) return
  const name = decl?.childForFieldName('name')?.text
  if (tokens[1]?.type === 'default') {
    const ref = name || (value?.type === 'identifier' ? value.text : '')
    declare(exports, 'default', ref ? local(ref) : definition(value, 'default'))
  } else if (name) declare(exports, name, local(name))
  else if (decl?.type === 'lexical_declaration') {
    for (const item of decl.namedChildren.filter(isNode)) {
      const id = item.childForFieldName('name')
      if (id?.type === 'identifier') declare(exports, id.text, local(id.text))
    }
  }
  const clause = node.namedChildren.filter(isNode).find(n => n.type === 'export_clause')
  for (const item of clause?.namedChildren.filter(isNode) || []) {
    const id = item.childForFieldName('name')?.text
    if (id && item.firstChild?.type !== 'type') {
      declare(exports, item.childForFieldName('alias')?.text || id, spec ? imported(id) : local(id))
    }
  }
}

// Collect declarations before resolving uses. Even unsupported declarations
// must hide outer bindings, including references in the temporal dead zone.
export function indexBindings(root: Node) {
  const file: Scope = { names: new Map(), boundary: true }
  const exports = new Map<string, Binding | Forward>()
  const writes: { scope: Scope; name: string }[] = []
  const references = new Map<number, Scope>()
  const stack = [{ node: root, scope: file }]
  while (stack.length) {
    const { node, scope } = stack.pop()!
    const type = node.type
    if (type === 'ERROR' || node.isMissing || typeOnly.has(type)) continue
    if (type === 'import_statement' || type === 'export_statement') {
      if (scope === file && !node.hasError) moduleStatement(node, file, exports)
      if (type === 'import_statement') continue
    }
    if (type === 'identifier' || type === 'shorthand_property_identifier') references.set(node.id, scope)
    const fn = functionTypes.has(type)
    const name = node.childForFieldName('name')
    if (name && ['function_declaration', 'generator_function_declaration', 'class_declaration'].includes(type)) {
      declare(scope.names, name.text, definition(node))
    }
    // These declarations introduce runtime names even when their contents
    // cannot be expanded as a dependency. Interfaces and type aliases do not.
    if (name && ['enum_declaration', 'abstract_class_declaration', 'internal_module'].includes(type)) {
      declare(scope.names, name.text, null)
    }
    if (type === 'variable_declarator' && name) {
      const dest = node.parent?.type === 'variable_declaration' ? boundary(scope) : scope
      const init = node.childForFieldName('value')
      const fixed = name.type === 'identifier' && node.parent?.firstChild?.type === 'const'
      patternNames(name, id => {
        declare(dest.names, id, fixed && init ? { kind: 'definition', name: id, line: nodeStartLine(node.parent!) } : null)
      })
    }
    if (['assignment_expression', 'augmented_assignment_expression', 'update_expression'].includes(type)) {
      const lhs = node.childForFieldName(type === 'update_expression' ? 'argument' : 'left')
      const object = lhs?.childForFieldName('object')
      // A direct member write invalidates assumptions about that receiver.
      patternNames(object?.type === 'identifier' ? object : lhs, name => writes.push({ scope, name }))
    }
    let childScope = scope
    if (fn || ['statement_block', 'catch_clause', 'switch_body', 'for_statement', 'for_in_statement',
      'class', 'class_declaration', 'abstract_class_declaration', 'class_static_block', 'internal_module', 'enum_body', 'with_statement'].includes(type)) {
      childScope = { parent: type === 'with_statement' ? undefined : scope, names: new Map(), boundary: fn || type === 'class_static_block' }
      const shadow = (id: string) => declare(childScope.names, id, null)
      if (type === 'enum_body') {
        // Unqualified member references are local to initializers, including
        // invalid forward references. Never fall through to an outer import.
        for (const member of node.namedChildren.filter(isNode)) {
          let key = member.type === 'enum_assignment' ? member.childForFieldName('name') : member
          if (key?.type === 'computed_property_name') key = key.firstNamedChild
          if (key?.type === 'property_identifier') shadow(key.text)
          else if (key?.type === 'string') shadow(key.text.slice(1, -1))
        }
      }
      if (fn || type === 'catch_clause') {
        patternNames(node.childForFieldName('parameters') || node.childForFieldName('parameter'), (id, param) => {
          shadow(id)
          // A declaration is navigable even when its runtime value is unknown.
          declare(childScope.parameters ??= new Map(), id, nodeStartLine(param))
        })
      }
      if (type === 'for_in_statement') {
        const kind = node.childForFieldName('kind')?.type
        patternNames(node.childForFieldName('left'), id => {
          if (!kind) writes.push({ scope, name: id })
          else if (kind === 'var') declare(boundary(scope).names, id, null)
          else shadow(id)
        })
      }
      if (name && ['function_expression', 'generator_function', 'class'].includes(type)) shadow(name.text)
    }
    for (const child of node.namedChildren.filter(isNode)) {
      stack.push({ node: child, scope: fn && name?.id === child.id ? scope : childScope })
    }
  }
  const globalWrites = new Set<string>()
  for (const { scope, name } of writes) {
    const owner = lookup(scope, name)
    if (owner) owner.names.set(name, null)
    else globalWrites.add(name)
  }
  const exposed = new Map<string, Binding>()
  for (const [id, ref] of exports) exposed.set(id, ref?.kind === 'local' ? file.names.get(ref.name) || null : ref)
  function bindingOf(id: Node) {
    const name = id.text
    return lookup(references.get(id.id), name)?.names.get(name)
  }
  function isUnbound(id: Node) {
    let scope = references.get(id.id)
    const name = id.text
    while (scope && !scope.names.has(name)) {
      if (scope === file) return !globalWrites.has(name)
      scope = scope.parent
    }
    return false
  }
  function parameterLine(id: Node) {
    return lookup(references.get(id.id), id.text)?.parameters?.get(id.text)
  }
  return { exposed, bindingOf, isUnbound, parameterLine }
}
