import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runModelTask } from '../server/llm/model-tasks.ts'
import { analyzeFileWithOllama } from '../server/analysis/file-pipeline.ts'
import { askAboutBlockWithOllama } from '../server/analysis/block-question.ts'
import { generateRepoAtlas } from '../server/analysis/repo-guide.ts'
import { requestOllamaChat } from '../server/llm/ollama-client.ts'

const askOptions = { relPath: 'main.ts', code: 'return 2', question: 'why', model: 'test', startLine: 1, endLine: 1 }
const info = { repoName: 'fixture', totalCodeFiles: 1, stack: ['TypeScript'], modules: [],
  entrypoints: [], topHubs: [], moduleEdges: [], allFileSet: new Set(['main.ts']) }
const atlasAnswer = { tagline: '仓库导览', architectureFlow: '输入 → 输出', modules: [], readingPath: [] }
const reply = (content, extra = {}) => new Response(JSON.stringify({ message: { content },
  done_reason: 'stop', prompt_eval_count: 10, eval_count: 5, ...extra }))
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

test('all three task kinds share FIFO scheduling and hold the slot until the response body is consumed', async t => {
  const pending = []
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body))
    const gate = deferred(); pending.push(gate)
    return { ok: true, json: () => gate.promise }
  })
  const ask = askAboutBlockWithOllama(askOptions)
  const atlas = generateRepoAtlas({ staticInfo: info, model: 'test' })
  const file = analyzeFileWithOllama({ relPath: 'main.ts', content: 'export const x = 1', model: 'test', mode: 'overview' })
  await tick()
  assert.equal(calls.length, 1)
  pending[0].resolve({ message: { content: '回答' } })
  await ask; await tick()
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages[0].content, /架构师/)
  pending[1].resolve({ message: { content: JSON.stringify(atlasAnswer) } })
  await atlas; await tick()
  assert.equal(calls.length, 3)
  pending[2].resolve({ message: { content: '{"summary":"导览","flow":"流程"}' } })
  await file
})

test('queued cancellation removes work; failure releases the queue; pre-aborted work never starts', async () => {
  const gate = deferred(), active = runModelTask(() => gate.promise)
  const controller = new AbortController()
  let ran = false
  const queued = runModelTask(async () => { ran = true }, { signal: controller.signal })
  controller.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  await assert.rejects(runModelTask(async () => { ran = true }, { signal: controller.signal }), { name: 'AbortError' })
  const failed = runModelTask(async () => { throw new Error('intentional') })
  const rejected = assert.rejects(failed, /intentional/)
  const next = runModelTask(async () => 42)
  gate.resolve(); await active; await rejected
  assert.equal(await next, 42)
  assert.equal(ran, false)
})

test('repository guide retries malformed/truncated output with bounded attempts and counts all usage', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return reply(JSON.stringify(atlasAnswer), { done_reason: calls === 1 ? 'length' : 'stop' })
  })
  const atlas = await generateRepoAtlas({ staticInfo: info, model: 'test' })
  assert.equal(calls, 2)
  assert.equal(atlas.usage.total, 30)
  t.mock.method(globalThis, 'fetch', async () => { calls++; return reply('broken') })
  await assert.rejects(generateRepoAtlas({ staticInfo: info, model: 'test' }), /仓库导览.*模型 test/)
  assert.equal(calls, 4)
  t.mock.method(globalThis, 'fetch', async () => reply('ok'))
  assert.equal((await askAboutBlockWithOllama(askOptions)).answer, 'ok')
})

test('all task kinds report HTTP/network errors once, preserve cancellation and release the queue', async t => {
  const tasks = [
    () => askAboutBlockWithOllama(askOptions),
    () => generateRepoAtlas({ staticInfo: info, model: 'test' }),
    () => analyzeFileWithOllama({ relPath: 'main.ts', content: 'export const x = 1', model: 'test', mode: 'overview' }),
  ]
  for (const task of tasks) {
    let count = 0
    t.mock.method(globalThis, 'fetch', async () => { count++; return new Response('{"error":"missing model"}', { status: 404 }) })
    await assert.rejects(task(), /ollama pull test/)
    assert.equal(count, 1)
    t.mock.method(globalThis, 'fetch', async () => { count++; throw new TypeError('socket closed') })
    await assert.rejects(task(), /无法连接本地 Ollama/)
    assert.equal(count, 2)
    assert.equal(await runModelTask(async () => 'released'), 'released')
  }
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => {
    controller.abort()
    throw new TypeError('body interrupted')
  } }))
  await assert.rejects(requestOllamaChat({ baseUrl: 'http://test', model: 'test', prompt: '', userContent: '',
    numCtx: 8192, numPredict: 1024, signal: controller.signal }), { name: 'AbortError' })
})

test('empty/truncated answers and malformed transport responses cannot masquerade as success', async t => {
  for (const [content, extra, error] of [['', {}, /空内容/], ['partial', { done_reason: 'length' }, /截断/]]) {
    t.mock.method(globalThis, 'fetch', async () => reply(content, extra))
    await assert.rejects(askAboutBlockWithOllama(askOptions), error)
  }
  for (const response of [new Response('broken'), new Response('{}'), new Response('{"error":"upstream failed"}')]) {
    t.mock.method(globalThis, 'fetch', async () => response)
    await assert.rejects(askAboutBlockWithOllama(askOptions), /响应 JSON|message.content|upstream failed/)
  }
})

test('HTTP disconnect cancels active and queued tasks across every generation endpoint', { timeout: 25000 }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-model-lifecycle-'))
  try {
    execFileSync(process.execPath, ['--import', 'tsx', new URL('./fixtures/model-lifecycle.mjs', import.meta.url).pathname],
      { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 22000 })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('a failed progress callback removes its queued task without blocking the following task', async () => {
  const gate = deferred(), active = runModelTask(() => gate.promise)
  let ran = false
  const queued = runModelTask(async () => { ran = true }, { onQueued: () => { throw new Error('observer failed') } })
  await assert.rejects(queued, /observer failed/)
  const next = runModelTask(async () => 'next')
  gate.resolve(); await active
  assert.equal(await next, 'next')
  assert.equal(ran, false)
})
