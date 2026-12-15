import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { clearProjectCache, hashContent } from '../../server/storage/cache.ts'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'
import { prepareFileAnalysis } from '../../server/analysis/file-service.ts'
import { writePromptConfig, DEFAULT_PROMPTS } from '../../server/analysis/prompts.ts'

const root = path.join(process.env.HOME, 'repo')
fs.mkdirSync(root)
const source = Array.from({ length: 14 }, (_, i) => `export function work${i}(x: number) {\n if (x < 0) return 0\n return x + ${i}\n}`).join('\n\n')
fs.writeFileSync(path.join(root, 'main.ts'), source)
const nativeFetch = globalThis.fetch, calls = []
let failure = false, revision = 0, invalid = 0
let holdModel
// Only the model is mocked; requests use real HTTP and isolated disk caches.
globalThis.fetch = async (url, options) => {
  if (!String(url).endsWith('/api/chat')) return nativeFetch(url, options)
  options.signal?.throwIfAborted()
  const body = JSON.parse(options.body)
  const ids = body.messages[1].content.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
  calls.push({ body, ids })
  if (holdModel) await holdModel()
  if (failure) return new Response('model unavailable', { status: 503 })
  const parsed = ids ? { blocks: ids.map(id => ({ id, title: `标题 ${id}`, role: `返回计算结果 ${id} v${revision}`,
    importance: 'normal', category: 'core', why: '', keyLines: [], pitfalls: [] })) }
    : { summary: revision ? '更新概览' + revision : '处理输入', flow: '输入 → 判断 → 返回' }
  const content = invalid > 0 ? 'broken' : JSON.stringify(parsed)
  if (invalid > 0) invalid--
  return new Response(JSON.stringify({ message: { content },
    prompt_eval_count: 10, eval_count: 5, done_reason: 'stop' }))
}
const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
async function analyze(body = { path: 'main.ts' }) {
  const response = await nativeFetch(base + '/api/analyze-stream', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return { status: response.status, result: await response.json(), events: [] }
  }
  const events = (await response.text()).trim().split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.slice(6)))
  const last = events.at(-1)
  return { status: response.status, result: last.type === 'done' ? { cached: last.cached, annotation: last.annotation } : last, events }
}
const getFile = (file = 'main.ts', provider = 'test') =>
  nativeFetch(base + '/api/file?' + new URLSearchParams({ path: file, provider })).then(r => r.json())
const cachedPaths = (provider = 'test') => nativeFetch(base + '/api/tree?' + new URLSearchParams({ provider }))
  .then(r => r.json()).then(tree => tree.cachedPaths.sort())
const cacheDir = path.join(process.env.HOME, '.code-lens-cache')
try {
  const scenario = process.argv[2]
  if (scenario === 'alias') {
    const write = (file, text) => fs.writeFileSync(path.join(root, file), text)
    const config = dir => write('base.json', JSON.stringify({ compilerOptions: { paths: { '@/*': [dir + '/*'] } } }))
    for (const dir of ['lib', 'alt', 'unrelated']) fs.mkdirSync(path.join(root, dir))
    write('unrelated/a.ts', 'export const unused = 0')
    write('lib/common.ts', 'export function calc(x: number) { return x * 731 }')
    write('alt/common.ts', 'export function calc(x: number) { return x * 248 }')
    write('tsconfig.json', '{"extends":"./base"}')
    config('lib')
    write('main.ts', "import { calc } from '@/common'\n" + Array.from({ length: 100 }, (_, i) =>
      `export function task${i}(x: number) { return calc(x) + ${i} }`).join('\n'))
    const body = { path: 'main.ts', mode: 'full', batchDeltas: true }
    const read = fs.readdirSync
    const visits = []
    fs.readdirSync = (dir, ...opts) => {
      if (dir === root || dir === path.join(root, 'unrelated')) visits.push(dir)
      return read(dir, ...opts)
    }
    try {
      const result = await analyze(body)
      assert.equal(result.result.annotation.complete, true)
      assert.ok(result.events.filter(e => e.type === 'batch-delta').length > 2)
      assert.match(calls[0].body.messages[1].content, /x \* 731/)
      assert.equal((await analyze(body)).result.cached, true)
      assert.deepEqual(visits, [])
      config('alt')
      assert.equal((await getFile()).cached, false)
      holdModel = () => config('lib')
      assert.equal((await analyze(body)).result.stale, true)
      assert.match(calls.at(-1).body.messages[1].content, /x \* 248/)
      holdModel = undefined
      write('lib/common', 'new higher priority target')
      assert.equal((await getFile()).cached, false)
      assert.deepEqual(visits, [])
    } finally { fs.readdirSync = read }
  } else if (scenario === 'usage-failure') {
    fs.writeFileSync(path.join(root, 'main.ts'), 'export function work(x: number) { return x * 2 }')
    const usage = () => nativeFetch(base + '/api/usage').then(r => r.json())
    const body = { path: 'main.ts', mode: 'full', force: true }
    invalid = 2
    const broken = await analyze(body)
    assert.equal(broken.result.type, 'error')
    assert.equal(broken.events.at(-2).usage.total, 30)
    assert.equal((await usage()).totalTokens, 30)
    assert.equal((await getFile()).cached, false)
    invalid = 1
    assert.equal((await analyze(body)).result.annotation.usage.total, 45)
    assert.equal((await usage()).totalTokens, 75)
    holdModel = () => { if (!calls.at(-1).ids) invalid = 2 }
    const partial = await analyze(body)
    assert.equal(partial.result.type, 'error')
    assert.equal(partial.events.at(-2).usage.total, 45)
    const summary = await usage()
    assert.equal(summary.totalTokens, 120)
    assert.equal(summary.entries[0].usage.total, 30)
    assert.match(summary.entries[0].prompt, /根据已经完成的精读证据/)
    holdModel = undefined
    failure = true
    assert.equal((await analyze(body)).result.type, 'error')
    assert.equal((await usage()).totalTokens, 120)
    clearProjectCache(root)
    assert.equal((await usage()).totalTokens, 0)
  } else if (scenario === 'utf8') {
    const block = '测试边界汉字🌊'
    const bytes = Buffer.from(JSON.stringify({ ...DEFAULT_PROMPTS, block }))
    for (const char of ['测', '🌊']) {
      for (let i = 0; i < Buffer.byteLength(char); i++) {
        const at = bytes.indexOf(char) + i
        await new Promise((resolve, reject) => {
          const req = http.request(base + '/api/prompts', { method: 'PUT', headers: {
            'Content-Type': 'application/json', 'Content-Length': bytes.length,
          } }, res => {
            res.resume()
            res.on('end', () => res.statusCode === 200 ? resolve() : reject(new Error(String(res.statusCode))))
          })
          req.on('error', reject)
          // Only send the suffix after the server has received the prefix.
          server.once('request', incoming => incoming.once('data', () => req.end(bytes.subarray(at))))
          req.write(bytes.subarray(0, at))
        })
        const result = await nativeFetch(base + '/api/prompts').then(r => r.json())
        assert.equal(result.current.block, block)
      }
    }
  } else if (scenario === 'stale') {
    const write = (file, text) => fs.writeFileSync(path.join(root, file), text)
    write('main.ts', "import { item } from './port.js'\nexport function get() { return item() }")
    write('port.ts', "export { item } from './impl.js'")
    const impl = n => 'export function item() { return ' + n + ' }'
    write('impl.ts', impl(719))
    const { repoKey, fileHash } = await getFile()
    const body = { path: 'main.ts', mode: 'full', repoKey, fileHash, batchDeltas: true, force: true }
    async function during(change, atSummary = false) {
      const started = Promise.withResolvers(), resume = Promise.withResolvers()
      holdModel = () => {
        if (atSummary && calls.at(-1).ids) return
        started.resolve()
        return resume.promise
      }
      const pending = analyze(body)
      await started.promise
      try {
        change()
        assert.equal((await getFile()).fileHash, fileHash)
      } finally {
        holdModel = undefined
        resume.resolve()
      }
      return pending
    }
    const changed = await during(() => write('impl.ts', impl(811)))
    assert.match(calls[0].body.messages[1].content, /return 719/)
    assert.equal(changed.result.stale, true)
    assert.ok(!changed.events.some(e => ['batch-delta', 'batch', 'done'].includes(e.type)))
    assert.deepEqual(await cachedPaths(), [])
    const retargeted = await during(() => write('impl.js', impl(345)), true)
    assert.equal(retargeted.result.stale, true)
    assert.ok(retargeted.events.some(e => e.type === 'batch-delta'))
    assert.ok(!retargeted.events.some(e => e.type === 'done'))
    assert.equal((await getFile()).cached, false)
    const prompts = await during(() => writePromptConfig({ ...DEFAULT_PROMPTS, overview: 'new overview' }))
    assert.equal(prompts.result.stale, true)
    assert.deepEqual(await cachedPaths(), [])
    const unchanged = await during(() => write('impl.js', impl(345)))
    assert.equal(unchanged.result.annotation.complete, true)
    assert.deepEqual(await cachedPaths(), ['main.ts'])
  } else if (scenario === 'refresh') {
    writePromptConfig(DEFAULT_PROMPTS)
    const body = { path: 'main.ts', mode: 'full', batchDeltas: true }
    const first = (await analyze(body)).result.annotation
    const section = { ...body, mode: 'section', force: true, targetStartLine: first.segments[0].startLine }
    const before = calls.length
    assert.equal((await analyze(section)).result.annotation.summary, first.summary)
    assert.equal(calls.length, before + 1)
    revision++
    const refreshed = await analyze(section)
    const delta = refreshed.events.find(e => e.type === 'batch-delta').delta
    assert.equal(delta.resetOverview, true)
    assert.equal(delta.complete, false)
    assert.equal(refreshed.result.annotation.summary, '更新概览1')
    assert.equal(refreshed.result.annotation.complete, true)
    assert.deepEqual(refreshed.result.annotation.segments.slice(1), first.segments.slice(1))
    assert.equal(calls.length, before + 3)
    assert.match(calls.at(-1).body.messages[1].content, /返回计算结果 1 v1/)
    assert.equal((await analyze(body)).result.cached, true)
    revision++
    holdModel = () => { if (!calls.at(-1).ids) failure = true }
    assert.equal((await analyze(section)).result.type, 'error')
    failure = false
    holdModel = undefined
    const partial = (await getFile()).annotation
    assert.equal(partial.complete, false)
    assert.equal(partial.summary, '')
    assert.equal(partial.flow, '')
    assert.match(partial.segments[0].note, /v2/)
    const n = calls.length
    assert.equal((await analyze(body)).result.annotation.summary, '更新概览2')
    assert.equal(calls.length, n + 1)
    assert.equal(calls.at(-1).ids, undefined)
  } else if (scenario === 'validation') {
    fs.mkdirSync(path.join(root, 'folder'))
    fs.writeFileSync(path.join(root, 'huge.ts'), 'a'.repeat(512 * 1024 + 1))
    for (const [body, status] of [
      [null, 400], [[], 400], [{ path: 'main.ts', mode: 'invalid' }, 400],
      [{ path: 'main.ts', mode: 'section', targetStartLine: 0 }, 400],
      [{ path: 'main.ts', mode: 'section', targetStartLine: 1.5 }, 400],
      [{ path: '../outside.ts' }, 404], [{ path: 'missing.ts' }, 404], [{ path: 'folder' }, 404], [{ path: 'huge.ts' }, 413],
    ]) {
      const stream = await analyze(body)
      assert.equal(stream.status, status)
      assert.equal(stream.events.length, 0, 'Validation must happen before SSE headers')
    }
    assert.equal(calls.length, 0)
    failure = true
    const stream = await analyze()
    assert.equal(stream.result.type, 'error')
    assert.match(stream.result.error, /503|model unavailable/)
    assert.equal(calls.length, 1, 'Transport failures must not retry')
  } else if (scenario === 'cache') {
    const guide = await analyze()
    assert.equal(guide.result.annotation.overviewKind, 'quick')
    const count = calls.length
    assert.equal(count, 1)
    const cached = await analyze()
    assert.equal(cached.result.cached, true)
    assert.deepEqual(cached.result.annotation, guide.result.annotation)
    assert.deepEqual(cached.events.map(event => event.type), ['done'])
    assert.equal(calls.length, count)
    const forced = await analyze({ path: 'main.ts', force: true })
    assert.equal(forced.result.cached, false)
    assert.equal(calls.length, count + 1)
    assert.deepEqual((await analyze()).result.annotation, forced.result.annotation)

    const target = guide.result.annotation.segments.find(segment => segment.pending)
    const sectionBody = { path: 'main.ts', mode: 'section', targetStartLine: target.startLine }
    const section = await analyze(sectionBody)
    const sectionCount = calls.length
    assert.equal(section.result.annotation.segments.find(s => s.startLine === target.startLine).pending, undefined)
    assert.equal((await analyze(sectionBody)).result.cached, true)
    assert.equal(calls.length, sectionCount)
    const forcedSection = await analyze({ ...sectionBody, force: true })
    assert.equal(calls.length, sectionCount + 1)
    assert.equal(forcedSection.result.cached, false)
    assert.equal(forcedSection.result.annotation.completedCount, 1)
    assert.equal((await analyze(sectionBody)).result.cached, true)

    const full = await analyze({ path: 'main.ts', mode: 'full' })
    assert.equal(full.result.annotation.complete, true)
    assert.equal(full.result.annotation.overviewKind, 'full')
    const fullCount = calls.length
    assert.deepEqual((await analyze({ path: 'main.ts', mode: 'full' })).result.annotation, full.result.annotation)
    assert.equal(calls.length, fullCount)
    const forcedFull = await analyze({ path: 'main.ts', mode: 'full', force: true })
    assert.equal(forcedFull.result.cached, false)
    assert.ok(calls.length > fullCount)
    assert.equal((await analyze({ path: 'main.ts', mode: 'full' })).result.cached, true)
    assert.deepEqual((await getFile()).annotation, forcedFull.result.annotation)
    const usage = await nativeFetch(base + '/api/usage').then(r => r.json())
    assert.equal(usage.totalTokens, calls.length * 15, 'Cache hits and cumulative checkpoints must not double-count usage')
    assert.match(usage.entries.at(-1).prompt, /生成快速阅读导览/)
    // Cache reuse must still invalidate changed source.
    fs.appendFileSync(path.join(root, 'main.ts'), '\nexport function added(x: number) { return x * 100 }\n')
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await getFile()).cached, false)
    assert.equal((await analyze()).result.cached, false)
    fs.writeFileSync(path.join(root, 'main.ts'), source)
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    assert.deepEqual((await getFile()).annotation, forcedFull.result.annotation)
  } else if (scenario === 'isolation') {
    const other = path.join(process.env.HOME, 'other')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, 'main.ts'), source)
    fs.writeFileSync(path.join(root, 'copy.ts'), source)
    const post = async (route, body) => {
      const response = await nativeFetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) })
      assert.equal(response.status, 200)
      return response.json()
    }
    const first = (await analyze()).result.annotation
    assert.equal((await getFile('copy.ts')).cached, false)
    const copy = (await analyze({ path: 'copy.ts' })).result.annotation
    assert.deepEqual((await getFile()).annotation, first)
    assert.deepEqual(await cachedPaths(), ['copy.ts', 'main.ts'])
    await post('/api/switch-repo', { path: other })
    assert.equal((await getFile()).cached, false)
    const second = (await analyze()).result.annotation
    await post('/api/switch-repo', { path: root })
    assert.deepEqual((await analyze()).result.annotation, first)
    assert.deepEqual((await getFile('copy.ts')).annotation, copy)
    assert.equal(calls.length, 3)
    const models = ['org/model:v1', 'org_model_v1']
    for (const provider of models) {
      assert.deepEqual(await cachedPaths(provider), [])
      assert.equal((await analyze({ path: 'main.ts', provider })).result.cached, false)
    }
    for (const provider of models) {
      assert.equal((await getFile('main.ts', provider)).annotation.provider, provider)
      assert.deepEqual(await cachedPaths(provider), ['main.ts'])
    }
    writePromptConfig({ ...DEFAULT_PROMPTS, overview: 'alternate' })
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await analyze()).result.cached, false)
    writePromptConfig({ ...DEFAULT_PROMPTS, ask: 'ask only' })
    assert.deepEqual((await getFile()).annotation, first)
    assert.deepEqual(await post('/api/cache/clear', { rootDir: root }), { removed: 5 })
    assert.deepEqual(await cachedPaths(), [])
    await post('/api/switch-repo', { path: other })
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    const usage = await nativeFetch(base + '/api/usage').then(r => r.json())
    assert.equal(usage.totalCalls, 1)
    assert.equal(usage.totalTokens, 15)
    assert.equal(usage.entries[0].repo, 'other')
    assert.deepEqual((await getFile()).annotation, second)
    assert.equal(calls.length, 6)
  } else if (scenario === 'clear-failure') {
    await analyze()
    const log = path.join(cacheDir, '_usage.jsonl')
    const original = fs.readFileSync(log, 'utf8')
    const rename = fs.renameSync
    try {
      fs.renameSync = () => { throw new Error('replacement failed') }
      assert.throws(() => clearProjectCache(root, () => ''), /replacement failed/)
    } finally { fs.renameSync = rename }
    assert.equal(fs.readFileSync(log, 'utf8'), original)
    assert.equal(fs.readdirSync(cacheDir).some(file => file.endsWith('.tmp')), false)
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    assert.equal(clearProjectCache(root, () => ''), 1)
    assert.equal(fs.readFileSync(log, 'utf8'), '')
  } else if (scenario === 'legacy') {
    const publicResult = (await analyze()).result.annotation
    const hash = hashContent(source)
    const legacy = path.join(cacheDir, hash + '-test-a2.json')
    const index = path.join(cacheDir, '_index.json')
    const current = fs.readdirSync(cacheDir).find(name => name.startsWith('_file-'))
    const original = JSON.parse(fs.readFileSync(path.join(cacheDir, current), 'utf8'))
    original.contextStats = {}
    original.segments[0].tint = '#fff'
    fs.unlinkSync(path.join(cacheDir, current))
    assert.deepEqual(await cachedPaths(), [])
    fs.writeFileSync(index, JSON.stringify({ [root + '::test-a2']: { 'main.ts': hash } }))
    for (const override of [{ sourceRoot: undefined }, { sourcePath: 'copy.ts' }, { sourceRoot: root + '2' },
      { provider: 'another' }, { segments: [null] }, { dependencyFiles: {} }, { unresolvedImports: {} }]) {
      fs.writeFileSync(legacy, JSON.stringify({ ...original, ...override }))
      assert.deepEqual(await cachedPaths(), [])
      assert.equal((await getFile()).cached, false)
    }
    fs.writeFileSync(legacy, JSON.stringify(original))
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    fs.writeFileSync(index, '{')
    assert.deepEqual((await getFile()).annotation, publicResult)
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    fs.writeFileSync(legacy, JSON.stringify({ ...original, unresolvedImports: ['./optional.js'] }))
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    fs.writeFileSync(path.join(root, 'optional.ts'), 'export const value = 1')
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await getFile()).cached, false)
    fs.writeFileSync(legacy, '{')
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await getFile()).cached, false)
    assert.equal(calls.length, 1)
  } else if (scenario === 'segmentation') {
    const file = 'entry.ts'
    const code = "import { emit } from './bus'; emit(7)"
    fs.writeFileSync(path.join(root, file), code)
    const opened = await getFile(file)
    assert.equal(opened.parseStatus, 'parsed')
    assert.equal(opened.skeleton.totalCount, 1)
    assert.equal(opened.skeleton.segments[0].pending, true)
    assert.equal(calls.length, 0)
    const body = { path: file, mode: 'section', targetStartLine: 1 }
    const first = await analyze(body)
    assert.equal(first.status, 200)
    assert.ok(calls.some(c => c.ids && c.body.messages[1].content.includes(code)))
    assert.deepEqual((await getFile(file)).annotation, first.result.annotation)
    const count = calls.length
    assert.equal((await analyze(body)).result.cached, true)
    assert.equal(calls.length, count)
    const refreshed = await analyze({ ...body, force: true })
    assert.equal(refreshed.events.find(e => e.type === 'batch').annotation.complete, false)
    assert.equal(refreshed.result.annotation.complete, true)
    const artifact = fs.readdirSync(cacheDir).find(name => name.startsWith('_file-'))
    fs.writeFileSync(path.join(cacheDir, artifact), JSON.stringify({
      ...JSON.parse(fs.readFileSync(path.join(cacheDir, artifact), 'utf8')), totalCount: 0, completedCount: 0,
    }))
    const reopened = await getFile(file)
    assert.equal(reopened.cached, false)
    assert.deepEqual(reopened.skeleton, opened.skeleton)
    assert.equal((await analyze(body)).result.cached, false)
    assert.ok(calls.length > count)
    for (const [pathName, content, status] of [
      ['query.sql', 'UPDATE records SET active = 1;', 'parsed'],
      ['other.unknown', 'some text', 'fallback'],
      ['unfinished.ts', 'function go( {', 'partial'],
    ]) {
      fs.writeFileSync(path.join(root, pathName), content)
      const result = await getFile(pathName)
      assert.equal(result.parseStatus, status)
      assert.equal(result.skeleton.totalCount, 1)
    }
  } else if (scenario === 'resolution') {
    const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
    fs.mkdirSync(path.join(root, 'nested'))
    write('main.ts', "import { item } from './nested/port.js'\nexport function read() { return item() }")
    write('nested/port.ts', "export { item } from './impl.js'")
    const body = { path: 'main.ts', mode: 'full' }
    assert.equal((await analyze(body)).result.cached, false)
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    assert.equal((await analyze(body)).result.cached, true)
    write('nested/impl.ts', 'export function item() { return 123 }')
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await getFile()).cached, false)
    assert.equal((await analyze(body)).result.cached, false)
    assert.match(calls.filter(c => c.ids).at(-1).body.messages[1].content, /return 123/)
    const saved = path.join(cacheDir, fs.readdirSync(cacheDir).find(name => name.startsWith('_file-')))
    const latest = JSON.parse(fs.readFileSync(saved, 'utf8'))
    fs.writeFileSync(saved, JSON.stringify({ ...latest, analysisVersion: 4 }))
    assert.deepEqual(await cachedPaths(), [], 'old TypeScript dependencies may have bypassed local declarations')
    fs.writeFileSync(saved, JSON.stringify(latest))
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    write('nested/impl.js', 'export function item() { return 345 }')
    assert.deepEqual(await cachedPaths(), [])
    assert.equal((await analyze(body)).result.cached, false)
    assert.match(calls.filter(c => c.ids).at(-1).body.messages[1].content, /return 345/)
    assert.equal((await analyze(body)).result.cached, true)
  } else if (scenario === 'resume') {
    const controller = new AbortController()
    const job = await prepareFileAnalysis({ rootDir: root, defaultModel: 'test', body: { path: 'main.ts', mode: 'full' }, signal: controller.signal })
    await assert.rejects(job.run(event => { if (event.type === 'batch') controller.abort() }), { name: 'AbortError' })
    assert.deepEqual(await cachedPaths(), ['main.ts'])
    const saved = (await getFile()).annotation
    assert.ok(saved.completedCount > 0 && saved.completedCount < 14)
    const completedIds = new Set(calls.flatMap(call => call.ids || []))
    const before = calls.length
    const resumed = await analyze({ path: 'main.ts', mode: 'full' })
    assert.equal(resumed.result.annotation.complete, true)
    assert.equal(resumed.result.annotation.completedCount, 14)
    assert.ok(calls.slice(before).flatMap(call => call.ids || []).every(id => !completedIds.has(id)))
    const after = calls.length
    assert.deepEqual((await analyze({ path: 'main.ts', mode: 'full' })).result.annotation, resumed.result.annotation)
    assert.equal(calls.length, after)
  } else if (scenario === 'progress') {
    const file = path.join(root, 'main.ts')
    const code = 'const OFFSET = 1\n' + Array.from({ length: 55 }, (_, i) =>
      `export function step${i}(n: number) { return n + OFFSET + ${i} }`).join('\n')
    fs.writeFileSync(file, code)
    const body = { path: 'main.ts', mode: 'full', batchDeltas: true }
    const interrupt = async at => {
      const controller = new AbortController()
      const job = await prepareFileAnalysis({ rootDir: root, defaultModel: 'test', body: { ...body, force: true }, signal: controller.signal })
      const events = []
      await assert.rejects(job.run(e => events.push(e), e => {
        events.push(e)
        if (e.batchIndex === (at === 'last' ? e.totalBatches : at)) controller.abort()
      }), { name: 'AbortError' })
      return events
    }
    const [init, first, second] = await interrupt(2)
    assert.equal(init.annotation.segments.length, 56)
    assert.equal(first.delta.changes[0].index, 1, 'skip the local declaration')
    assert.equal(second.type, 'batch-delta')
    assert.ok(!('annotation' in second))
    const journal = path.join(cacheDir, fs.readdirSync(cacheDir).find(name => name.endsWith('.progress')))
    const raw = fs.readFileSync(journal, 'utf8')
    assert.equal(raw.trim().split('\n').length, 1)
    assert.deepEqual(JSON.parse(raw).changes, JSON.parse(JSON.stringify(second.delta.changes)))
    const invalid = JSON.parse(raw)
    invalid.changes.at(-1).segment.startLine++
    fs.writeFileSync(journal, JSON.stringify(invalid) + '\n')
    assert.equal((await getFile()).annotation.completedCount, first.delta.completedCount, 'reject the entire mismatched batch')
    fs.writeFileSync(journal, raw + '{"generation":')
    const partial = (await getFile()).annotation
    assert.equal(partial.completedCount, second.delta.completedCount)
    assert.equal(partial.complete, false)
    assert.deepEqual(partial.usage, second.delta.usage)
    assert.ok(init.annotation.segments[1].pending, 'initial snapshot stays immutable')
    for (const { index, segment } of [...first.delta.changes, ...second.delta.changes]) {
      assert.deepEqual(partial.segments[index], JSON.parse(JSON.stringify(segment)))
    }
    const completedIds = new Set(calls.flatMap(call => call.ids || []))
    const before = calls.length
    const resumed = await analyze(body)
    assert.equal(resumed.result.annotation.complete, true)
    const deltas = resumed.events.filter(e => e.type === 'batch-delta')
    assert.ok(deltas.length > 1)
    assert.equal(deltas.at(-1).delta.complete, false, 'summary still pending')
    assert.equal(deltas.flatMap(e => e.delta.changes).length, 55 - completedIds.size)
    assert.ok(deltas.every(e => !e.annotation && !e.delta.dependencyFiles && !e.delta.prompt))
    assert.ok(calls.slice(before).flatMap(call => call.ids || []).every(id => !completedIds.has(id)))
    assert.equal(fs.existsSync(journal), false)
    assert.deepEqual((await getFile()).annotation, resumed.result.annotation)
    const usage = await nativeFetch(base + '/api/usage').then(r => r.json())
    assert.equal(usage.totalTokens, calls.length * 15)
    assert.match(usage.entries[0].prompt, /根据已经完成的精读证据/)
    const [, replacement] = await interrupt(1)
    fs.writeFileSync(journal, raw)
    assert.equal((await getFile()).annotation.completedCount, replacement.delta.completedCount, 'ignore other generations')
    const cleared = await nativeFetch(base + '/api/cache/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: root }) })
    assert.deepEqual(await cleared.json(), { removed: 1 })
    assert.equal(fs.existsSync(journal), false)

    await interrupt('last')
    const pendingOverview = (await getFile()).annotation
    assert.equal(pendingOverview.completedCount, 55)
    assert.equal(pendingOverview.complete, false)
    const beforeOverview = calls.length
    const finished = await analyze(body)
    assert.equal(finished.result.annotation.complete, true)
    assert.ok(calls.length > beforeOverview)
    assert.ok(calls.slice(beforeOverview).every(call => !call.ids), 'resume only the overview')
    assert.equal(fs.existsSync(journal), false)
  } else if (scenario === 'identity') {
    const twin = path.join(process.env.HOME, 'second', path.basename(root))
    fs.mkdirSync(twin, { recursive: true })
    const replace = (dir, value) => fs.writeFileSync(path.join(dir, 'main.ts'), `export function scale() { return ${value} }`)
    replace(root, 41)
    replace(twin, 41)
    const post = (route, body) => nativeFetch(base + '/api/' + route, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const version = ({ repoKey, fileHash }) => ({ path: 'main.ts', repoKey, fileHash })
    const first = version(await getFile())
    assert.match(first.repoKey, /^[0-9a-f]{64}$/)
    assert.equal(first.fileHash, hashContent(fs.readFileSync(path.join(root, 'main.ts'), 'utf8')))
    const started = Promise.withResolvers(), resume = Promise.withResolvers()
    holdModel = () => { started.resolve(); return resume.promise }
    const active = analyze({ ...first, mode: 'full', batchDeltas: true })
    await started.promise
    const switched = await post('switch-repo', { path: twin }).then(r => r.json())
    const second = version(await getFile())
    assert.equal(switched.repoKey, second.repoKey)
    assert.notEqual(first.repoKey, second.repoKey)
    assert.equal(first.fileHash, second.fileHash)
    holdModel = undefined
    resume.resolve()
    assert.equal((await active).result.annotation.complete, true)
    assert.deepEqual(await cachedPaths(), [])
    const log = () => fs.readFileSync(path.join(cacheDir, '_usage.jsonl'), 'utf8')
    assert.ok(log().trim().split('\n').every(line => JSON.parse(line).repoKey === first.repoKey))

    async function conflict(identity, message) {
      const before = calls.length, previousLog = log()
      for (const mode of ['overview', 'section', 'full']) {
        const stream = await analyze({ ...identity, mode, targetStartLine: 1, force: mode !== 'full' })
        assert.equal(stream.status, 409)
        assert.match(stream.result.error, message)
        assert.deepEqual(stream.events, [])
      }
      const ask = await post('ask', { ...identity, question: 'explain', startLine: 1, endLine: 1 })
      assert.equal(ask.status, 409)
      assert.match((await ask.json()).error, message)
      assert.equal(calls.length, before)
      assert.equal(log(), previousLog)
    }
    await conflict(first, /项目已切换/)
    await conflict({ ...second, fileHash: undefined }, /版本信息不完整/)
    await conflict({ ...second, repoKey: undefined }, /版本信息不完整/)
    replace(twin, 52)
    await conflict(first, /项目已切换/)
    await conflict(second, /文件内容已变化/)
    const latest = version(await getFile())
    assert.equal(latest.repoKey, second.repoKey)
    assert.notEqual(latest.fileHash, second.fileHash)
    assert.equal((await analyze({ ...latest, mode: 'full' })).result.annotation.complete, true)
    assert.match(calls.filter(call => call.ids).at(-1).body.messages[1].content, /return 52/)
    await conflict(second, /文件内容已变化/)
    await post('switch-repo', { path: root })
    assert.equal((await analyze({ ...first, mode: 'full' })).result.cached, true)
  } else if (scenario === 'snapshot') {
    const other = path.join(process.env.HOME, 'other')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, 'main.ts'), 'export function other() { return "OTHER_REPOSITORY" }')
    const prompts = { ...DEFAULT_PROMPTS, overview: 'PREPARED_PROMPT' }
    writePromptConfig(prompts)
    const prepared = await prepareFileAnalysis({ rootDir: root, defaultModel: 'test', body: { path: 'main.ts' } })
    await nativeFetch(base + '/api/switch-repo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: other }) })
    writePromptConfig({ ...prompts, overview: 'CHANGED_PROMPT' })
    fs.writeFileSync(path.join(root, 'main.ts'), 'export function changed() { return "CHANGED_SOURCE" }')
    const result = await prepared.run()
    assert.ok(!('sourceRoot' in result.annotation))
    assert.match(calls[0].body.messages[0].content, /PREPARED_PROMPT/)
    assert.doesNotMatch(calls[0].body.messages[0].content, /CHANGED_PROMPT/)
    assert.match(calls[0].body.messages[1].content, /work0/)
    assert.doesNotMatch(calls[0].body.messages[1].content, /OTHER_REPOSITORY|CHANGED_SOURCE/)
    const otherResult = await analyze()
    assert.equal(otherResult.result.cached, false)
    assert.ok(!('sourceRoot' in otherResult.result.annotation))
    const roots = fs.readdirSync(cacheDir).filter(name => name.startsWith('_file-'))
      .map(name => JSON.parse(fs.readFileSync(path.join(cacheDir, name), 'utf8')).sourceRoot)
    assert.deepEqual(roots.sort(), [root, other].sort())
  } else throw new Error('Unknown test scenario')
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
