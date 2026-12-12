import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'
import { listCachedPaths, writeCache, readCache } from '../../server/storage/cache.ts'
import * as client from '../../web/src/api/client.ts'

const root = path.join(process.env.HOME, 'repo')
const other = path.join(process.env.HOME, 'other')
fs.mkdirSync(root)
fs.writeFileSync(path.join(root, 'main.ts'), "import { twice } from './helper.js'\nexport function calculate(x: number) { return twice(x) }\n")
fs.writeFileSync(path.join(root, 'helper.ts'), 'export function twice(x: number) { return x * 2 }\n')
let base, modelCalls = 0
const nativeFetch = globalThis.fetch
// Keep the frontend request builder, HTTP server, SSE decoder and disk cache
// real. Only Ollama is mocked; relative browser URLs are resolved for Node.
globalThis.fetch = async (url, options) => {
  if (String(url).endsWith('/api/tags')) return new Response('{"models":[{"name":"test"}]}')
  if (!String(url).endsWith('/api/chat')) return nativeFetch(String(url).startsWith('/') ? base + url : url, options)
  modelCalls++
  const body = JSON.parse(options.body), prompt = body.messages[0].content
  const ids = body.messages[1].content.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
  const user = body.messages[1].content
  if (body.model === 'switch-during-generation') {
    await client.switchRepo(root)
    await client.switchRepo(other)
  }
  if (body.format?.properties?.implementations) {
    const facts = JSON.parse(user)
    if (body.model === 'edit-module') fs.appendFileSync(path.join(other, 'core/work.ts'), '\n// modified')
    return Response.json({ message: { content: JSON.stringify({
      role: '模块说明 ' + modelCalls, input: '参数', output: '结果',
      implementations: facts.sources.slice(0, 1).map(s => ({ id: s.id, reason: '处理输入' })),
      purposes: Object.fromEntries((body.format.properties.purposes?.required || []).map(id => [id, '处理请求'])),
    }) }, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 })
  }
  const facts = user.includes('固定模块与关系事实') ? JSON.parse(user.slice(user.lastIndexOf('\n') + 1)) : null
  if (facts && body.model === 'edit-during-generation') {
    fs.appendFileSync(path.join(root, 'helper.ts'), '\nexport const changed = true\n')
  }
  const parsed = body.format?.properties?.groupRoles ? {
    tagline: '工作区', collaborations: [],
    groupRoles: Object.fromEntries(body.format.properties.groupRoles.required.map(id => [id, '解析输入'])),
  } : facts && body.model === 'partial' && facts.modules.length === 5 ? { modules: [] } : facts ? {
    tagline: '本地工具', architectureFlow: '入口 → 处理', modules: facts.modules.map(m => ({ path: m.path, name: '工具', role: '处理输入' })),
    diagram: { layers: [], edges: [{ from: 'invented', to: 'invented2' }] },
  } : ids ? { blocks: ids.map(id => ({ id, title: '计算', role: '返回输入的两倍', importance: 'normal', category: 'core',
    why: '', keyLines: [], pitfalls: [] })) } : { summary: '计算结果', flow: '输入 → 两倍' }
  return new Response(JSON.stringify({ message: { content: body.format ? JSON.stringify(parsed) : '返回输入的两倍' },
    done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }))
}
const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
base = 'http://127.0.0.1:' + server.address().port
try {
  const meta = await client.fetchMeta()
  assert.equal(meta.ollamaStatus, 'ready')
  assert.equal(meta.rootDir, root)
  assert.deepEqual(meta.availableProviders, ['test'])
  assert.equal((await client.browseDirs(root)).currentDir, root)
  assert.ok((await client.fetchTree('test')).tree.some(node => node.path === 'main.ts'))
  const file = await client.fetchFile('main.ts', 'test')
  assert.equal(file.cached, false)
  assert.ok(file.skeleton.segments.length)
  assert.equal(await client.resolveImport('main.ts', './helper.js'), 'helper.ts')
  assert.equal((await client.resolveSymbol('main.ts', './helper.js', 'twice')).path, 'helper.ts')
  const prompts = await client.fetchPrompts()
  assert.ok(prompts.presets.length)
  assert.deepEqual((await client.savePrompts(prompts.current)).current, prompts.current)

  const events = []
  await client.analyzeFileStream('main.ts', 'test', false, { mode: 'full', onEvent: event => events.push(event) })
  for (const kind of ['init', 'batch', 'summarizing', 'overview', 'done']) {
    assert.ok(events.some(event => event.type === kind), 'Missing SSE event: ' + kind)
  }
  const done = events.at(-1)
  assert.equal(done.annotation.complete, true)
  assert.equal(done.annotation.usage.cachedInput, 0)
  assert.ok(done.annotation.dependencyFiles.some(file => file.path === 'helper.ts'))
  const beforeCache = modelCalls
  const ordinary = await client.analyzeFile('main.ts', 'test')
  assert.equal(ordinary.cached, true)
  assert.deepEqual(ordinary.annotation, done.annotation)
  assert.equal(modelCalls, beforeCache)
  assert.deepEqual((await client.fetchFile('main.ts', 'test')).annotation, done.annotation)

  const ask = await client.askAboutBlock({ path: 'main.ts', provider: 'test', startLine: 2, endLine: 2, question: '返回什么？' })
  assert.equal(ask.answer, '返回输入的两倍')
  assert.equal(ask.usage.total, 15)
  const preview = await client.fetchAtlas('test')
  assert.equal(preview.fileTree, undefined)
  const combined = await client.fetchAtlas('test', true)
  assert.deepEqual(combined.fileTree, await client.fetchTree('test'))
  assert.deepEqual(combined.staticInfo, preview.staticInfo)
  assert.deepEqual(Object.keys(combined.fileTree).sort(), ['cachedPaths', 'tree'])
  assert.equal(combined.staticInfo.importScan.scanned, 2)
  assert.equal(preview.staticInfo.coreModules.length, 1)
  assert.equal(preview.staticInfo.staticDiagram, null)
  assert.equal(preview.atlas, null)
  const atlas = await client.generateAtlas('test', true)
  assert.equal(atlas.atlas.tagline, '本地工具')
  assert.equal(atlas.atlas.diagram, null)
  assert.ok(Array.isArray(atlas.staticInfo.subPackages))
  assert.equal('allFileSet' in atlas.staticInfo, false)
  assert.equal((await client.fetchAtlas('test')).cached, true)
  const usage = await client.fetchUsage()
  assert.equal(usage.totalTokens, modelCalls * 15)
  assert.ok(usage.entries.every(entry => entry.usage.total === entry.usage.input + entry.usage.output))
  assert.equal((await client.fetchAtlas('edit-during-generation')).cached, false)
  await assert.rejects(client.generateAtlas('edit-during-generation', false), /仓库内容发生变化/)
  assert.equal((await client.fetchAtlas('test')).cached, false)
  assert.ok(!fs.readdirSync(path.join(process.env.HOME, '.code-lens-cache')).some(name => name.endsWith('-edit-during-generation.json')))

  const errorEvents = []
  await assert.rejects(client.analyzeFileStream('missing.ts', 'test', false, { onEvent: event => errorEvents.push(event) }), /File not found/)
  assert.deepEqual(errorEvents, [])
  fs.mkdirSync(other)
  const otherHash = 'f'.repeat(16)
  writeCache(otherHash, 'test', { sourceRoot: other }, { rootDir: other, relPath: 'other.ts' })
  const cache = path.join(process.env.HOME, '.code-lens-cache')
  const fresh = await client.generateAtlas('second-model', true)
  const legacy = path.join(cache, '_atlas-' + fresh.staticInfo.repoHash + '-old.json')
  fs.writeFileSync(legacy, JSON.stringify({ provider: 'old' }))
  await assert.rejects(client.clearProjectCache(other), /项目已切换/)
  assert.equal((await client.fetchAtlas('second-model')).cached, true)
  const count = modelCalls
  const usageBefore = await client.fetchUsage()
  assert.deepEqual(await client.clearProjectCache(root), { removed: 4 })
  assert.equal((await client.fetchAtlas('second-model')).atlas, null)
  assert.equal((await client.fetchFile('main.ts', 'test')).cached, false)
  assert.deepEqual((await client.fetchTree('test')).cachedPaths, [])
  assert.equal(fs.existsSync(legacy), false)
  assert.deepEqual(listCachedPaths(other, 'test'), ['other.ts'])
  assert.equal(readCache(otherHash, 'test').sourceRoot, other)
  assert.deepEqual((await client.fetchPrompts()).current, prompts.current)
  assert.deepEqual(await client.fetchUsage(), usageBefore)
  assert.deepEqual(await client.clearProjectCache(root), { removed: 0 })
  assert.equal(modelCalls, count)
  const switched = await client.switchRepo(other)
  assert.equal(switched.rootDir, other)
  const callsBeforeEmptyRepo = modelCalls
  const empty = await client.fetchAtlas('test')
  assert.deepEqual(empty.staticInfo.coreModules, [])
  assert.equal(empty.atlas, null)
  await assert.rejects(client.generateAtlas('test', false), /未识别到可解释的源码模块/)
  assert.equal(modelCalls, callsBeforeEmptyRepo)
  assert.ok(switched.recentRepos.some(repo => repo.path === root))

  fs.mkdirSync(path.join(other, 'cli'))
  fs.mkdirSync(path.join(other, 'core'))
  fs.writeFileSync(path.join(other, 'cli/main.ts'), "import { work } from '../core/work.js'\nwork()\n")
  fs.writeFileSync(path.join(other, 'core/work.ts'), 'export function work() {}\n')
  const { staticInfo } = await client.fetchAtlas('test')
  assert.equal(modelCalls, callsBeforeEmptyRepo)
  assert.equal('sourceContext' in staticInfo, false)
  assert.equal('referenceContext' in staticInfo, false)
  assert.equal('readmeExcerpt' in staticInfo, false)
  assert.equal(staticInfo.staticDiagram.edges.length, 1)
  const generated = await client.generateAtlas('test')
  assert.deepEqual(generated.atlas.diagram.edges, staticInfo.staticDiagram.edges)
  assert.deepEqual(generated.atlas.modules.map(m => m.keyFiles), staticInfo.coreModules.map(m => m.keyFiles))
  const saved = path.join(cache, '_atlas-' + staticInfo.repoHash + '-test.json')
  const record = JSON.parse(fs.readFileSync(saved, 'utf8'))
  fs.writeFileSync(saved, JSON.stringify({ ...record, obsoleteField: 'private' }))
  const reused = await client.fetchAtlas('test')
  assert.equal(reused.cached, true)
  assert.deepEqual(reused.atlas, generated.atlas)
  assert.equal(modelCalls, callsBeforeEmptyRepo + 1)

  for (let i = 0; i < 7; i++) {
    const dir = path.join(other, 'module' + i)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'module' + i }))
    fs.writeFileSync(path.join(dir, 'main.ts'), 'export const x = 1')
  }
  const partial = await client.generateAtlas('partial', true)
  assert.equal(partial.atlas.partial, true)
  assert.ok(partial.atlas.modules.some(m => m.staticFallback))
  assert.equal((await client.fetchAtlas('partial')).cached, false)
  assert.equal(fs.existsSync(path.join(cache, '_atlas-' + partial.staticInfo.repoHash + '-partial.json')), false)

  for (let i = 7; i < 30; i++) {
    const dir = path.join(other, 'module' + i)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'module' + i }))
    fs.writeFileSync(path.join(dir, 'main.ts'), 'export function internalOnly() { return 1 }')
  }
  const beforeOverview = modelCalls
  const layered = await client.generateAtlas('test', true)
  assert.equal(layered.atlas.groupRoles.length, 12)
  assert.equal(layered.atlas.modules.length, 0)
  assert.ok(layered.staticInfo.coreModules.length > 24)
  assert.doesNotMatch(JSON.stringify(layered), /internalOnly/)
  const cachedOverview = await client.fetchAtlas('test')
  assert.equal(cachedOverview.cached, true)
  assert.deepEqual(cachedOverview.atlas, layered.atlas)
  assert.equal(modelCalls, beforeOverview + 1)
  const moduleRequest = { provider: 'test', repoHash: layered.staticInfo.repoHash, path: 'core' }
  await assert.rejects(client.generateModuleGuide({ ...moduleRequest, path: '../core' }), /未找到/)
  await assert.rejects(client.generateModuleGuide({ ...moduleRequest, repoHash: 'obsolete' }), /已变化/)
  const beforeModule = modelCalls
  const initial = await client.generateModuleGuide(moduleRequest)
  assert.equal(initial.cached, false)
  assert.equal(initial.guide.relations[0].direction, 'incoming')
  assert.equal(initial.guide.implementations[0].file, 'core/work.ts')
  const hit = await client.generateModuleGuide(moduleRequest)
  assert.equal(hit.cached, true)
  assert.deepEqual(hit.guide, initial.guide)
  assert.equal(modelCalls, beforeModule + 1)
  const refreshed = await client.generateModuleGuide({ ...moduleRequest, force: true })
  assert.notEqual(refreshed.guide.role, initial.guide.role)
  await client.generateModuleGuide({ ...moduleRequest, path: 'cli' })
  const withGuides = await client.fetchAtlas('test')
  assert.equal(withGuides.moduleGuides.length, 2)
  assert.deepEqual(withGuides.atlas, layered.atlas)
  assert.equal('moduleContext' in withGuides.staticInfo, false)
  assert.equal((await client.fetchAtlas('different')).moduleGuides.length, 0)
  await client.generateModuleGuide({ ...moduleRequest, provider: 'different' })
  fs.appendFileSync(path.join(other, 'module15/main.ts'), '\n// unrelated')
  const unrelated = await client.fetchAtlas('test')
  assert.equal(unrelated.cached, false)
  assert.equal(unrelated.moduleGuides.length, 2)
  await assert.rejects(client.generateModuleGuide({ ...moduleRequest, repoHash: unrelated.staticInfo.repoHash,
    provider: 'edit-module' }), /未保存/)
  assert.equal((await client.fetchAtlas('edit-module')).moduleGuides.length, 0)
  assert.deepEqual((await client.fetchAtlas('test')).moduleGuides.map(g => g.path), ['cli'])
  const records = () => fs.readdirSync(cache).filter(f => f.startsWith('_module-'))
  assert.equal(records().length, 3)
  await client.clearProjectCache(other)
  assert.equal(records().length, 0)

  // Count a source read instead of asserting a timing threshold. A forced
  // model refresh still reuses static evidence but must call the model.
  const read = fs.readFileSync
  let reads = 0
  fs.readFileSync = (file, ...args) => {
    if (file === path.join(other, 'core/work.ts')) reads++
    return read(file, ...args)
  }
  try {
    const current = await client.fetchAtlas('test', true)
    assert.ok(reads > 0, 'project cache clear must evict the static snapshot')
    const request = { ...moduleRequest, repoHash: current.staticInfo.repoHash }
    await client.generateModuleGuide(request)
    reads = 0
    const before = modelCalls
    await client.generateModuleGuide({ ...request, force: true })
    await client.generateAtlas('test', true)
    assert.equal(modelCalls, before + 2)
    assert.equal((await client.generateModuleGuide(request)).cached, true)
    const different = await client.fetchAtlas('another-model', true)
    assert.deepEqual(different.staticInfo, current.staticInfo)
    assert.deepEqual(different.moduleGuides, [])
    assert.equal(different.atlas, null)
    assert.equal((await client.fetchAtlas('test')).moduleGuides.length, 1)
    assert.equal(reads, 0, 'repeated requests should not reparse unchanged code')
    await client.clearProjectCache(other)
    assert.equal(reads, 0, 'modern cache entries identify their owner without a scan')
  } finally {
    fs.readFileSync = read
  }

  const switching = 'switch-during-generation'
  const beforeSwitch = await client.fetchAtlas(switching)
  await assert.rejects(client.generateAtlas(switching, true), /未保存/)
  await assert.rejects(client.generateModuleGuide({ ...moduleRequest, provider: switching,
    repoHash: beforeSwitch.staticInfo.repoHash }), /未保存/)
  const afterSwitch = await client.fetchAtlas(switching)
  assert.equal(afterSwitch.atlas, null)
  assert.deepEqual(afterSwitch.moduleGuides, [])

  fs.writeFileSync(path.join(root, 'index.html'), 'app')
  assert.equal(await fetch('/client-route').then(r => r.text()), 'app')
  for (const method of ['GET', 'POST']) {
    const response = await fetch('/api/unknown', { method })
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'Not found' })
  }
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
