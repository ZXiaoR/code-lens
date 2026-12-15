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
  const file = await client.fetchFile('main.ts', 'test', meta.repoKey)
  assert.equal(file.repoKey, meta.repoKey)
  assert.ok(file.fileHash)
  assert.equal(file.cached, false)
  assert.ok(file.skeleton.segments.length)
  assert.deepEqual(file.symbolLinks, [{ name: 'twice', line: 2, column: file.content.split('\n')[1].indexOf('twice'),
    spec: './helper.js', symbol: 'twice' }])
  assert.equal(await client.resolveImport('main.ts', './helper.js'), 'helper.ts')
  assert.deepEqual(await client.resolveSymbol('main.ts', './helper.js', 'twice'), { path: 'helper.ts', symbol: 'twice', line: 1 })
  const prompts = await client.fetchPrompts()
  assert.ok(prompts.presets.length)
  assert.deepEqual((await client.savePrompts(prompts.current)).current, prompts.current)

  const events = []
  await client.analyzeFileStream('main.ts', 'test', false, { mode: 'full', version: file, onEvent: event => events.push(event) })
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

  const ask = await client.askAboutBlock({ path: 'main.ts', provider: 'test', repoKey: file.repoKey, fileHash: file.fileHash,
    startLine: 2, endLine: 2, question: '返回什么？' })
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
  assert.equal(usage.currentRepo.rootDir, root)
  assert.match(usage.currentRepo.key, /^[a-f0-9]{64}$/)
  assert.ok(usage.entries.every(entry => entry.repoKey === usage.currentRepo.key && !('rootDir' in entry)))
  assert.equal(usage.entries[0].path, 'main.ts')
  assert.equal(usage.entries[0].startLine, 2)
  assert.equal(usage.entries[0].endLine, 2)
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
  assert.match(usageBefore.entries[0].prompt, /返回什么？/)
  assert.match(usageBefore.entries[0].prompt, /return twice\(x\)/)
  assert.deepEqual(await client.fetchUsage(), { currentRepo: usage.currentRepo, entries: [],
    todayTokens: 0, totalTokens: 0, totalCalls: 0, byProvider: {} })
  const log = path.join(cache, '_usage.jsonl')
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /返回什么？|return twice\(x\)/)
  const historical = [
    { repo: 'repo', path: 'old.ts (追问 L2-L3)', prompt: '旧问题' },
    ...Array.from({ length: 210 }, () => ({ repo: 'repo', repoKey: 'another-directory', prompt: '保留'.repeat(120) })),
    { repo: 'other', prompt: '其他项目', usage: { total: 12 }, provider: 'other-model' },
    { repo: 'repo', path: '(项目架构图)', usage: { total: 22 } },
    { repo: 'repo', repoKey: usage.currentRepo.key, path: 'main.ts', usage: { total: 30 } },
    { repo: 'repo', repoKey: usage.currentRepo.key, prompt: '新问题' },
  ]
  fs.appendFileSync(log, historical.map(entry => JSON.stringify(entry) + '\n').join(''))
  assert.deepEqual(await client.clearProjectCache(root), { removed: 0 })
  const cleaned = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(cleaned, historical.slice(1, -3))
  const remaining = await client.fetchUsage()
  assert.equal(remaining.totalCalls, 211)
  assert.equal(remaining.totalTokens, 12)
  assert.equal(remaining.byProvider['other-model'], 12)
  assert.equal(remaining.entries.length, 200)
  assert.equal(modelCalls, count)

  const switched = await client.switchRepo(other)
  assert.equal(switched.rootDir, other)
  assert.notEqual(switched.repoKey, meta.repoKey)
  assert.ok(switched.recentRepos.some(repo => repo.path === root))
  for (const read of [
    () => client.fetchMeta(meta.repoKey),
    () => client.fetchFile('main.ts', 'test', meta.repoKey),
    () => client.fetchTree('test', meta.repoKey),
    () => client.fetchAtlas('test', true, meta.repoKey),
    () => client.fetchFacts(hash, 'twice', 0, undefined, meta.repoKey),
    () => client.resolveImport('main.ts', './helper.js', file),
    () => client.resolveSymbol('main.ts', './helper.js', 'twice', file),
    () => client.analyzeFileStream('main.ts', 'test', false, { version: file, onEvent: () => assert.fail() }),
    () => client.askAboutBlock({ path: 'main.ts', provider: 'test', repoKey: file.repoKey, fileHash: file.fileHash,
      startLine: 1, endLine: 1, question: 'stale' }),
  ]) await assert.rejects(read(), /项目已切换/)
  assert.equal(modelCalls, count)

  fs.writeFileSync(path.join(other, 'rate.c'), 'int *convert(int *v) { return v; }')
  fs.writeFileSync(path.join(other, 'worker.rb'), 'class Worker\n  def perform\n    1\n  end\nend')
  const [left, right] = await Promise.all([client.fetchAtlas('test'), client.fetchAtlas('test')])
  assert.deepEqual(left, right)
  assert.equal(left.staticInfo.totalCodeFiles, 2)
  assert.deepEqual(left.staticInfo.facts.extensions, [{ name: '.c', count: 1 }, { name: '.rb', count: 1 }])
  for (const [name, file, line] of [['convert', 'rate.c', 1], ['perform', 'worker.rb', 2]]) {
    const found = await client.fetchFacts(left.staticInfo.repoHash, name, 0)
    assert.deepEqual(found.items, [{ section: 'symbols', file, name, line, kind: 'fn' }])
  }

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

  await client.switchRepo(root)
  fs.appendFileSync(path.join(root, 'main.ts'), '\n')
  await assert.rejects(client.resolveImport('main.ts', './helper.js', file), /文件内容已变化/)
  fs.writeFileSync(path.join(root, 'steps.ts'), Array.from({ length: 35 }, (_, i) =>
    `export function transform${i}(x: number) { return x + ${i} }`).join('\n'))
  const snapshots = []
  await client.analyzeFileStream('steps.ts', 'test', false, { mode: 'full', onEvent: event => snapshots.push(event) })
  const batches = snapshots.filter(e => e.type === 'batch')
  assert.ok(batches.length > 2)
  assert.ok(snapshots[0].annotation.segments.every(s => s.pending))
  assert.ok(batches[0].annotation.segments.at(-1).pending)
  assert.equal(batches[0].annotation.segments[0], batches[1].annotation.segments[0], 'unchanged cards keep their identity')
  assert.deepEqual(batches.at(-1).annotation.segments, snapshots.at(-1).annotation.segments)
  assert.equal(batches.at(-1).annotation.complete, false)
  assert.equal(snapshots.at(-1).annotation.complete, true)
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
