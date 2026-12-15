import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'
import { indexedPaths, writeCache, readCache } from '../../server/storage/cache.ts'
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
  const body = JSON.parse(options.body)
  const ids = body.messages[1].content.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
  const parsed = ids ? { blocks: ids.map(id => ({ id, title: '计算', role: '返回输入的两倍', importance: 'normal', category: 'core',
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
  for (const kind of ['init', 'batch', 'summarizing', 'done']) {
    assert.ok(events.some(event => event.type === kind), 'Missing SSE event: ' + kind)
  }
  assert.deepEqual(events.slice(-2).map(e => e.type), ['summarizing', 'done'])
  const done = events.at(-1)
  assert.equal(done.annotation.complete, true)
  assert.equal(done.annotation.usage.cachedInput, 0)
  assert.equal(events.filter(e => e.type === 'init').length, 1)
  assert.ok(!('hash' in file))
  for (const e of events) {
    assert.ok(!('segments' in e || 'summary' in e || 'flow' in e))
    if (e.annotation) {
      for (const key of ['sourceRoot', 'dependencyFiles', 'contextStats', 'analysisVersion']) assert.ok(!(key in e.annotation))
    }
  }
  const beforeCache = modelCalls
  const cachedEvents = []
  await client.analyzeFileStream('main.ts', 'test', false, { mode: 'full', onEvent: e => cachedEvents.push(e) })
  assert.deepEqual(cachedEvents, [{ ...done, cached: true }])
  assert.equal(modelCalls, beforeCache)
  assert.deepEqual((await client.fetchFile('main.ts', 'test')).annotation, done.annotation)

  const ask = await client.askAboutBlock({ path: 'main.ts', provider: 'test', startLine: 2, endLine: 2, question: '返回什么？' })
  assert.equal(ask.answer, '返回输入的两倍')
  assert.equal(ask.usage.total, 15)
  const home = await client.fetchAtlas('test', true)
  assert.deepEqual(home.fileTree, await client.fetchTree('test'))
  assert.deepEqual(Object.keys(home.staticInfo.facts), ['extensions'])
  assert.ok(!('entrypoints' in home.staticInfo))
  const preview = await client.fetchAtlas('test')
  assert.equal(preview.fileTree, undefined)
  assert.deepEqual(preview.staticInfo, home.staticInfo)
  const hash = home.staticInfo.repoHash
  for (const section of ['references', 'unmatched', 'symbols&pair=0']) {
    assert.equal((await fetch('/api/facts?repoHash=' + hash + '&section=' + section)).status, 400)
  }
  const outline = await client.fetchFacts(hash, 'twice', 0)
  assert.deepEqual(outline.items, [{ section: 'symbols', file: 'helper.ts', name: 'twice', line: 1, kind: 'fn' }])
  await assert.rejects(client.fetchFacts(hash, '', -1), /无效/)
  await assert.rejects(client.fetchFacts('outdated', '', 0), /项目已变化/)

  const usage = await client.fetchUsage()
  assert.equal(usage.totalTokens, modelCalls * 15)
  assert.ok(usage.entries.every(entry => entry.usage.total === entry.usage.input + entry.usage.output))

  const errorEvents = []
  await assert.rejects(client.analyzeFileStream('missing.ts', 'test', false, { onEvent: event => errorEvents.push(event) }), /File not found/)
  assert.deepEqual(errorEvents, [])
  fs.mkdirSync(other)
  const otherHash = 'f'.repeat(16)
  const otherKey = { rootDir: other, relPath: 'other.ts', fileHash: otherHash, variant: 'test' }
  writeCache(otherKey, { sourceRoot: other })
  const cache = path.join(process.env.HOME, '.code-lens-cache')
  const legacy = path.join(cache, '_atlas-' + hash + '-old.json')
  fs.writeFileSync(legacy, JSON.stringify({ provider: 'old' }))
  const retired = path.join(cache, '_reading-' + 'a'.repeat(64) + '.json')
  const unrelated = path.join(cache, '_reading-' + 'b'.repeat(64) + '.json')
  fs.writeFileSync(retired, JSON.stringify({ sourceRoot: root }))
  fs.writeFileSync(unrelated, JSON.stringify({ sourceRoot: other }))
  await assert.rejects(client.clearProjectCache(other), /项目已切换/)
  const count = modelCalls
  const usageBefore = await client.fetchUsage()
  assert.deepEqual(await client.clearProjectCache(root), { removed: 3 })
  assert.equal((await client.fetchFile('main.ts', 'test')).cached, false)
  assert.deepEqual((await client.fetchTree('test')).cachedPaths, [])
  assert.equal(fs.existsSync(legacy), false)
  assert.equal(fs.existsSync(retired), false)
  assert.equal(fs.existsSync(unrelated), true)
  assert.deepEqual([...indexedPaths(other, 'test')], ['other.ts'])
  assert.equal(readCache(otherKey).sourceRoot, other)
  assert.deepEqual((await client.fetchPrompts()).current, prompts.current)
  assert.deepEqual(await client.fetchUsage(), usageBefore)
  assert.deepEqual(await client.clearProjectCache(root), { removed: 0 })
  assert.equal(modelCalls, count)

  const switched = await client.switchRepo(other)
  assert.equal(switched.rootDir, other)
  assert.ok(switched.recentRepos.some(repo => repo.path === root))

  fs.writeFileSync(path.join(root, 'index.html'), 'app')
  assert.equal(await fetch('/client-route').then(r => r.text()), 'app')
  for (const [method, url] of [
    ['POST', '/api/analyze'], ['GET', '/api/unknown'], ['POST', '/api/unknown'],
    ['GET', '/api/reading'], ['POST', '/api/reading'], ['POST', '/api/explore'],
  ]) {
    const response = await fetch(url, { method })
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'Not found' })
  }
  assert.equal(modelCalls, count)
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
