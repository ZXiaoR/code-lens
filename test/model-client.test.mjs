import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeFileStream, askAboutBlock } from '../web/src/api/client.ts'

const frame = event => `data: ${JSON.stringify(event)}\n\n`
test('frontend refuses incomplete streams, reports server errors, and accepts completed streams', async t => {
  const events = []
  t.mock.method(globalThis, 'fetch', async () => new Response(frame({ type: 'queued', position: 1 })))
  await assert.rejects(analyzeFileStream('main.ts', 'test', false, { onEvent: e => events.push(e) }), /连接已中断/)
  assert.equal(events[0].type, 'queued')
  t.mock.method(globalThis, 'fetch', async () => new Response(frame({ type: 'error', error: 'model unavailable' })))
  await assert.rejects(analyzeFileStream('main.ts', 'test', false, { onEvent() {} }), /model unavailable/)
  t.mock.method(globalThis, 'fetch', async () => new Response(frame({ type: 'done', cached: false, annotation: {} })))
  await analyzeFileStream('main.ts', 'test', false, { onEvent() {} })
})

test('frontend passes AbortSignal for every task kind and stops reading failed streams', async t => {
  const controller = new AbortController()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls++
    assert.equal(options.signal, controller.signal)
    return new Response('{}')
  })
  await askAboutBlock({ path: 'main.ts' }, controller.signal)
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.signal, controller.signal)
    return new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode(frame({ type: 'error', error: 'failed' }))) },
      cancel() { cancelled = true },
    }))
  })
  await assert.rejects(analyzeFileStream('main.ts', 'test', false, { signal: controller.signal, onEvent() {} }), /failed/)
  assert.equal(cancelled, true)
  assert.equal(calls, 1)
})

test('a refreshed section removes the previous summary from streamed progress before synthesis', async t => {
  const original = { startLine: 1, endLine: 2, note: 'before' }
  const annotation = { summary: 'old', flow: 'old flow', overviewKind: 'full', complete: true, segments: [original] }
  const change = { index: 0, segment: { ...original, note: 'after' } }
  const events = [
    { type: 'init', annotation, totalBatches: 1 },
    { type: 'batch-delta', batchIndex: 1, totalBatches: 1, delta: { changes: [change], complete: false, resetOverview: true } },
    { type: 'done', cached: false, annotation: { ...annotation, summary: 'new', segments: [change.segment] } },
  ]
  t.mock.method(globalThis, 'fetch', async () => new Response(events.map(frame).join('')))
  const received = []
  await analyzeFileStream('file.ts', 'mock', true, { mode: 'section', targetStartLine: 1, onEvent: e => received.push(e.annotation) })
  assert.deepEqual(received.map(a => a.summary), ['old', '', 'new'])
  assert.equal(received[1].flow, '')
  assert.equal(received[1].overviewKind, undefined)
  assert.equal(received[1].complete, false)
  assert.equal(received[1].segments[0].note, 'after')
})
