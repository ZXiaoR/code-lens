import Parser from 'web-tree-sitter'
import type { ReferenceKind } from '../../../shared/api.js'
import { detectGrammarForPath, getLoadedGrammar } from '../ast/grammar.js'

type Node = Parser.SyntaxNode
export interface ImportSite {
  spec: string
  kind: ReferenceKind
  line: number
  symbols?: string[]
  constructed?: boolean
  member?: string
  scope?: string[]
}

// Resolve named bindings in the same lexical block only. A matching function
// name alone (including a shadowed parameter in another scope) is not evidence.
function tsxBindings(root: Node) {
  const scopes = new Map<number, Map<string, number>>()
  function bind(statement: Node, name?: string) {
    const block = statement.parent
    if (!name || !block || !['program', 'statement_block'].includes(block.type)) return
    if (!scopes.has(block.id)) scopes.set(block.id, new Map())
    scopes.get(block.id)!.set(name, statement.type === 'import_statement' ? 0 : statement.endIndex)
  }
  for (const node of root.descendantsOfType(['import_statement', 'lexical_declaration'])) {
    if (node.type === 'import_statement') {
      if (node.children[1]?.text === 'type' || node.childForFieldName('source')?.text.slice(1, -1) !== 'tsx/esm/api') continue
      for (const item of node.descendantsOfType('import_specifier')) {
        if (item.firstChild?.type === 'type' || item.childForFieldName('name')?.text !== 'tsImport') continue
        bind(node, item.childForFieldName('alias')?.text ?? 'tsImport')
      }
    } else if (node.firstChild?.type === 'const') {
      for (const decl of node.namedChildren) {
        const pattern = decl.childForFieldName('name')
        const value = decl.childForFieldName('value')
        if (pattern?.type !== 'object_pattern' || value?.type !== 'await_expression'
          || !/^import\(\s*(['"])tsx\/esm\/api\1\s*\)$/.test(value.firstNamedChild?.text || '')) continue
        for (const field of pattern.namedChildren) {
          if (field.type === 'shorthand_property_identifier_pattern' && field.text === 'tsImport') bind(node, field.text)
          const alias = field.childForFieldName('value')
          if (field.childForFieldName('key')?.text === 'tsImport' && alias?.type === 'identifier') bind(node, alias.text)
        }
      }
    }
  }
  return (call: Node, name: string) => {
    const value = call.parent?.type === 'await_expression' ? call.parent : call
    const parent = value.parent
    const stmt = parent?.type === 'variable_declarator' && parent.childForFieldName('value')?.id === value.id
      ? parent.parent : parent
    if (!stmt?.parent || !['expression_statement', 'lexical_declaration', 'variable_declaration'].includes(stmt.type)) return false
    const start = scopes.get(stmt.parent.id)?.get(name)
    return start !== undefined && call.startIndex >= start
  }
}

function scriptImports(root: Node, offset: number): ImportSite[] {
  const sites: ImportSite[] = []
  // A matching constructor name is a ranking hint only (a local can shadow it).
  const constructors = new Set(root.descendantsOfType('new_expression')
    .map(n => n.childForFieldName('constructor')?.text))
  const nodeTypes = ['import_statement', 'export_statement']
  const text = root.text
  const loader = text.includes('tsx/esm/api') ? tsxBindings(root) : undefined
  if (loader || /\b(?:import|require)\s*(?:\/\*|\()/.test(text)) nodeTypes.push('call_expression')
  for (const node of root.descendantsOfType(nodeTypes)) {
    let kind: ReferenceKind = 'import'
    let source = node.childForFieldName('source')
    if (node.type === 'call_expression') {
      const fn = node.childForFieldName('function')?.text
      const custom = fn !== 'import' && fn !== 'require'
      if (custom && (!fn || !loader?.(node, fn))) continue
      const args = node.childForFieldName('arguments')?.namedChildren.filter(n => n.type !== 'comment')
      if (!args?.length || (fn === 'require' && args.length !== 1)) continue
      if (custom && (args.length !== 2 || args[1].text !== 'import.meta.url')) continue
      source = args[0]
      kind = fn === 'require' ? 'require' : 'dynamic_import'
    } else {
      if (!source && node.firstNamedChild?.type === 'import_require_clause') {
        source = node.firstNamedChild.childForFieldName('source')
        kind = 'require'
      }
      if (!source) continue
      const clause = node.firstNamedChild
      const names = clause?.type === 'import_clause' && clause.namedChildCount === 1
        ? clause.firstNamedChild : clause
      const items = names?.namedChildren.filter(n => n.type !== 'comment') || []
      const modifier = node.children[1]
      if (modifier?.type === 'type' || (modifier?.type === 'ERROR' && modifier.text === 'type')
        || (items.length && items.every(n => n.firstChild?.type === 'type'))) {
        kind = 'type_import'
      } else if (node.type === 'export_statement') kind = 're_export'
    }
    if (!source || source.hasError() || !['string', 'template_string'].includes(source.type)) continue
    if (source.namedChildren.some(n => n.type === 'template_substitution')) continue
    const spec = source.text.slice(1, -1)
    if (!spec || spec.includes('\\')) continue
    const site: ImportSite = { spec, kind, line: node.startPosition.row + offset + 1 }
    if (kind === 'import') {
      // Keep original names through aliases. A value binding is not proof of a call.
      const symbols = node.descendantsOfType('import_specifier').flatMap(item => {
        const name = item.childForFieldName('name')
        if (!name || item.firstChild?.type === 'type') return []
        if (constructors.has((item.childForFieldName('alias') || name).text)) site.constructed = true
        return [name.text]
      })
      const binding = node.firstNamedChild?.firstNamedChild
      if (binding?.type === 'identifier') symbols.unshift(binding.text)
      if (symbols.length) site.symbols = symbols.slice(0, 12)
    }
    sites.push(site)
  }
  return sites
}

function pythonImports(root: Node, initializer: boolean): ImportSite[] {
  const sites: ImportSite[] = []
  // Only literal, top-level __all__ lists/tuples provide static export names.
  let exported: Set<string> | undefined
  if (initializer) for (const statement of root.namedChildren) {
    const assignment = statement.firstNamedChild
    if (statement.type !== 'expression_statement' || assignment?.type !== 'assignment'
      || assignment.childForFieldName('left')?.text !== '__all__') continue
    exported = new Set<string>()
    const value = assignment.childForFieldName('right')
    if (!value || !['list', 'tuple'].includes(value.type)) continue
    for (const item of value.namedChildren) {
      const match = item.type === 'string' && item.text.match(/^(['"])(\w+)\1$/)
      if (match) exported.add(match[2])
    }
  }
  for (const node of root.descendantsOfType(['import_statement', 'import_from_statement'])) {
    const base = node.childForFieldName('module_name')
    for (const child of node.namedChildren) {
      if (child.id === base?.id || child.type === 'comment') continue
      const name = child.type === 'aliased_import' ? child.childForFieldName('name') : child
      if (!name || !['dotted_name', 'wildcard_import'].includes(name.type)) continue
      const alias = child.childForFieldName('alias')?.text
      const reexport = initializer && node.parent?.id === root.id
        && (exported ? exported.has(alias || name.text) : alias === name.text)
      sites.push({ spec: base?.text || name.text, member: base ? name.text : undefined,
        kind: reexport ? 're_export' : 'import', line: child.startPosition.row + 1 })
    }
  }
  return sites
}

function rustImports(root: Node): ImportSite[] {
  const sites: ImportSite[] = []
  for (const node of root.descendantsOfType(['mod_item', 'use_declaration'])) {
    const scope: string[] = []
    for (let p = node.parent; p; p = p.parent) {
      const name = p.type === 'mod_item' && p.childForFieldName('name')
      if (name) scope.unshift(name.text)
    }
    if (node.type === 'mod_item') {
      const name = node.childForFieldName('name')
      if (name && !node.childForFieldName('body') && node.lastChild?.type === ';') {
        sites.push({ spec: name.text, kind: 'module', scope, line: node.startPosition.row + 1 })
      }
      continue
    }
    const kind = node.namedChildren.some(n => n.type === 'visibility_modifier') ? 're_export' : 'import'
    function visit(part: Node | null, prefix: string) {
      if (!part || part.type === 'line_comment' || part.type === 'block_comment') return
      if (part.type === 'use_as_clause') return visit(part.childForFieldName('path'), prefix)
      if (part.type === 'scoped_use_list') {
        const base = part.childForFieldName('path')?.text
        return visit(part.childForFieldName('list'), base ? prefix + base + '::' : prefix)
      }
      if (part.type === 'use_list') {
        for (const item of part.namedChildren) visit(item, prefix)
        return
      }
      const spec = (prefix + part.text).replace(/\s/g, '').replace(/::(?:self|\*)$/, '')
      if (spec) sites.push({ spec, kind, scope, line: part.startPosition.row + 1 })
    }
    visit(node.childForFieldName('argument'), '')
  }
  return sites
}

function jvmImports(root: Node, declarations: Set<string>): ImportSite[] {
  const top = root.namedChildren
  const pkg = top.find(n => n.type === 'package_declaration' || n.type === 'package_header')?.firstNamedChild?.text
  for (const declaration of top) {
    if (!/^(class|interface|annotation_type|enum|record|object|function|property)_declaration$/.test(declaration.type)) continue
    const name = declaration.childForFieldName('name')
      ?? declaration.namedChildren.find(n => n.type === 'type_identifier' || n.type === 'simple_identifier')
      ?? declaration.namedChildren.find(n => n.type === 'variable_declaration')?.firstNamedChild
    if (name) declarations.add(pkg ? pkg + '.' + name.text : name.text)
  }
  return root.descendantsOfType(['import_header', 'import_declaration']).flatMap(node => {
    const name = node.firstNamedChild?.text
    if (!name) return []
    const wildcard = node.namedChildren.some(n => n.type === 'asterisk' || n.type === 'wildcard_import')
    return [{ spec: name + (wildcard ? '.*' : ''), line: node.startPosition.row + 1, kind: 'import' as const }]
  })
}

export type GoEntry = 'main' | 'listener' | 'signal'

// These standard-library call sites are ordering hints, never a service label.
// Require an actual main declaration, not a filename, comment or method.
function goEntry(root: Node, imports: Node[]): GoEntry | undefined {
  const top = root.namedChildren
  if (!top.some(n => n.type === 'package_clause' && n.firstNamedChild?.text === 'main')) return
  const main = top.find(n => n.type === 'function_declaration' && n.childForFieldName('name')?.text === 'main'
    && !n.childForFieldName('result') && !n.childForFieldName('type_parameters')
    && n.childForFieldName('parameters')?.namedChildren.every(p => p.type === 'comment')
    && n.childForFieldName('body') && !n.hasError())
  if (!main) return
  const bindings = new Map<string, string>()
  for (const node of imports) {
    const spec = node.childForFieldName('path')?.text.slice(1, -1)
    if (spec) bindings.set(node.childForFieldName('name')?.text ?? spec.split('/').pop()!, spec)
  }
  let entry: GoEntry = 'main'
  for (const call of main.descendantsOfType('call_expression')) {
    const fn = call.childForFieldName('function')
    if (fn?.type !== 'selector_expression') continue
    const pkg = bindings.get(fn.childForFieldName('operand')?.text || '')
    const field = fn.childForFieldName('field')?.text || ''
    if ((pkg === 'net' && field === 'Listen') || (pkg === 'net/http' && /^(?:ListenAndServe|Serve)(?:TLS)?$/.test(field))) return 'listener'
    if (pkg === 'os/signal' && (field === 'Notify' || field === 'NotifyContext')) entry = 'signal'
  }
  return entry
}

/** Retain only strings and positions, never syntax nodes. */
export function extractImports(file: string, content: string, declarations = new Set<string>(), goMains?: Map<string, GoEntry>): ImportSite[] {
  const component = /\.(?:vue|svelte)$/i.test(file)
  const grammar = component ? 'typescript' : detectGrammarForPath(file)
  const lang = getLoadedGrammar(grammar)
  if (!lang) throw new Error('Missing grammar for ' + file)
  const jvm = grammar === 'java' || grammar === 'kotlin'
  if (!jvm && !(grammar === 'go' && content.includes('main')) && !/\b(?:import|require|export|mod|use)\b/.test(content)) return []
  const parser = new Parser()
  parser.setLanguage(lang)
  function parse(text: string, offset = 0): ImportSite[] {
    const tree = parser.parse(text)
    try {
      const root = tree.rootNode
      if (jvm) return jvmImports(root, declarations)
      if (grammar === 'python') return pythonImports(root, /(?:^|\/)__init__\.py$/.test(file))
      if (grammar === 'rust') return rustImports(root)
      if (grammar === 'go') {
        const imports = root.descendantsOfType('import_spec')
        const entry = goEntry(root, imports)
        if (entry) goMains?.set(file, entry)
        return imports.flatMap(node => {
          const source = node.childForFieldName('path')
          return source ? [{ spec: source.text.slice(1, -1), kind: 'import' as const, line: source.startPosition.row + 1 }] : []
        })
      }
      return scriptImports(root, offset)
    } finally { tree.delete() }
  }
  try {
    if (!component) return parse(content)
    const sites: ImportSite[] = []
    const blocks = /<!--[\s\S]*?-->|<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi
    for (const m of content.matchAll(blocks)) {
      if (!m[1]) continue
      const start = m.index + m[0].indexOf('>') + 1
      sites.push(...parse(m[1], content.slice(0, start).split('\n').length - 1))
    }
    return sites
  } finally { parser.delete() }
}
