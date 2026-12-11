import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'
import { prepareFileAnalysis } from '../../server/analysis/file-service.ts'
import { writePromptConfig, DEFAULT_PROMPTS } from '../../server/analysis/prompts.ts'

const root = path.join(process.env.HOME, 'repo')
fs.mkdirSync(root)
const source = Array.from({ length: 14 }, (_, i) => `export function work${i}(x: number) {\n if (x < 0) return 0\n return x + ${i}\n}`).join('\n\n')
fs.writeFileSync(path.join(root, 'main.ts'), source)
const nativeFetch = globalThis.fetch, calls = []
let failure = false
// Only the model is mocked; both transports use real HTTP and isolated disk caches.
globalThis.fetch = async (url, options) => {
  if (!String(url).endsWith('/api/chat')) return nativeFetch(url, options)
  options.signal?.throwIfAborted()
  const body = JSON.parse(options.body)
  const ids = body.messages[1].content.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
  calls.push({ body, ids })
  if (failure) return new Response('model unavailable', { status: 503 })
  const parsed = ids ? { blocks: ids.map(id => ({ id, title: `标题 ${id}`, role: `返回计算结果 ${id}`,
    importance: 'normal', category: 'core', why: '', keyLines: [], pitfalls: [] })) }
    : { summary: '处理输入', flow: '输入 → 判断 → 返回' }
  return new Response(JSON.stringify({ message: { content: JSON.stringify(parsed) },
    prompt_eval_count: 10, eval_count: 5, done_reason: 'stop' }))
}
const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
async function analyze(stream, body = { path: 'main.ts' }) {
  const response = await nativeFetch(base + (stream ? '/api/analyze-stream' : '/api/analyze'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return { status: response.status, result: await response.json(), events: [] }
  }
  const events = (await response.text()).trim().split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.slice(6)))
  const last = events.at(-1)
  return { status: response.status, result: last.type === 'done' ? { cached: last.cached, annotation: last.annotation } : last, events }
}
const getFile = () => nativeFetch(base + '/api/file?path=main.ts&provider=test').then(r => r.json())
try {
  const scenario = process.argv[2]
  if (scenario === 'validation') {
    fs.mkdirSync(path.join(root, 'folder'))
    fs.writeFileSync(path.join(root, 'huge.ts'), 'a'.repeat(512 * 1024 + 1))
    for (const [body, status] of [
      [null, 400], [[], 400], [{ path: 'main.ts', mode: 'invalid' }, 400],
      [{ path: 'main.ts', mode: 'section', targetStartLine: 0 }, 400],
      [{ path: 'main.ts', mode: 'section', targetStartLine: 1.5 }, 400],
      [{ path: '../outside.ts' }, 404], [{ path: 'missing.ts' }, 404], [{ path: 'folder' }, 404], [{ path: 'huge.ts' }, 413],
    ]) {
      const ordinary = await analyze(false, body), stream = await analyze(true, body)
      assert.equal(ordinary.status, status)
      assert.equal(stream.status, status)
      assert.deepEqual(ordinary.result, stream.result)
      assert.equal(stream.events.length, 0, 'Validation must happen before SSE headers')
    }
    assert.equal(calls.length, 0)
    failure = true
    const ordinary = await analyze(false), stream = await analyze(true)
    assert.equal(ordinary.status, 500)
    assert.equal(stream.result.type, 'error')
    assert.equal(ordinary.result.error, stream.result.error)
    assert.equal(calls.length, 2, 'Transport failures must not retry')
  } else if (scenario === 'cache') {
    // Omitted mode/provider default identically on both transports.
    const guide = await analyze(false)
    assert.equal(guide.result.annotation.overviewKind, 'quick')
    const count = calls.length
    assert.equal(count, 1)
    const cached = await analyze(true)
    assert.equal(cached.result.cached, true)
    assert.deepEqual(cached.result.annotation, guide.result.annotation)
    assert.deepEqual(cached.events.map(event => event.type), ['done'])
    assert.equal(calls.length, count)
    const forced = await analyze(true, { path: 'main.ts', force: true })
    assert.equal(forced.result.cached, false)
    assert.equal(calls.length, count + 1)
    assert.deepEqual((await analyze(false)).result.annotation, forced.result.annotation)

    const target = guide.result.annotation.segments.find(segment => segment.pending)
    const sectionBody = { path: 'main.ts', mode: 'section', targetStartLine: target.startLine }
    const section = await analyze(false, sectionBody)
    const sectionCount = calls.length
    assert.equal(section.result.annotation.segments.find(s => s.startLine === target.startLine).pending, undefined)
    assert.equal((await analyze(true, sectionBody)).result.cached, true)
    assert.equal(calls.length, sectionCount)
    const forcedSection = await analyze(true, { ...sectionBody, force: true })
    assert.equal(calls.length, sectionCount + 1)
    assert.equal(forcedSection.result.cached, false)
    assert.equal(forcedSection.result.annotation.completedCount, 1)
    assert.equal((await analyze(false, sectionBody)).result.cached, true)

    const full = await analyze(false, { path: 'main.ts', mode: 'full' })
    assert.equal(full.result.annotation.complete, true)
    assert.equal(full.result.annotation.overviewKind, 'full')
    const fullCount = calls.length
    assert.deepEqual((await analyze(true, { path: 'main.ts', mode: 'full' })).result.annotation, full.result.annotation)
    assert.equal(calls.length, fullCount)
    const forcedFull = await analyze(true, { path: 'main.ts', mode: 'full', force: true })
    assert.equal(forcedFull.result.cached, false)
    assert.ok(calls.length > fullCount)
    assert.equal((await analyze(false, { path: 'main.ts', mode: 'full' })).result.cached, true)
    assert.deepEqual((await getFile()).annotation, forcedFull.result.annotation)
    const usage = await nativeFetch(base + '/api/usage').then(r => r.json())
    assert.equal(usage.totalTokens, calls.length * 15, 'Cache hits and cumulative checkpoints must not double-count usage')
    // Reuse across transports must still invalidate changed source.
    fs.appendFileSync(path.join(root, 'main.ts'), '\nexport function added(x: number) { return x * 100 }\n')
    assert.equal((await getFile()).cached, false)
    assert.equal((await analyze(true)).result.cached, false)
  } else if (scenario === 'resume') {
    const controller = new AbortController()
    const job = await prepareFileAnalysis({ rootDir: root, defaultModel: 'test', body: { path: 'main.ts', mode: 'full' }, signal: controller.signal })
    await assert.rejects(job.run(event => { if (event.type === 'batch') controller.abort() }), { name: 'AbortError' })
    const saved = (await getFile()).annotation
    assert.ok(saved.completedCount > 0 && saved.completedCount < 14)
    const completedIds = new Set(calls.flatMap(call => call.ids || []))
    const before = calls.length
    const resumed = await analyze(true, { path: 'main.ts', mode: 'full' })
    assert.equal(resumed.result.annotation.complete, true)
    assert.equal(resumed.result.annotation.completedCount, 14)
    assert.ok(calls.slice(before).flatMap(call => call.ids || []).every(id => !completedIds.has(id)))
    const after = calls.length
    assert.deepEqual((await analyze(false, { path: 'main.ts', mode: 'full' })).result.annotation, resumed.result.annotation)
    assert.equal(calls.length, after)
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
    assert.equal(result.annotation.sourceRoot, root)
    assert.match(calls[0].body.messages[0].content, /PREPARED_PROMPT/)
    assert.doesNotMatch(calls[0].body.messages[0].content, /CHANGED_PROMPT/)
    assert.match(calls[0].body.messages[1].content, /work0/)
    assert.doesNotMatch(calls[0].body.messages[1].content, /OTHER_REPOSITORY|CHANGED_SOURCE/)
    const otherResult = await analyze(false)
    assert.equal(otherResult.result.cached, false)
    assert.equal(otherResult.result.annotation.sourceRoot, other)
  } else throw new Error('Unknown test scenario')
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
