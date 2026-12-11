import fs from 'node:fs'
import path from 'node:path'
import { builtinModules, createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// Reuse the frontend compiler's parser, not a regex: type imports, re-exports
// and literal dynamic imports must all follow the same boundary rules.
const requireWeb = createRequire(new URL('../web/package.json', import.meta.url))
const ts = requireWeb('typescript')
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]))
export const ALLOWED_DEPENDENCIES = {
  bin: ['bin', 'cli'],
  cli: ['cli', 'dev', 'http', 'shared'],
  dev: ['dev', 'cli', 'http', 'shared'],
  http: ['http', 'analysis', 'code', 'llm', 'storage', 'shared'],
  analysis: ['analysis', 'code', 'llm', 'storage', 'shared'],
  code: ['code', 'shared'],
  llm: ['llm', 'shared'],
  storage: ['storage', 'shared'],
  shared: ['shared'],
  web: ['web', 'shared'],
}
const SERVER_LAYERS = new Set(['http', 'analysis', 'code', 'llm', 'storage'])
const slash = value => value.split(path.sep).join('/')
function layerOf(relative) {
  if (relative.startsWith('server/')) return SERVER_LAYERS.has(relative.split('/')[1]) ? relative.split('/')[1] : null
  if (relative.startsWith('web/src/')) return 'web'
  return ['bin', 'cli', 'dev', 'shared'].find(layer => relative.startsWith(layer + '/')) || null
}
function sourceFiles(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.(?:ts|tsx|mjs|js)$/.test(entry.name) ? [full] : []
  })
}
function compilerOptions(root, file) {
  const config = path.join(root, file.startsWith('web/') ? 'web/tsconfig.json' : 'tsconfig.server.json')
  if (!fs.existsSync(config)) return { moduleResolution: ts.ModuleResolutionKind.NodeNext }
  const read = ts.readConfigFile(config, ts.sys.readFile)
  return ts.parseJsonConfigFileContent(read.config || {}, ts.sys, path.dirname(config)).options
}
export function checkArchitecture(rootDir) {
  const root = path.resolve(rootDir)
  const files = ['bin', 'cli', 'dev', 'server', 'shared', 'web/src'].flatMap(dir => sourceFiles(path.join(root, dir)))
  const diagnostics = [], graph = new Map()
  for (const file of files) {
    const relative = slash(path.relative(root, file)), layer = layerOf(relative)
    graph.set(file, new Set())
    if (!layer) { diagnostics.push(`${relative}: 未归类的源码目录`); continue }
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const options = compilerOptions(root, relative)
    const report = (node, message) => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      diagnostics.push(`${relative}:${line + 1}: ${message}`)
    }
    const dependency = (node, spec) => {
      if (layer === 'shared' && !spec.startsWith('.')) report(node, 'shared 契约只引用项目内类型')
      if (builtins.has(spec) && (layer === 'web' || layer === 'shared')) report(node, `${layer} 禁止依赖 Node 模块 ${spec}`)
      if (layer === 'web' && spec.startsWith('.') && spec.endsWith('.css') &&
        fs.existsSync(path.resolve(path.dirname(file), spec)) &&
        layerOf(slash(path.relative(root, path.resolve(path.dirname(file), spec)))) === 'web') return
      const resolved = ts.resolveModuleName(spec, file, options, ts.sys).resolvedModule
      if (!resolved) {
        if (spec.startsWith('.')) report(node, `无法解析项目内依赖 ${spec}`)
        return
      }
      const target = path.resolve(resolved.resolvedFileName)
      if (target.includes(path.sep + 'node_modules' + path.sep)) {
        if (layer === 'shared') report(node, 'shared 契约禁止依赖第三方包')
        return
      }
      const targetRelative = slash(path.relative(root, target)), targetLayer = layerOf(targetRelative)
      if (!targetLayer || !ALLOWED_DEPENDENCIES[layer].includes(targetLayer)) {
        report(node, `禁止依赖 ${relative} -> ${targetRelative}`)
      }
      graph.get(file).add(target)
    }
    if (layer === 'shared') {
      for (const statement of source.statements) {
        const typeOnlyExport = ts.isExportDeclaration(statement) && (statement.isTypeOnly ||
          (statement.exportClause && ts.isNamedExports(statement.exportClause) && statement.exportClause.elements.every(item => item.isTypeOnly)))
        if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement) &&
          !(ts.isImportDeclaration(statement) && (statement.importClause?.isTypeOnly ||
            (statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings) &&
              !statement.importClause.name && statement.importClause.namedBindings.elements.every(item => item.isTypeOnly)))) && !typeOnlyExport) {
          report(statement, 'shared 只允许类型声明与类型导入导出')
        }
      }
    }
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        dependency(node, node.moduleSpecifier.text)
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
        dependency(node, node.argument.literal.text)
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        const arg = node.arguments[0]
        if (arg && ts.isStringLiteralLike(arg)) dependency(node, arg.text)
        else if (relative !== 'bin/code-lens.mjs') report(node, '动态模块路径必须是可检查的字符串字面量')
        // The npm executable alone imports a checked dist URL at bootstrap.
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  // Check cycles including type-only dependencies; the rule applies to module
  // ownership, not just runtime execution order.
  const visited = new Set(), active = new Set(), stack = []
  const walk = file => {
    if (active.has(file)) {
      diagnostics.push('循环依赖: ' + [...stack.slice(stack.indexOf(file)), file].map(item => slash(path.relative(root, item))).join(' -> '))
      return
    }
    if (visited.has(file) || !graph.has(file)) return
    visited.add(file); active.add(file); stack.push(file)
    for (const target of graph.get(file)) walk(target)
    stack.pop(); active.delete(file)
  }
  for (const file of graph.keys()) walk(file)
  return { files: files.length, diagnostics }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkArchitecture(fileURLToPath(new URL('../', import.meta.url)))
  if (result.diagnostics.length) {
    console.error(result.diagnostics.join('\n'))
    process.exitCode = 1
  } else console.log(`架构检查通过：${result.files} 个源码文件，无越界依赖或循环依赖`)
}
