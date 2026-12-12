import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanRepoStatic } from '../server/code/repo-scan.ts'
import { collectRepoContext, selectReadmeContext } from '../server/code/repo-context.ts'
import { generateRepoAtlas, restoreRepoAtlas } from '../server/analysis/repo-guide.ts'
import { atlasPrompt, directoryPrompt, moduleBatches } from '../server/analysis/atlas-prompt.ts'
import { estimateTokens } from '../server/llm/budget.ts'

test('a cached guide keeps all static modules and cannot add missing relationships', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-overview-'))
  try {
    for (const name of ['cli', 'storage']) {
      fs.mkdirSync(path.join(dir, name))
      fs.writeFileSync(path.join(dir, name, 'main.ts'), 'export function run() { return 1 }')
    }
    const info = scanRepoStatic(dir)
    assert.deepEqual(info.staticDiagram.edges, [])
    assert.equal(info.architectureFlow, '')
    const modules = info.coreModules.map(m => ({ path: m.path, name: '中文职责', role: '处理请求' }))
    const cached = { tagline: '示例项目', modules, diagram: {
      layers: [{ name: '旧图', nodes: [{ id: 'a', label: '旧名称' }] }],
      edges: [{ from: 'a', to: 'unknown' }],
    } }
    const restored = restoreRepoAtlas(info, cached)
    assert.deepEqual(restored.diagram, info.staticDiagram)
    const nodes = restored.diagram.layers.flatMap(layer => layer.nodes)
    assert.deepEqual(nodes.map(n => n.label).sort(), ['cli', 'storage'])
    assert.deepEqual(nodes.map(n => n.moduleId).sort(), restored.modules.map(m => m.id).sort())
    assert.ok(restored.modules.every(m => m.name === '中文职责'))
    assert.equal(restoreRepoAtlas({ ...info, staticDiagram: null }, cached).diagram, null)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('README selection retains purpose and usage beyond a long installation section', () => {
  const text = '# Demo\n\n简介\n\n## Installation\n' + 'install command\n'.repeat(800)
    + '\n## Features\nProcesses local documents\n## Usage\nSubmit a document and receive a report'
  const excerpt = selectReadmeContext(text)
  assert.ok(excerpt.length <= 6000)
  assert.match(excerpt, /Processes local documents/)
  assert.match(excerpt, /receive a report/)
})

test('source evidence covers every module, stays bounded and rejects external symlinks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-overview-source-'))
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-overview-outside-'))
  try {
    const modules = Array.from({ length: 8 }, (_, i) => ({ name: 'm' + i, path: 'm' + i, role: '', deps: [], codeCount: 2,
      keyFiles: [`m${i}/main.ts`, `m${i}/service.ts`] }))
    const files = new Set()
    for (const mod of modules) {
      fs.mkdirSync(path.join(dir, mod.path))
      for (const file of mod.keyFiles) {
        files.add(file)
        fs.writeFileSync(path.join(dir, file), 'export function start() {\n' + '  const setup = 1\n'.repeat(80) + '\n  return finalResult()\n}')
      }
    }
    fs.writeFileSync(path.join(external, 'outside.ts'), 'DO_NOT_READ_EXTERNAL')
    fs.symlinkSync(path.join(external, 'outside.ts'), path.join(dir, 'external.ts'))
    fs.symlinkSync(path.join(external, 'outside.ts'), path.join(dir, 'README.md'))
    fs.writeFileSync(path.join(external, 'package.json'), JSON.stringify({ description: 'DO_NOT_READ_EXTERNAL' }))
    fs.symlinkSync(path.join(external, 'package.json'), path.join(dir, 'package.json'))
    files.add('external.ts')
    const context = collectRepoContext(dir, [...modules, { ...modules[0], keyFiles: ['external.ts'] }], files)
    assert.equal(context.length, 2 * modules.length)
    for (const excerpt of context) {
      assert.ok(excerpt.lines.reduce((n, l) => n + l.text.length, 0) <= 1500)
      assert.match(JSON.stringify(excerpt.lines), /finalResult/)
    }
    assert.doesNotMatch(JSON.stringify(context), /DO_NOT_READ_EXTERNAL/)
    const info = scanRepoStatic(dir)
    assert.doesNotMatch(info.summary + info.readmeExcerpt, /DO_NOT_READ_EXTERNAL/)
    const { userContent } = atlasPrompt(info, moduleBatches(info)[0], false)
    assert.match(userContent, /finalResult/)
    assert.doesNotMatch(userContent, /DO_NOT_READ_EXTERNAL/)
    assert.equal(info.architectureFlow, '')
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(external, { recursive: true, force: true }) }
})


test('model cannot replace fixed modules, paths, key files or topology, or introduce extra fields', async t => {
  const modules = ['cli', 'storage'].map(name => ({ path: name, name, role: '', keyFiles: [name + '/main.ts'], codeCount: 1, deps: [] }))
  modules[0].paths = ['cli', 'bin']
  const diagram = { layers: [{ name: '模块', nodes: modules.map(m => ({ id: m.path, moduleId: m.path, label: m.name, sublabel: m.path })) }],
    edges: [{ from: 'cli', to: 'storage', label: '1 个引用', dashed: false }] }
  const info = { repoName: 'fixture', totalCodeFiles: 2, coreModules: modules, staticDiagram: diagram,
    modules: [], subPackages: [], entrypoints: [], topHubs: [], moduleEdges: [] }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++
    const body = JSON.parse(options.body)
    assert.match(body.messages[1].content, /固定模块与关系事实/)
    const answer = { tagline: '处理请求', modules: calls === 1 ? [{ path: 'invented', name: '不存在', role: '伪造' }]
      : [...modules].reverse().map(m => ({ path: m.path, name: '职责' + m.name, role: '处理输入', paths: ['invented'], keyFiles: ['invented.ts'] })),
      diagram: { layers: [], edges: [{ from: 'storage', to: 'cli' }] }, extra: 'invented' }
    return new Response(JSON.stringify({ message: { content: JSON.stringify(answer) }, done_reason: 'stop' }))
  })
  const result = await generateRepoAtlas({ staticInfo: info, model: 'mock' })
  assert.equal(calls, 2, 'unknown module set is rejected and retried')
  assert.deepEqual(result.modules.map(m => m.path), modules.map(m => m.path))
  assert.deepEqual(result.modules[0].paths, modules[0].paths)
  assert.deepEqual(result.modules.map(m => m.keyFiles), modules.map(m => m.keyFiles))
  assert.deepEqual(result.diagram, diagram)
  assert.equal(result.diagram.layers[0].nodes[0].label, 'cli')
  assert.equal(result.modules[0].name, '职责cli')
  assert.equal('extra' in result, false)
  assert.equal(result.architectureFlow, '')
})

test('scanRepoStatic skips governance notices, unwraps HTML taglines and falls back to subpackage descriptions', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-static-overview-'))
  try {
    fs.writeFileSync(
      path.join(tmpRepo, 'README.md'),
      [
        '# Pi Monorepo',
        '',
        '[![CI](https://example.com/badge.svg)](https://example.com)',
        '<p align="center"><img src="logo.png" /></p>',
        '',
        'New issues and PRs from new contributors are auto-closed by default. Maintainers review auto-closed issues daily. See CONTRIBUTING.md.',
        '',
        '> [!IMPORTANT]',
        '> Please read CONTRIBUTING.md before opening pull requests.',
        '',
        '<p align="center">Pi 是一套面向终端与本地工程协作的多包 Agent 运行时系统，负责会话管理、工具编排与模型适配。</p>',
      ].join('\n'),
    )
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), JSON.stringify({ name: 'pi-root', private: true }))

    const writePkg = (relDir, pkgJson, files) => {
      const absDir = path.join(tmpRepo, relDir)
      fs.mkdirSync(absDir, { recursive: true })
      fs.writeFileSync(path.join(absDir, 'package.json'), JSON.stringify(pkgJson))
      for (const [relFile, code] of Object.entries(files)) {
        const full = path.join(absDir, relFile)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, code)
      }
    }

    writePkg(
      'packages/coding-agent',
      {
        name: '@pi/coding-agent',
        description: '终端交互 CLI 与会话入口编排',
        main: './dist/main.js',
        dependencies: { '@pi/agent': 'workspace:*', '@pi/ai': 'workspace:*' },
      },
      {
        'src/main.ts': "export function main() { return 'ok' }\n",
        'src/types.ts': 'export interface SessionOpts { id: string }\n',
      },
    )
    writePkg(
      'packages/coding-agent/install-lock',
      { name: 'install-lock-helper', description: '嵌套锁目录不应成为顶层核心模块' },
      { 'index.ts': 'export const lock = true\n' },
    )
    writePkg(
      'packages/agent',
      {
        name: '@pi/agent',
        description: 'Agent 执行循环与工具调度核心',
        dependencies: { '@pi/ai': 'workspace:*' },
      },
      { 'src/index.ts': 'export function runLoop() { return 1 }\n' },
    )
    writePkg(
      'packages/ai',
      { name: '@pi/ai', description: '统一大模型协议与多提供商运行时适配' },
      {
        'src/types.ts': 'export type ModelId = string\n',
        'src/runtime.ts': "import type { ModelId } from './types.js'\nexport function callAi(m: ModelId) { return m }\n",
      },
    )
    writePkg(
      'packages/env',
      { name: '@pi/env', description: '环境变量小工具' },
      { 'src/index.ts': 'export const isCi = false\n' },
    )
    writePkg(
      'packages/evals',
      { name: '@pi/evals', description: '离线评测套件' },
      { 'src/harness.ts': 'export function evalAll() {}\n' },
    )

    const info = scanRepoStatic(tmpRepo)
    assert.match(info.summary, /面向终端与本地工程协作的多包 Agent 运行时系统/)
    assert.doesNotMatch(info.summary, /auto-closed|CONTRIBUTING\.md|badge\.svg|<img/)
    assert.deepEqual(info.staticDiagram.edges, [], 'manifest declarations alone cannot create edges')

    // Also verify fallback when root README ONLY has a contributor notice and no prose intro
    fs.writeFileSync(
      path.join(tmpRepo, 'README.md'),
      '# pi\n\nNew issues and PRs from new contributors are auto-closed by default. See CONTRIBUTING.md.\n\n## Installation\n\nnpm install pi\n',
    )
    const fallbackInfo = scanRepoStatic(tmpRepo)
    assert.doesNotMatch(fallbackInfo.summary, /auto-closed|CONTRIBUTING|npm install/)
    assert.match(fallbackInfo.summary, /coding-agent.*终端交互 CLI 与会话入口编排/)
  } finally { fs.rmSync(tmpRepo, { recursive: true, force: true }) }
})

function workspace(t, count) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-guide-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'README.md'), '# Reader\n\nReads local documents.')
  for (let i = 0; i < count; i++) {
    const dir = path.join(root, 'pkg' + i)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'pkg' + i, ...(i ? {} : { bin: { read: 'main.ts' } }) }))
    fs.writeFileSync(path.join(dir, 'main.ts'),
      "import { read as next } from '../pkg" + ((i + 1) % count) + "/main.js'\nexport function read() { return next() }\n")
  }
  return scanRepoStatic(root)
}

function modelReply(content) {
  return new Response(JSON.stringify({ message: { content: JSON.stringify(content) },
    done_reason: 'stop', prompt_eval_count: 12, prompt_eval_cached_count: 3, eval_count: 4 }))
}

function answerFor(m) {
  return { path: m.path, name: '读取' + m.name, role: '读取文档', evidence: Object.keys(m.sources[0].lines).find(id => id.endsWith('L2')), entryReason: '查看读取方法' }
}

test('large guides cover late modules and references, then synthesize once with validated jump targets', async t => {
  const info = workspace(t, 19)
  assert.equal(info.coreModules.length, 19)
  const batches = moduleBatches(info)
  const covered = [], refs = new Set()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls++
    const body = JSON.parse(init.body)
    const content = body.messages[1].content
    const facts = JSON.parse(content.split('\n').at(-1))
    assert.match(content, /命令 read/)
    assert.match(content, /Reads local documents/)
    assert.equal(body.format.additionalProperties, false)
    if (body.format.properties.modules) {
      assert.ok(facts.modules.length <= 5)
      const allowed = body.format.properties.modules.items.properties.evidence.enum
      const ids = facts.modules.flatMap(m => m.sources.flatMap(s => Object.keys(s.lines)))
      assert.deepEqual(allowed, [...ids, ''])
      assert.ok(!allowed.includes(ids.join(', ')))
      for (const m of facts.modules) {
        covered.push(m.path)
        assert.match(Object.values(m.sources[0].lines).join(' '), /function read/)
      }
      for (const e of facts.references) refs.add(e.ref)
      return modelReply({ modules: facts.modules.map((m, i) => i ? answerFor(m)
        : { ...answerFor(m), evidence: answerFor(facts.modules[1]).evidence }) })
    }
    assert.equal(facts.modules.length, 19)
    assert.ok(facts.modules.every(m => m.role === '读取文档'))
    assert.doesNotMatch(content, /function read/)
    const ref = facts.references.at(-1).ref
    return modelReply({ tagline: '读取本地文档', collaborations: [
      { ref: 900, reason: '伪造' }, { ref, reason: '载入读取方法', from: 'fake' }, { ref, reason: '重复' },
    ] })
  })
  const result = await generateRepoAtlas({ staticInfo: info, model: 'mock' })
  assert.equal(calls, batches.length + 1)
  assert.deepEqual(covered, info.coreModules.map(m => m.path))
  assert.equal(refs.size, info.moduleEdges.length)
  assert.equal(result.usage.total, calls * 16)
  assert.equal(result.usage.cachedInput, calls * 3)
  assert.equal(result.modules[0].evidence, undefined)
  assert.equal(result.modules[0].entryReason, undefined)
  assert.deepEqual(result.modules[1].evidence, { file: info.coreModules[1].keyFiles[0], line: 2 })
  assert.equal(result.collaborations.length, 1)
  const link = result.collaborations[0]
  assert.deepEqual(link.example, info.moduleEdges.find(e => e.from === link.from && e.to === link.to).examples[0])
  assert.deepEqual(result.diagram, info.staticDiagram)
  assert.deepEqual(restoreRepoAtlas(info, { ...result, diagram: null }), result)
  const invalid = structuredClone(result)
  invalid.modules[1].evidence.line = 500
  assert.equal(restoreRepoAtlas(info, invalid), null)
})

test('only malformed batches fall back, partial guides stay explicit, and cancellation stops synthesis', async t => {
  const info = workspace(t, 7)
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    attempts++
    const body = JSON.parse(init.body)
    const facts = JSON.parse(body.messages[1].content.split('\n').at(-1))
    if (attempts <= 2) return modelReply({ modules: [] })
    return modelReply(body.format.properties.modules ? { modules: facts.modules.map(answerFor) } : { tagline: '读取文档' })
  })
  const partial = await generateRepoAtlas({ staticInfo: info, model: 'mock' })
  assert.equal(attempts, 4)
  assert.equal(partial.partial, true)
  assert.equal(partial.modules.filter(m => m.staticFallback).length, 5)
  assert.deepEqual(partial.diagram, info.staticDiagram)
  const controller = new AbortController()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls++
    const facts = JSON.parse(JSON.parse(init.body).messages[1].content.split('\n').at(-1))
    if (calls === 2) controller.abort()
    return modelReply({ modules: facts.modules.map(answerFor) })
  })
  await assert.rejects(generateRepoAtlas({ staticInfo: info, model: 'mock', signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls, 2)
})

test('implementation anchors skip comments, imports and barrels and preserve language-specific line numbers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-blocks-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cases = [
    ['index.ts', '// function misleading() {}\nexport { run } from "./service"', 0],
    ['service.ts', '/** Example */\nimport "./lib"\nexport const run = () => 42', 3],
    ['app.py', 'class Project:\n    def run(self):\n        return 42', 2],
    ['app.go', 'package app\nfunc Run() int { return 42 }', 2],
    ['app.rs', 'impl Project {\n pub fn run(&self) {}\n}', 2],
    ['App.java', 'public class Project {\n public void run() {}\n}', 2],
    ['App.kt', 'class Project {\nfun run() { println(42) }\n}', 2],
    ['App.vue', '<template>test</template>\n<script setup lang="ts">\nfunction run() {}\n</script>', 3],
    ['App.svelte', '<!-- <script>function fake() {}</script> -->\n<script>\nfunction run() {}\n</script>', 3],
    ['decl.ts', 'export interface Options { run(): void }\nexport declare function run(): void', 0],
  ]
  const modules = cases.map(([file, content]) => {
    fs.writeFileSync(path.join(dir, file), content)
    return { name: 'Project', path: file, keyFiles: [file], role: '' }
  })
  const excerpts = collectRepoContext(dir, modules, new Set(cases.map(([file]) => file)))
  for (const [file,, line] of cases) {
    const selected = excerpts.find(s => s.file === file)
    if (line) assert.ok(selected?.lines.some(l => l.line === line && /run/i.test(l.text)), file)
    else assert.equal(selected, undefined, file)
  }
})

test('module evidence follows a re-export to an implementation and cache preserves the chosen reference', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-reference-ranking-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const dir of ['app/scripts', 'lib']) fs.mkdirSync(path.join(root, dir), { recursive: true })
  for (const pkg of ['app', 'lib']) fs.writeFileSync(path.join(root, pkg, 'package.json'), JSON.stringify({ name: pkg }))
  const files = {
    'lib/index.ts': '/* exports only */\nexport { Engine } from "./implementation"',
    'lib/implementation.ts': '// not an anchor\nexport class Engine {\n  run() { return 42 }\n}',
    'app/scripts/generate-reference.ts': 'import { Engine } from "../../lib"',
    'app/adapter.ts': 'import type { Engine } from "../lib"',
    'app/main.ts': 'import { Engine as Runner } from "../lib"\nexport function main() { return new Runner().run() }',
    'app/service.ts': 'import { Engine } from "../lib"\nexport function execute() { return new Engine() }',
  }
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(root, file), content)
  const info = scanRepoStatic(root)
  const edge = info.moduleEdges[0]
  assert.equal(edge.count, 4)
  assert.deepEqual(edge.examples.slice(0, 2).map(e => e.from), ['app/main.ts', 'app/service.ts'])
  const lib = info.sourceContext.filter(s => s.modulePath === 'lib')
  assert.deepEqual(lib.map(s => s.file), ['lib/implementation.ts'])
  assert.ok(lib[0].lines.some(l => l.line === 3))
  assert.ok(info.coreModules.find(m => m.path === 'lib').keyFiles.includes(lib[0].file))
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { modules, references } = JSON.parse(JSON.parse(init.body).messages[1].content.split('\n').at(-1))
    assert.deepEqual(references[0].symbols, ['Engine'])
    assert.equal(references.length, 2)
    return modelReply({ tagline: '调用引擎', modules: modules.map(m => ({ path: m.path, name: '同名', role: '模块' })),
      collaborations: references.reverse().map(({ ref }) => ({ ref, reason: '创建引擎' })) })
  })
  const result = await generateRepoAtlas({ staticInfo: info, model: 'mock' })
  assert.equal(result.collaborations.length, 1)
  assert.deepEqual(result.collaborations[0].example, edge.examples[1])
  assert.deepEqual(restoreRepoAtlas(info, result), result)
  const invalid = structuredClone(result)
  invalid.collaborations[0].example.line++
  assert.equal(restoreRepoAtlas(info, invalid), null)
})

test('hierarchical global guide sends one bounded request and only reuses verified groups and references', async t => {
  const info = workspace(t, 52)
  const snapshot = structuredClone(info.staticDiagram)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    const facts = JSON.parse(body.messages[1].content.split('\n').at(-1))
    assert.equal(facts.moduleCount, 52)
    assert.equal(facts.groupCount, 52)
    assert.equal(facts.groups.length, 12)
    assert.equal(facts.groups[0].path, 'pkg0')
    assert.equal(facts.modules, undefined)
    assert.ok(facts.samples.some(s => s.excerpt.includes('function read')))
    assert.ok(facts.groupLinks.length)
    assert.ok(facts.references.length)
    assert.deepEqual(body.format.properties.collaborations.items.properties.ref.enum, facts.references.map(e => e.ref))
    const roles = Object.fromEntries(facts.groups.map(g => [g.id, '处理 ' + g.path]))
    return modelReply({ tagline: '文档处理器', groupRoles: roles, modules: [{ path: 'fake' }],
      collaborations: [{ ref: 999, reason: '超出范围' }, { ref: facts.references[0].ref, reason: '读文档' }] })
  })
  const result = await generateRepoAtlas({ staticInfo: info, model: 'mock' })
  assert.equal(requests.length, 1)
  assert.equal(result.usage.total, 16)
  assert.equal(result.groupRoles.length, 12)
  assert.equal(result.groupRoles[0].path, 'pkg0')
  assert.deepEqual(result.modules, [])
  assert.equal(result.collaborations.length, 1)
  assert.deepEqual(result.diagram, snapshot)
  assert.deepEqual(restoreRepoAtlas(info, structuredClone(result)), result)
  assert.equal(restoreRepoAtlas(info, { ...result, groupRoles: undefined }), null)
  const edited = structuredClone(result)
  edited.groupRoles[0].path = 'fake'
  assert.equal(restoreRepoAtlas(info, edited), null)
  const outside = info.moduleEdges.find(e => !directoryPrompt(info).references.some(r => r.from === e.from && r.to === e.to))
  assert.equal(restoreRepoAtlas(info, { ...result, collaborations: [
    { from: outside.from, to: outside.to, example: outside.examples[0], reason: '未提交的引用' },
  ] }), null)
})

test('dense guides retry invalid group keys once without falling through to leaf batches', async t => {
  const info = workspace(t, 26)
  info.moduleEdges = []
  info.readmeExcerpt = '资料'.repeat(3000)
  info.summary = '文档'.repeat(300)
  const request = directoryPrompt(info)
  assert.equal(request.schema.properties.collaborations.maxItems, 0)
  assert.ok(estimateTokens(request.prompt + request.userContent + JSON.stringify(request.schema)) <= 11000)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return modelReply({ tagline: '工具集', groupRoles: { bad: '伪造' } })
  })
  await assert.rejects(generateRepoAtlas({ staticInfo: info, model: 'mock' }), /顶层分组/)
  assert.equal(calls, 2)
})

test('ordinary guide schema limits paths and references to the selected batch and budget', t => {
  const info = workspace(t, 7)
  const batch = moduleBatches(info)[0]
  const partial = atlasPrompt(info, batch, false)
  assert.deepEqual(partial.schema.properties.modules.items.properties.path.enum, batch.map(m => m.path))
  assert.equal(partial.schema.properties.collaborations, undefined)
  info.moduleEdges[0].examples[0].from = 'x'.repeat(16000)
  const overview = atlasPrompt(info, null, true)
  const links = overview.schema.properties.collaborations
  assert.ok(!overview.references.some(e => e.ref === 1))
  assert.deepEqual(links.items.properties.ref.enum, overview.references.map(e => e.ref))
  assert.equal(links.maxItems, 3)
  for (const n of [0, 1, 2]) {
    const single = workspace(t, 2)
    single.moduleEdges.length = n
    const request = atlasPrompt(single, single.coreModules, true)
    const schema = request.schema.properties.collaborations
    assert.equal(schema.maxItems, n)
    assert.deepEqual(schema.items.properties.ref.enum, n ? request.references.map(e => e.ref) : undefined)
  }
})
