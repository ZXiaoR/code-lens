import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanRepoStatic } from '../server/code/repo-scan.ts'
import { moduleOwner, projectModuleReferences } from '../server/code/repo-modules.ts'
import { architectureOverview, buildModuleDiagram } from '../server/code/repo-diagram.ts'
import { computeArchitectureLayout } from '../web/src/lib/archLayout.ts'

function scan(t, sources) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-modules-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const [file, contents] of Object.entries(sources)) {
    const full = path.join(root, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, contents)
  }
  const info = scanRepoStatic(root)
  const owner = moduleOwner(info.coreModules)
  for (const mod of info.coreModules) {
    assert.ok(mod.keyFiles.length)
    for (const file of mod.keyFiles) assert.equal(owner(file), mod.path)
    assert.deepEqual(mod.deps, info.moduleEdges.filter(e => e.from === mod.path).map(e => e.to))
  }
  if (info.staticDiagram) {
    const nodes = info.staticDiagram.layers.flatMap(l => l.nodes)
    const ids = new Map(nodes.map(n => [n.id, n.moduleId]))
    assert.deepEqual([...ids.values()].sort(), info.coreModules.map(m => m.path).sort())
    assert.deepEqual(info.staticDiagram.edges.map(e => [ids.get(e.from), ids.get(e.to)]),
      info.moduleEdges.map(e => [e.from, e.to]))
    for (const edge of info.moduleEdges) {
      assert.ok(edge.examples.length)
      for (const ex of edge.examples) {
        assert.equal(owner(ex.from), edge.from)
        assert.equal(owner(ex.to, ex.target === 'package'), edge.to)
      }
    }
  }
  return info
}

test('unwraps deep source chains, drills into heavy branches and retains the root launcher', t => {
  const base = 'src/main/java/org/project'
  const sources = {
    'package.json': '{"bin":{"demo":"./start.js"}}',
    'start.ts': 'import "./' + base + '/engine/e0"',
    [base + '/adapter/a.ts']: 'import "../engine/e0"',
    [base + '/engine/e0.ts']: 'import "./storage/s0"',
  }
  for (let i = 0; i < 8; i++) {
    sources[base + '/engine/storage/s' + i + '.ts'] = ''
    sources[base + '/engine/parsing/p' + i + '.ts'] = ''
  }
  const info = scan(t, sources)
  assert.equal(info.entrypoints[0].path, 'start.ts')
  assert.deepEqual(info.coreModules.map(m => m.path).sort(),
    ['.', base + '/adapter', base + '/engine', base + '/engine/parsing', base + '/engine/storage'])
  assert.equal(info.coreModules.reduce((sum, m) => sum + m.codeCount, 0), 19)
  assert.equal(info.moduleEdges.length, 3)
})

test('each workspace package retains its own card and edge, including identical siblings', t => {
  const sources = {
    'sdk/public.ts': '',
    'plugins/service/package.json': '{"bin":{"demo":"./dist/bundle/cli.js"}}',
    'plugins/service/src/cli.ts': 'import "./main"',
    'plugins/service/src/main.ts': 'import "../../p0/src/index"',
    'plugins/service/examples/index.ts': 'import "../../../sdk/public"',
    'plugins/service/src/tools/run.ts': '',
  }
  for (let i = 0; i < 16; i++) {
    sources['plugins/p' + i + '/package.json'] = JSON.stringify({ name: 'p' + i })
    sources['plugins/p' + i + '/src/index.ts'] = 'import "../../../sdk/public"'
  }
  const info = scan(t, sources)
  assert.equal(info.coreModules.length, 18)
  for (let i = 0; i < 16; i++) {
    const dir = 'plugins/p' + i
    assert.deepEqual(info.coreModules.find(m => m.path === dir).paths, [dir])
    assert.equal(info.moduleEdges.find(e => e.from === dir && e.to === 'sdk').count, 1)
  }
  assert.ok(info.moduleEdges.some(e => e.from === 'plugins/service' && e.to === 'plugins/p0'))
  assert.equal(info.coreModules[0].codeCount, 3)
  assert.equal(info.entrypoints[0].path, 'plugins/service/src/cli.ts')
  assert.deepEqual(info.coreModules[0].keyFiles.slice(0, 2), ['plugins/service/src/cli.ts', 'plugins/service/src/main.ts'])
  assert.doesNotMatch(JSON.stringify(info.sourceContext), /examples\//)
})

test('wide sibling trees collapse only in the explorer and each module stays addressable', t => {
  const files = { 'api/run.ts': '' }
  for (let i = 0; i < 30; i++) files['plugins/ext' + i + '/index.ts'] = ''
  const info = scan(t, files)
  assert.equal(info.coreModules.length, 31)
  const group = info.architectureOverview.groups.find(g => g.path === 'plugins')
  assert.equal(group.members.length, 30)
  assert.deepEqual(group.children.groups.map(g => g.path).sort(), group.members.slice().sort())
  for (const member of group.members) {
    const mod = info.coreModules.find(m => m.path === member)
    assert.deepEqual(info.moduleContext(mod).files, [member + '/index.ts'])
  }
  assert.equal(info.staticDiagram.layers.length, 1)
  assert.deepEqual(info.staticDiagram.edges, [])
})

test('a launcher and coordinator precede a popular leaf without making any module the focal point', t => {
  const info = scan(t, {
    'app/main.ts': 'import "../flow/plan"',
    'flow/plan.ts': 'import "../lib/value"',
    'data/source.ts': 'import "../lib/value"',
    'ui/page.ts': 'import "../lib/value"',
    'lib/value.ts': 'export const value = 1',
  })
  const order = info.coreModules.map(m => m.path)
  assert.equal(order[0], 'app')
  assert.ok(order.indexOf('flow') < order.indexOf('lib'))
  assert.ok(info.staticDiagram.layers.every(row => row.nodes.every(n => !n.focal)))
})

test('self-named peers keep separate edges even with identical external neighbours', t => {
  const files = { 'platform/base.ts': '' }
  for (let i = 0; i < 8; i++) files[`adapters/a${i}/a${i}.ts`] = 'import "../../platform/base"'
  const grouped = scan(t, files)
  assert.equal(grouped.coreModules.length, 9)
  assert.equal(grouped.moduleEdges.length, 8)
  assert.ok(grouped.moduleEdges.every(e => e.count === 1 && e.to === 'platform'))
  const independent = scan(t, Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`part${i}/part${i}.ts`, ''])))
  assert.equal(independent.coreModules.length, 8)
})

test('self-named peers respect entry points, inbound and outbound dependencies and other responsibilities', t => {
  const files = { 'base/expose.ts': '', 'extra/main.ts': 'import "../plugins/a1/a1"' }
  for (let i = 0; i < 12; i++) files[`plugins/a${i}/a${i}.ts`] = 'import "../../base/expose"'
  files['plugins/a0/a0.ts'] += '; import "../a2/a2"'
  files['plugins/a3/a3.ts'] = 'import "../../extra/main"'
  files['plugins/a4/config.ts'] = ''
  files['plugins/a5/main.ts'] = 'import "./a5"'
  const info = scan(t, files)
  assert.equal(info.coreModules.length, 14)
  assert.equal(info.coreModules.find(m => m.path === 'plugins/a4').codeCount, 2)
  assert.ok(info.moduleEdges.some(e => e.from === 'extra' && e.to === 'plugins/a1'))
  assert.ok(info.moduleEdges.some(e => e.from === 'plugins/a0' && e.to === 'plugins/a2'))
})

test('projection respects segment boundaries, merged paths, package targets and unrelated files', () => {
  const modules = [{ path: 'one', paths: ['app', 'extra'] }, { path: 'two', paths: ['apple'] }]
  const evidence = [{ line: 1, kind: 'import', spec: 'apple' }]
  const edges = ['app/x.go', 'extra/y.go', 'apple/z.go', 'elsewhere/x.go'].map(from =>
    ({ from, to: 'apple', target: 'package', evidence }))
  const result = projectModuleReferences(modules, edges)
  assert.deepEqual(result.moduleEdges.map(e => [e.from, e.to, e.count]), [['one', 'two', 2]])
  assert.ok(result.moduleEdges[0].examples.every(e => e.target === 'package'))
  assert.equal(result.inbound.size, 0)
})

test('cycles share depth, longest dependency paths win and isolated modules stay separate', t => {
  const info = scan(t, {
    'shared/go.ts': 'import "../x/run"; import "../cli/main"',
    'x/run.ts': 'import "../y/types"',
    'y/types.ts': 'import type { X } from "../x/run"; import "../cli/main"',
    'cli/main.ts': '',
    'lone/index.ts': '',
  })
  const diagram = info.staticDiagram
  assert.deepEqual(diagram.layers.map(l => l.nodes.map(n => n.moduleId).sort()),
    [['shared'], ['x', 'y'], ['cli'], ['lone']])
  assert.equal(diagram.edges.length, 5)
  assert.equal(diagram.edges.filter(e => e.dashed).length, 1)
  const layout = computeArchitectureLayout(diagram)
  assert.equal(layout.edges.filter(e => e.isLine && e.y1 === e.y2 && e.label).length, 2)
  for (const edge of layout.edges.filter(e => e.label)) {
    assert.ok(edge.label.maskX >= 0 && edge.label.maskX + edge.label.maskW <= layout.width)
  }
})

test('diagram retains more than eight distinct nodes and more than sixteen supported pairs', () => {
  const modules = Array.from({ length: 10 }, (_, i) => ({ name: String(i), path: String(i), codeCount: 1, deps: [] }))
  const edges = modules.slice(0, 5).flatMap(a => modules.slice(5).map(b =>
    ({ from: a.path, to: b.path, count: 1, kinds: ['import'] })))
  const diagram = buildModuleDiagram(modules, edges)
  assert.equal(diagram.layers.length, 2)
  assert.equal(diagram.edges.length, 25)
  const layout = computeArchitectureLayout(diagram)
  assert.equal(layout.edges.length, 25)
  assert.equal(new Set(layout.nodes.map(n => n.y)).size, 2)
})

test('wide cycles wrap inside one depth with reverse bypasses, and disconnected nodes share a separate zone', () => {
  const nodes = Array.from({ length: 13 }, (_, i) => ({ id: 'k' + i, label: 'part-' + i }))
  const edges = nodes.map((n, i) => ({ from: n.id, to: nodes[(i + 1) % nodes.length].id, label: '引用 × 3' }))
  const isolated = nodes.map(n => ({ ...n, id: 'solo-' + n.id }))
  const diagram = { layers: [{ name: 'depth', nodes }, { name: 'isolated', nodes: isolated }], edges }
  const original = structuredClone(diagram)
  const layout = computeArchitectureLayout(diagram)
  assert.deepEqual(diagram, original)
  assert.deepEqual(layout.zones.map(z => z.name), ['depth', 'isolated'])
  assert.ok(layout.width < 1500)
  assert.equal(layout.nodes.length, nodes.length * 2)
  for (const [i, zone] of layout.zones.entries()) {
    const subset = layout.nodes.filter(n => n.y >= zone.y && n.y + n.h <= zone.y + zone.h)
    assert.deepEqual(subset.map(n => n.id), diagram.layers[i].nodes.map(n => n.id))
    const rows = new Set(subset.map(n => n.y))
    assert.equal(rows.size, 3)
    for (const y of rows) assert.ok(subset.filter(n => n.y === y).length <= 5)
  }
  assert.deepEqual(layout.edges.map(e => [e.from, e.to]), edges.map(e => [e.from, e.to]))
  assert.ok(layout.edges.every(e => e.label))
  const reverse = layout.edges.at(-1)
  const last = layout.nodes.find(n => n.id === reverse.from)
  const first = layout.nodes.find(n => n.id === reverse.to)
  assert.ok(reverse.d.startsWith('M ') && reverse.d.split(' ')[1].endsWith(',' + last.y))
  assert.ok(reverse.d.endsWith(',' + (first.y + first.h)))
})

test('production imports keep reachable tools without promoting unrelated build scripts', t => {
  const info = scan(t, {
    'app/start.ts': 'import "../tools/run"',
    'tools/run.ts': 'import "./task"',
    'tools/task.ts': 'import "./run"',
    'scripts/release.ts': 'import "./build"',
    'scripts/build.ts': 'import "../app/start"',
    'examples/main.ts': 'import "../scripts/release"',
  })
  assert.deepEqual(info.coreModules.map(m => m.path).sort(), ['app', 'tools'])
  assert.equal(info.coreModules.find(m => m.path === 'tools').codeCount, 2)
  assert.deepEqual(info.moduleEdges.map(e => [e.from, e.to]), [['app', 'tools']])
})

function wideSources() {
  const files = {}
  for (const name of ['road', 'bridge', 'other', 'shared', 'events']) files[name + '/' + name + '.ts'] = ''
  for (const name of ['first', 'second', 'third']) {
    for (let i = 0; i < 5; i++) files['lib/' + name + '/' + name + i + '.ts'] = ''
  }
  return files
}

test('a soft budget keeps ten real directories and the direction of a three-stage chain', t => {
  const info = scan(t, {
    ...wideSources(),
    'lib/input/read.ts': 'import "../first/first0"',
    'lib/first/first0.ts': 'import "../output/write"',
    'lib/output/write.ts': '',
  })
  assert.equal(info.coreModules.length, 10)
  assert.ok(info.coreModules.every(m => m.paths.length === 1))
  const depth = name => info.staticDiagram.layers.findIndex(l => l.nodes.some(n => n.moduleId === name))
  assert.deepEqual(['lib/input', 'lib/first', 'lib/output'].map(depth), [0, 1, 2])
})

test('a single sibling left beside launchers retains its own name', t => {
  const info = scan(t, { 'toolshed/send/main.ts': '', 'toolshed/import/main.ts': '', 'toolshed/codec/io.ts': '' })
  assert.deepEqual(info.coreModules.map(m => m.name).sort(), ['codec', 'import', 'send'])
})

test('wide directories respect indirect paths outside the parent and keep genuine cycles visible', t => {
  const info = scan(t, {
    ...wideSources(),
    'lib/from/read.ts': 'import "../../road/road"',
    'road/road.ts': 'import "../bridge/bridge"',
    'bridge/bridge.ts': 'import "../lib/to/write"',
    'lib/to/write.ts': '',
    'lib/red/up.ts': 'import "../blue/down"',
    'lib/blue/down.ts': 'import "../red/up"',
    'lib/one/a.ts': '', 'lib/two/b.ts': '', 'lib/three/c.ts': '',
    'lib/root.ts': 'import "./first/first0"',
  })
  const owner = moduleOwner(info.coreModules)
  const src = owner('lib/from/read.ts'), dst = owner('lib/to/write.ts')
  assert.notEqual(src, dst)
  assert.notEqual(src, owner('lib/one/a.ts'))
  const edges = new Set(info.moduleEdges.map(e => e.from + '→' + e.to))
  for (const edge of [src + '→road', 'road→bridge', 'bridge→' + dst, 'lib/red→lib/blue', 'lib/blue→lib/red', 'lib→lib/first']) {
    assert.ok(edges.has(edge), edge)
  }
  assert.notEqual(owner('lib/one/a.ts'), owner('lib/three/c.ts'))
  assert.equal(info.coreModules.reduce((sum, m) => sum + m.codeCount, 0), info.totalCodeFiles)
})

test('wide trees expose connected implementations and independent launches without losing residual files', t => {
  const command = deps => 'package main\nimport (\n' + deps.map(d => '"example.org/app/internal/' + d + '"').join('\n') + '\n)\nfunc main() {}'
  const files = {
    'go.mod': 'module example.org/app',
    'cmd/api/main.go': command(['ingress']),
    'cmd/worker/main.go': command(['engine']),
    'cmd/verify-data/main.go': command(['engine', 'ingress', 'records']),
    'cmd/migrate/main.go': command(['records']),
    'internal/ingress/http.go': 'package ingress\nimport "example.org/app/internal/engine"',
    'internal/engine/exec.go': 'package engine\nimport "example.org/app/internal/records"',
    'internal/records/find.go': 'package records',
  }
  for (let i = 0; i < 12; i++) files['internal/feature' + i + '/x.go'] = 'package x'
  const info = scan(t, files)
  assert.deepEqual(info.entrypoints.map(e => e.path).sort(), Object.keys(files).filter(f => f.startsWith('cmd/')).sort())
  assert.ok(info.entrypoints.every(e => e.hint === 'Go 入口'))
  const owner = moduleOwner(info.coreModules)
  for (const file of ['cmd/api/main.go', 'cmd/worker/main.go']) assert.equal(owner(file), path.dirname(file))
  assert.equal(info.coreModules.reduce((n, m) => n + m.codeCount, 0), Object.keys(files).length - 1)
  for (const file of Object.keys(files).filter(f => f.endsWith('.go'))) {
    assert.equal(info.coreModules.filter(m => m.paths.some(p => file === p || file.startsWith(p + '/'))).length, 1)
  }
  assert.ok(info.moduleEdges.some(e => e.from === 'internal/ingress' && e.to === 'internal/engine'))
  assert.ok(info.moduleEdges.some(e => e.from === 'internal/engine' && e.to === 'internal/records'))
})

test('disconnected applications expose their own modules without a fictional cross-end import', t => {
  const files = {
    'backend/go.mod': 'module example.org/backend',
    'backend/cmd/api/main.go': 'package main\nimport "example.org/backend/data"\nfunc main() {}',
    'frontend/package.json': '{}',
    'frontend/src/main.ts': 'import "./views/a0"',
    'frontend/src/styles/theme.ts': '',
    'frontend/components.d.ts': '// Generated by a component plugin',
  }
  for (let i = 0; i < 12; i++) {
    files['backend/data/a' + i + '.go'] = 'package data'
    files['frontend/src/views/a' + i + '.ts'] = ''
  }
  const info = scan(t, files)
  assert.equal(info.coreModules.reduce((n, m) => n + m.codeCount, 0), 27)
  assert.equal(info.moduleEdges.length, 2)
  for (const { from, to } of info.moduleEdges) assert.equal(from.split('/')[0], to.split('/')[0])
})

test('Python distribution scripts survive a packaging manifest and select existing local modules only', t => {
  const info = scan(t, {
    'runtime/package.json': '{"name":"build-only"}',
    'runtime/pyproject.toml': '[project]\nname = "runtime-sdk"\ndescription = "Runtime distribution"\n[project.scripts]\ntool = "pkg:main"\nmissing = "ghost:main"\n[next]\nskip = "extra:main"',
    'runtime/src/pkg/__init__.py': 'def main(): pass',
    'runtime/src/extra.py': '',
    'library/pyproject.toml': '[project]\nname = "library"',
    'library/src/lib.py': '',
  })
  assert.equal(info.entrypoints[0].path, 'runtime/src/pkg/__init__.py')
  assert.equal(info.entrypoints[0].hint, '命令 tool')
  assert.equal(info.coreModules[0].name, 'runtime-sdk')
  assert.deepEqual(info.entrypoints.map(e => e.path), ['runtime/src/pkg/__init__.py', 'library/src/lib.py'])
})

test('package introductions take precedence over arbitrary subsections and scoped README filenames', t => {
  const info = scan(t, {
    'README.md': '# SDK\n\n## Detect non-released changes\nTo check if there are new changes after last release, run this command.',
    'sdk/pyproject.toml': '[project]\nname = "docs-sdk"\ndescription = "Transforms user documents into structured output"',
    'sdk/README.md': '### Public API (`src/api`)\n- **`generate.py`**: main entry point for requests.',
    'sdk/src/api/generate.py': 'class Public: pass',
    'sdk/src/other/generate.py': 'class Private: pass',
    'models/pyproject.toml': '[project]\nname = "models"',
    'models/src/data.py': '',
  })
  assert.doesNotMatch(info.summary, /release/)
  assert.match(info.summary, /Transforms user documents/)
  assert.deepEqual(info.entrypoints, [])
  const sdk = info.coreModules.find(m => m.path === 'sdk')
  assert.deepEqual(info.moduleContext(sdk).files.sort(), ['sdk/src/api/generate.py', 'sdk/src/other/generate.py'])
})

test('labels can move along a crowded bypass without covering another count or node', () => {
  const nodes = Array.from({ length: 5 }, (_, i) => ({ id: 'n' + i, label: '模块' + i }))
  const layout = computeArchitectureLayout({
    layers: nodes.map(node => ({ name: '分组', nodes: [node] })),
    edges: nodes.flatMap((a, i) => nodes.slice(i + 1).map(b => ({ from: a.id, to: b.id, label: '类型引用 × 211' }))),
  })
  const placed = [...layout.nodes]
  for (const { label } of layout.edges) {
    assert.ok(label)
    const { maskX: x, maskY: y, maskW: w, maskH: h } = label
    assert.ok(x >= 0 && y >= 0 && x + w <= layout.width && y + h <= layout.height)
    assert.ok(placed.every(r => x + w <= r.x || y + h <= r.y || r.x + r.w <= x || r.y + r.h <= y))
    placed.push({ x, y, w, h })
  }
})

test('large workspace projects real edges by directory and keeps a widely shared package CLI secondary', t => {
  const files = {
    'tree/launch/tool/package.json': '{"name":"tool","bin":"run.js"}',
    'tree/launch/tool/run.ts': 'import "../../engine/base/lib"',
    'tree/engine/base/package.json': '{"name":"base","bin":"cmd.js"}',
    'tree/engine/base/cmd.ts': 'import "./lib"',
    'tree/engine/base/lib.ts': 'export const value = 1',
  }
  for (let i = 0; i < 24; i++) {
    files['tree/plugins/p' + i + '/package.json'] = JSON.stringify({ name: 'p' + i })
    files['tree/plugins/p' + i + '/part' + i + '.ts'] = (i ? 'import type { T } from ' : 'import ') + '"../../engine/base/lib"'
  }
  const info = scan(t, files)
  assert.equal(info.entrypoints[0].path, 'tree/launch/tool/run.ts')
  assert.ok(info.entrypoints.some(e => e.path === 'tree/engine/base/cmd.ts'))
  assert.equal(info.coreModules[0].path, 'tree/launch/tool')
  assert.equal(info.moduleEdges.length, 25)
  const { groups, directories } = info.architectureOverview
  assert.deepEqual(groups.flatMap(g => g.members).sort(), info.coreModules.map(m => m.path).sort())
  assert.equal(groups.length, 3)
  assert.equal(groups.find(g => g.path === 'tree/plugins').members.length, 24)
  const ids = new Map(directories.layers.flatMap(l => l.nodes.map(n => [n.id, n.moduleId])))
  assert.equal(directories.edges.length, 2)
  const edge = directories.edges.find(e => ids.get(e.from) === 'tree/plugins')
  assert.equal(ids.get(edge.to), 'tree/engine')
  assert.equal(edge.label, '引用 × 24')
  assert.equal(edge.dashed, false)
  const layout = computeArchitectureLayout(directories)
  assert.ok(layout.width < 1200 && layout.height < 1000)
})

test('small diagrams stay intact, flat and dense workspaces use bounded direct views', () => {
  const modules = Array.from({ length: 25 }, (_, i) => ({ path: 'workspace/package' + i }))
  assert.equal(architectureOverview(modules.slice(0, 24), []), undefined)
  assert.equal(architectureOverview(modules, []).directories, null)
  const slice = modules.slice(0, 10)
  const edges = slice.flatMap(a => slice.filter(b => a !== b)
    .map(b => ({ from: a.path, to: b.path, count: 1, kinds: ['import'] })))
  assert.equal(architectureOverview(slice, edges).directories, null)
})

test('recursive projections account for each reference at its first split, including a parent module', () => {
  const paths = ['entry', 'tree', 'tree/parts', 'tree/parts/a', 'tree/parts/b', 'tree/other',
    ...Array.from({ length: 20 }, (_, i) => 'flat/unit' + i)]
  const ref = (from, to, count, kind = 'import') => ({ from, to, count, kinds: [kind], examples: [] })
  const edges = [
    ref('entry', 'tree/parts/a', 7), ref('tree', 'tree/parts', 3),
    ref('tree/parts/a', 'tree/other', 2, 'type_import'), ref('tree/parts/b', 'tree/other', 8),
    ref('tree/other', 'tree/parts/b', 1, 'type_import'),
    ref('tree/parts', 'tree/parts/a', 4), ref('tree/parts/b', 'tree/parts', 5, 'dynamic_import'),
  ]
  const original = structuredClone(edges)
  const root = architectureOverview(paths.map(path => ({ path })), edges)
  const tree = root.groups.find(g => g.path === 'tree').children
  const parts = tree.groups.find(g => g.path === 'tree/parts').children
  const flat = root.groups.find(g => g.path === 'flat').children
  const project = level => {
    const { layers, edges } = level.directories
    const ids = new Map(layers.flatMap(l => l.nodes.map(n => [n.id, n.moduleId])))
    return edges.map(e => [ids.get(e.from), ids.get(e.to), e.label, e.dashed])
  }
  assert.deepEqual(project(root), [['entry', 'tree', '引用 × 7', false]])
  assert.deepEqual(project(tree), [
    ['tree', 'tree/parts', '引用 × 3', false],
    ['tree/parts', 'tree/other', '引用 × 10', false],
    ['tree/other', 'tree/parts', '类型引用 × 1', true],
  ])
  assert.deepEqual(project(parts), [
    ['tree/parts', 'tree/parts/a', '引用 × 4', false],
    ['tree/parts/b', 'tree/parts', '动态导入 × 5', false],
  ])
  assert.equal(parts.groups.find(g => g.path === 'tree/parts').children, undefined)
  assert.equal(flat.directories, null)
  assert.equal(flat.neighborhood.edges.length, 0)
  assert.equal(flat.neighborhood.layers[0].nodes.length, 20)
  assert.deepEqual(edges, original)
})

test('a shared prefix with its own module still exposes the first real branching level', () => {
  const paths = ['outer/inner', ...Array.from({ length: 25 }, (_, i) => 'outer/inner/u' + i)]
  const level = architectureOverview(paths.map(path => ({ path })), [])
  assert.deepEqual(level.groups.map(g => g.path), paths)
  assert.equal(level.neighborhood.layers[0].nodes.length, paths.length)
})

test('adding an eighth independent package cannot erase its siblings or their descriptions', t => {
  const files = { 'package.json': '{"workspaces":["units/*"]}' }
  for (let n = 1; n <= 9; n++) {
    const dir = 'units/part' + n
    files[dir + '/package.json'] = JSON.stringify({ name: 'item' + n, description: 'Role ' + n, main: 'index.ts' })
    files[dir + '/index.ts'] = 'export const value = ' + n
    if (n < 7) continue
    const info = scan(t, files)
    assert.equal(info.coreModules.length, n)
    for (let i = 1; i <= n; i++) {
      const mod = info.coreModules.find(m => m.path === 'units/part' + i)
      assert.equal(mod.role, 'Role ' + i)
      assert.deepEqual(info.moduleContext(mod).files, [mod.path + '/index.ts'])
    }
  }
})

test('declared commands and reachable dependencies override directory hints without importing unrelated tests', t => {
  for (const dir of ['docs', 'examples', 'fixtures', 'integration-tests', 'local-tests', 'library']) {
    const info = scan(t, {
      'package.json': JSON.stringify({ bin: { open: './' + dir + '/run.js' }, exports: './bench/public.ts' }),
      [dir + '/run.js']: 'import "../src/docs/format"',
      'src/docs/format.ts': 'import "../../fixtures/data"',
      'fixtures/data.ts': 'import "../evals/calc"',
      'evals/calc.ts': 'import "../fixtures/data"',
      'fixtures/unrelated.ts': 'import "../scripts/test"',
      'scripts/test.ts': '',
      'bench/public.ts': 'export const x = 1',
    })
    assert.deepEqual(info.entrypoints[0], { path: dir + '/run.js', hint: '命令 open', outboundCount: 1 })
    const files = info.coreModules.flatMap(m => info.moduleContext(m).files)
    assert.deepEqual(files.sort(), [dir + '/run.js', 'src/docs/format.ts', 'fixtures/data.ts', 'evals/calc.ts', 'bench/public.ts'].sort())
    assert.equal(info.moduleEdges.length, 4)
    assert.equal(Object.values(info.importScan).reduce((a, b) => a + b), info.totalCodeFiles)
    assert.equal(info.importScan.tests, 1)
  }
})

test('Go launchers use top-level signatures and actual calls, independent of directory or file names', t => {
  const info = scan(t, {
    'go.mod': 'module example.org/acme',
    'cmd/api/main.go': 'package main\nfunc main() { /* http.ListenAndServe() */ }',
    'cmd/worker/start.go': 'package main\nfunc main() {}',
    'cmd/orchid/launch.go': 'package main\nimport h "net/http"\nfunc main(){h.ListenAndServe(":8080", nil)}',
    'cmd/pine/boot.go': 'package main\nimport s "os/signal"\nimport "os"\nfunc main(){s.Notify(make(chan os.Signal))}',
    'cmd/unused/main.go': 'package library\nfunc main() {}',
    'cmd/invalid/main.go': 'package main\nfunc main(x int) {}',
    'cmd/method/main.go': 'package main\nfunc (s S) main() {}',
    'cmd/empty/main.go': 'package main\n// func main() {}',
    'cmd/mock/main_test.go': 'package main\nfunc main() {}',
  })
  assert.deepEqual(info.entrypoints.map(e => e.path), ['cmd/orchid/launch.go', 'cmd/pine/boot.go', 'cmd/api/main.go', 'cmd/worker/start.go'])
  assert.ok(info.entrypoints.every(e => e.hint === 'Go 入口'))
})

test('imported Go directories preserve package evidence and follow imports without running test files', t => {
  const info = scan(t, {
    'go.mod': 'module example.org/acme',
    'boot/run.go': 'package main\nimport _ "example.org/acme/fixtures"\nfunc main() {}',
    'fixtures/load.go': 'package fixtures\nimport _ "example.org/acme/docs"',
    'fixtures/other.go': 'package fixtures',
    'fixtures/load_test.go': 'package fixtures\nimport _ "example.org/acme/bench"',
    'docs/doc.go': 'package docs', 'bench/demo.go': 'package bench',
  })
  assert.deepEqual(info.moduleEdges.map(e => e.from + "/" + e.to).sort(), ['boot/fixtures', 'fixtures/docs'])
  assert.equal(info.coreModules.find(m => m.path === 'fixtures').codeCount, 2)
  assert.equal(info.importScan.tests, 1)
  assert.equal(info.referenceStats.packageEdges, 2)
})

test('renaming the repository alone keeps the static graph, entry ranking and module identities intact', t => {
  const sources = {
    'runtime/start.ts': 'import "../docs/render"',
    'docs/render.ts': 'import "../core/index"',
    'core/index.ts': 'export const enabled = true',
    'system-tests/unrelated.ts': 'import "../runtime/start"',
  }
  const first = scan(t, sources)
  const second = scan(t, sources)
  assert.notEqual(first.repoName, second.repoName)
  for (const field of ['entrypoints', 'coreModules', 'moduleEdges', 'staticDiagram', 'referenceStats']) {
    assert.deepEqual(first[field], second[field])
  }
  assert.equal(first.coreModules.length, 3)
  assert.equal(first.moduleEdges.length, 2)
  assert.equal(first.importScan.tests, 1)
})

test('Python entry evidence comes from scripts and package sources even when documentation disagrees', t => {
  const files = {
    'pyproject.toml': '[project]\nname="charts"\n[project.gui-scripts]\nplot="charts.display:show"\n[tool.other]\nignored="charts.old:run"',
    'src/charts/display.py': 'def show(): pass',
    'src/charts/__main__.py': 'print(1)',
    'src/charts/old.py': '', 'src/charts/sandbox.py': '',
    'src/charts/__init__.py': 'from .render import draw as draw',
    'src/charts/render.py': 'def draw(): pass',
  }
  const before = scan(t, files)
  const info = scan(t, { ...files, 'README.md': 'Note: `old.py` is no longer the main entry point.\nUse `sandbox.py` as an entry point in dev.' })
  assert.deepEqual(info.entrypoints, before.entrypoints)
  assert.deepEqual(info.entrypoints.map(e => e.path), ['src/charts/display.py', 'src/charts/__main__.py', 'src/charts/__init__.py'])
  assert.equal(info.entrypoints[0].hint, '命令 plot')
  const library = scan(t, { 'draw/__init__.py': files['src/charts/__init__.py'], 'draw/render.py': files['src/charts/render.py'],
    'draw/mainframe.py': 'def unrelated(): pass', 'draw/app.py': '' })
  assert.deepEqual(library.coreModules[0].keyFiles.slice(0, 2), ['draw/__init__.py', 'draw/render.py'])
})

test('product introductions survive release-related wording and manifest prose bypasses README cleanup', t => {
  const description = 'To detect unreleased changes since the last release, this tool compares signed tags.'
  for (const text of ['# Tag monitor\n\n' + description, '# Check your releases\n\n' + description]) {
    assert.equal(scan(t, { 'README.md': text, 'src/run.ts': '' }).summary, description)
  }
  const tagline = 'Changelog generator for release teams'
  assert.equal(scan(t, { 'README.md': '# Changelog Manager\n\n' + tagline, 'go.ts': '' }).summary, tagline)
  for (const text of [description, '开发工具', tagline]) {
    assert.equal(scan(t, { 'package.json': JSON.stringify({ description: text }), 'launch.ts': '' }).summary, text)
  }
  const info = scan(t, { 'README.md': '# Viewer\n\n## Rotate keys\nRun the maintenance job below.\n\n```sh\nrotate\n```',
    'package.json': '{"description":"An image viewer"}', 'launch.ts': '' })
  assert.equal(info.summary, 'An image viewer')
})

test('manifest lookup cannot rewrite a package prefix or guess between source candidates', t => {
  const info = scan(t, {
    'lib/alpha/package.json': '{"bin":{"render":"./go.js","skip":"./dist/tool.js","escape":"../outside.js"}}',
    'lib/alpha/go.ts': '', 'lib/alpha/src/tool.ts': '', 'lib/alpha/src/tool.tsx': '',
    'src/alpha/package.json': '{}', 'src/alpha/go.ts': '', 'lib/outside.ts': '',
  })
  assert.deepEqual(info.entrypoints.map(e => e.path), ['lib/alpha/go.ts'])
  const nested = scan(t, { 'package.json': '{"bin":{"other":"dist/child/run.js"}}',
    'src/child/package.json': '{}', 'src/child/run.ts': '' })
  assert.deepEqual(nested.entrypoints, [])
})

test('output mapping keeps source directories before considering an extra output layer', t => {
  for (const dir of ['bundle', 'esm', 'cjs', 'bin', 'cli']) {
    const files = { 'package.json': JSON.stringify({ bin: { sync: './dist/' + dir + '/sync.js' } }), 'src/sync.ts': '' }
    assert.equal(scan(t, files).entrypoints[0]?.path, 'src/sync.ts')
    const nested = 'src/' + dir + '/sync.ts'
    assert.equal(scan(t, { ...files, [nested]: '' }).entrypoints[0]?.path, nested)
  }
})

test('key files keep a launcher’s own runtime target before unrelated names and type-only links', t => {
  for (const name of ['dispatch', 'schedule']) {
    const info = scan(t, {
      'package.json': '{"bin":"./src/boot.js","name":"runner"}',
      'src/boot.ts': 'import type { T } from "./main"; import "../peer/list"; import { invoke } from "./' + name + '"; invoke()',
      'src/main.ts': 'export function main() { return 1 }',
      ['src/' + name + '.ts']: 'export function invoke(){ return 2 }',
      'src/app.ts': 'export function runApp() { return 3 }',
      'peer/list.ts': '',
    })
    const mod = info.coreModules.find(m => m.path === 'src')
    assert.deepEqual(mod.keyFiles.slice(0, 2), ['src/boot.ts', 'src/' + name + '.ts'])
    assert.ok(info.sourceContext.some(s => s.file === 'src/' + name + '.ts'))
  }
})

test('additional consumers do not promote a library command over the application or its card', t => {
  const files = {
    'alpha/package.json': '{"name":"base","bin":"util.js"}', 'alpha/util.ts': 'import "./kit"', 'alpha/kit.ts': '',
    'zeta/package.json': '{"name":"app","bin":"boot.js"}', 'zeta/boot.ts': 'import "./work"', 'zeta/work.ts': 'import "../alpha/kit"',
  }
  for (let i = 0; i < 6; i++) {
    const info = scan(t, files)
    assert.equal(info.entrypoints[0].path, 'zeta/boot.ts')
    assert.equal(info.coreModules[0].path, 'zeta')
    assert.equal(info.entrypoints[1].hint, '命令 base')
    files['p' + i + '/client.ts'] = 'import "../alpha/kit"'
  }
})
