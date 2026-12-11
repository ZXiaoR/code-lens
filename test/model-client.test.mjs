import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeFileStream, askAboutBlock, generateAtlas } from '../web/src/api/client.ts'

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
  await generateAtlas('test', true, controller.signal)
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
  assert.equal(calls, 2)
})
