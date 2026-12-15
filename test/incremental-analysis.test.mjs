import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runModelTask } from '../server/llm/model-tasks.ts'
import { analyzeFileWithOllama } from '../server/analysis/file-pipeline.ts'
import { buildQuickGuideContext } from '../server/analysis/context.ts'
import { estimateTokens } from '../server/llm/budget.ts'
import { buildFileSkeleton, chunkSourceIntoBlocks } from '../server/code/chunker.ts'

const source = Array.from({ length: 14 }, (_, i) => `export function work${i}(x: number) {\n if (x < 0) return 0\n return x + ${i}\n}`).join('\n\n')
const response = (parsed) => new Response(JSON.stringify({ message: { content: JSON.stringify(parsed) },
  prompt_eval_count: 10, eval_count: 20, done_reason: 'stop' }))
function mockModel(t, visit = () => {}) {
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    const user = body.messages[1].content
    const ids = user.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
    visit({ body, user, ids })
    return response(ids ? { blocks: ids.map((id) => ({ id, title: `标题 ${id}`, role: `输入非负时增加 ${id}`,
      importance: 'normal', category: 'core', why: '', keyLines: [], pitfalls: [] })) }
      : { summary: '处理输入值的函数集合', flow: '输入 → 判断 → 返回计算结果' })
  })
}

test('quick guide makes one bounded request without interpreting every chapter', async (t) => {
  const calls = []
  mockModel(t, (call) => calls.push(call))
  const checkpoints = []
  const result = await analyzeFileWithOllama({ relPath: 'large.ts', content: source,
    model: 'test', mode: 'overview', onCheckpoint: (value) => checkpoints.push(value) })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].ids, undefined)
  assert.equal(calls[0].body.options.num_predict, 768)
  assert.equal(result.overviewKind, 'quick')
  assert.equal(result.complete, false)
  assert.equal(result.completedCount, 0)
  assert.equal(result.segments.filter((segment) => segment.pending).length, 14)
  assert.ok(result.guideEvidence.length <= 3)
  assert.equal(checkpoints.length, 1)
})

test('section analysis touches only its target and retains the guide and completed notes', async (t) => {
  const calls = []
  mockModel(t, (call) => calls.push(call))
  const guide = await analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test', mode: 'overview' })
  const target = guide.segments[5]
  calls.length = 0
  const first = await analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test',
    mode: 'section', targetStartLine: target.startLine, loadCheckpoint: () => guide })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].ids, [6])
  assert.equal(first.summary, guide.summary)
  assert.equal(first.completedCount, 1)
  assert.ok(!first.segments[5].pending)
  assert.equal(first.segments.filter((segment) => segment.pending).length, 13)
  calls.length = 0
  const next = await analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test',
    mode: 'section', targetStartLine: guide.segments[9].startLine, loadCheckpoint: () => first })
  assert.deepEqual(calls[0].ids, [10])
  assert.equal(next.completedCount, 2)
  assert.deepEqual(next.segments[5], first.segments[5])
  calls.length = 0
  await analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test',
    mode: 'section', targetStartLine: target.startLine, loadCheckpoint: () => next })
  assert.equal(calls.length, 0, 'completed sections are reused')
})

test('batch checkpoints survive cancellation and a full resume skips completed IDs', async (t) => {
  const controller = new AbortController()
  const visited = []
  mockModel(t, ({ ids }) => { if (ids) visited.push(...ids) })
  let saved
  await assert.rejects(analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test',
    signal: controller.signal, mode: 'full', onCheckpoint: (value) => {
      saved = structuredClone(value)
      controller.abort()
    } }), { name: 'AbortError' })
  assert.ok(saved.completedCount > 0 && saved.completedCount < 14)
  const completed = new Set(visited)
  visited.length = 0
  const result = await analyzeFileWithOllama({ relPath: 'large.ts', content: source, model: 'test',
    mode: 'full', loadCheckpoint: () => saved, onCheckpoint: (value) => { saved = structuredClone(value) } })
  assert.ok(visited.every((id) => !completed.has(id)))
  assert.equal(visited.length + completed.size, 14)
  assert.equal(result.complete, true)
  assert.equal(result.overviewKind, 'full')
  assert.equal(result.completedCount, 14)
})

test('quick guide includes complete sample implementations and stays bounded for huge files', () => {
  const content = `const HUGE = ${JSON.stringify('noise '.repeat(20000))}\n${source}`
  const blocks = chunkSourceIntoBlocks(content.split('\n'), 'large.ts')
  const guide = buildQuickGuideContext('large.ts', blocks, '快速导览')
  assert.ok(estimateTokens(guide.userContent) < 4500)
  assert.doesNotMatch(guide.userContent, /noise noise/)
  assert.ok(guide.evidence.length > 0)
  for (const item of guide.evidence) {
    const block = blocks.find((block) => block.startLine === item.startLine)
    for (const line of block.code.split('\n').filter((line) => line.trim())) assert.ok(guide.userContent.includes(line))
  }
})

test('HTTP defaults to guide, persists partial sections, and resumes after server restart', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-resume-'))
  try {
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import fs from 'node:fs'
      import path from 'node:path'
      import http from 'node:http'
      import { createRequestHandler } from ${JSON.stringify(new URL('../server/http/router.ts', import.meta.url).href)}
      const root = path.join(process.env.HOME, 'repo'); fs.mkdirSync(root)
      fs.writeFileSync(path.join(root, 'main.ts'), ${JSON.stringify(source)})
      const originalFetch = globalThis.fetch
      const calls = []
      globalThis.fetch = async (url, init) => {
        if (!String(url).endsWith('/api/chat')) return originalFetch(url, init)
        const body = JSON.parse(init.body)
        const ids = body.messages[1].content.match(/仅输出区块 id 为 \\[([\\d, ]+)\\]/)?.[1].split(',').map(Number)
        calls.push(ids || 'guide')
        const parsed = ids ? { blocks: ids.map(id => ({ id, title: '处理', role: '处理非负输入',
          importance: 'normal', category: 'core', why: '', keyLines: [], pitfalls: [] })) }
          : { summary: '函数集合', flow: '输入 → 判断 → 返回' }
        return new Response(JSON.stringify({ message: { content: JSON.stringify(parsed) }, prompt_eval_count: 10, eval_count: 20 }))
      }
      const startServer = async () => {
        const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        return server
      }
      let server = await startServer()
      let base = 'http://127.0.0.1:' + server.address().port
      const analyze = async (options = {}) => {
        const res = await originalFetch(base + '/api/analyze-stream', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'main.ts', provider: 'test', ...options }) })
        return (await res.text()).trim().split('\\n\\n').map(frame => JSON.parse(frame.slice(6))).at(-1)
      }
      try {
        const guide = await analyze()
        assert.equal(calls.length, 1)
        assert.equal(guide.annotation.complete, false)
        const line = guide.annotation.segments[2].startLine
        const section = await analyze({ mode: 'section', targetStartLine: line })
        assert.equal(section.annotation.completedCount, 1)
        assert.equal(calls.length, 2)
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
        server = await startServer(); base = 'http://127.0.0.1:' + server.address().port
        const file = await originalFetch(base + '/api/file?path=main.ts&provider=test').then(res => res.json())
        assert.equal(file.annotation.completedCount, 1)
        const uncached = await originalFetch(base + '/api/file?path=main.ts&provider=other-model').then(res => res.json())
        assert.equal(uncached.cached, false)
        assert.equal(uncached.annotation, null)
        assert.equal(uncached.skeleton.totalCount, 14)
        assert.equal(uncached.skeleton.segments.length, 14)
        assert.equal((await analyze({ mode: 'section', targetStartLine: line })).cached, true)
        assert.equal(calls.length, 2)
        const full = await analyze({ mode: 'full' })
        assert.equal(full.annotation.completedCount, 14)
        assert.equal(full.annotation.complete, true)
        assert.ok(calls.slice(2).filter(Array.isArray).every(ids => !ids.includes(3)))
        const invalid = await originalFetch(base + '/api/analyze-stream', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'main.ts', mode: 'section', targetStartLine: -1 }) })
        assert.equal(invalid.status, 400)
      } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
    `], { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 20000 })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('completing the last section synthesizes full overview, and force works per-section and full-file', async (t) => {
  const smallSource = [
    'function internalHelper(x: number) { if (x < 0) return -x; return x + 1 }',
    'export default function CoreScreen(x: number) { if (x === 0) return 1; return internalHelper(x) * 2 }',
  ].join('\n\n')
  const skeleton = buildFileSkeleton(smallSource, 'screen.ts')
  assert.equal(skeleton.totalCount, 2)

  const blocks = chunkSourceIntoBlocks(smallSource.split('\n'), 'screen.ts')
  const guide = buildQuickGuideContext('screen.ts', blocks, '导览')
  assert.equal(guide.evidence[0].symbol, 'CoreScreen')

  const calls = []
  mockModel(t, (call) => calls.push(call))
  const s1 = await analyzeFileWithOllama({
    relPath: 'screen.ts', content: smallSource, model: 'test',
    mode: 'section', targetStartLine: skeleton.segments[0].startLine,
  })
  assert.equal(s1.complete, false)
  assert.equal(s1.summary, '')
  assert.equal(calls.length, 1)

  calls.length = 0
  const s2 = await analyzeFileWithOllama({
    relPath: 'screen.ts', content: smallSource, model: 'test',
    mode: 'section', targetStartLine: skeleton.segments[1].startLine, loadCheckpoint: () => s1,
  })
  assert.equal(s2.complete, true)
  assert.equal(s2.overviewKind, 'full')
  assert.ok(s2.summary.length > 0)
  assert.equal(calls.length, 2, '1 block call + 1 full overview synthesis call')

  calls.length = 0
  const forcedSection = await analyzeFileWithOllama({
    relPath: 'screen.ts', content: smallSource, model: 'test',
    mode: 'section', force: true, targetStartLine: skeleton.segments[0].startLine, loadCheckpoint: () => s2,
  })
  assert.equal(calls.length, 1, 'force on single section re-runs only that section')
  assert.equal(forcedSection.complete, true)
  assert.equal(forcedSection.overviewKind, 'full')

  calls.length = 0
  await analyzeFileWithOllama({
    relPath: 'screen.ts', content: smallSource, model: 'test',
    mode: 'full', force: true, loadCheckpoint: () => forcedSection,
  })
  assert.ok(calls.some((c) => Array.isArray(c.ids) && c.ids.length === 2), 'full force re-runs all blocks')
})

test('guide evidence depends on declaration structure even when business names change', () => {
  const examples = ['run', 'initialize', 'handleInput', 'plain'].map(name => [
    'function first() {}', 'export function second() {}', 'function third() {}', 'function ' + name + '() {}',
  ])
  const commented = ['function first() {}', '/** public surface */', 'export default function second() {}']
  const guide = buildQuickGuideContext('commented.ts', chunkSourceIntoBlocks(commented, 'commented.ts'), '导览')
  assert.equal(guide.evidence[0].symbol, 'second')
  for (const lines of examples) {
    const guide = buildQuickGuideContext('sample.ts', chunkSourceIntoBlocks(lines, 'sample.ts'), '导览')
    assert.deepEqual(guide.evidence.map(item => item.startLine), [2, 1, 3])
  }
})

test('an invalidated checkpoint cannot restore stale segments while a request is queued', async t => {
  const calls = []
  mockModel(t, call => calls.push(call))
  const options = { relPath: 'entry.ts', content: source, model: 'test', mode: 'section', targetStartLine: 1 }
  let saved = await analyzeFileWithOllama(options)
  assert.equal(saved.completedCount, 1)
  calls.length = 0
  let release
  const blocker = runModelTask(() => new Promise(resolve => { release = resolve }))
  const result = await analyzeFileWithOllama({
    ...options, loadCheckpoint: () => saved,
    onProgress(event) {
      if (event.type === 'queued') { saved = null; release() }
    },
  })
  await blocker
  assert.equal(saved, null)
  assert.equal(result.completedCount, 1)
  assert.deepEqual(calls.map(c => c.ids), [[1]])
})
