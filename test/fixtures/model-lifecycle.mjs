import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'

const root = path.join(process.env.HOME, 'repo')
fs.mkdirSync(root)
fs.writeFileSync(path.join(root, 'main.ts'), 'export function calculate(x: number) { return x * 2 }\n')
const tick = () => new Promise(resolve => setImmediate(resolve))
const until = async (check, message) => {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
const listen = async server => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return 'http://127.0.0.1:' + server.address().port
}
let calls = 0, closed = 0, succeed = false
const upstream = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    calls++
    if (succeed) {
      res.end(JSON.stringify({ message: { content: 'success' }, prompt_eval_count: 1, eval_count: 1 }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.write('{"message":')
    res.on('close', () => { if (!res.writableEnded) closed++ })
  })
})
const upstreamBase = await listen(upstream)
const nativeFetch = globalThis.fetch
// Preserve options.signal when redirecting real HTTP requests to the mock model.
globalThis.fetch = (url, options) => nativeFetch(String(url).endsWith('/api/chat') ? upstreamBase : url, options)
const handler = createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root })
const requests = []
const server = http.createServer((req, res) => {
  const entry = { url: req.url, finished: false }
  requests.push(entry)
  Promise.resolve(handler(req, res)).finally(() => { entry.finished = true })
})
const base = await listen(server)
const controllers = []
const { staticInfo } = await nativeFetch(base + '/api/atlas').then(r => r.json())
function start(endpoint) {
  const controller = new AbortController(); controllers.push(controller)
  const before = requests.length
  const done = nativeFetch(base + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: controller.signal, body: JSON.stringify({ path: endpoint === '/api/module-guide' ? staticInfo.coreModules[0].path : 'main.ts',
      repoHash: staticInfo.repoHash, provider: 'test', force: true,
      mode: 'overview', question: 'why', startLine: 1, endLine: 1 }),
  }).catch(error => { assert.equal(error.name, 'AbortError'); return null })
  return { controller, done, before }
}
async function observed(request) {
  await until(() => requests.length > request.before, 'HTTP request not received')
  await tick(); await tick()
}
async function cancelled(request) {
  request.controller.abort()
  await request.done
  await until(() => requests[request.before]?.finished, 'HTTP handler did not settle after cancellation')
}
try {
  const endpoints = ['/api/ask', '/api/atlas', '/api/module-guide', '/api/analyze', '/api/analyze-stream']
  for (const endpoint of endpoints) {
    const beforeCalls = calls, beforeClosed = closed
    const active = start(endpoint)
    await observed(active)
    if (endpoint.endsWith('stream')) await (await active.done).body.getReader().read()
    await until(() => calls === beforeCalls + 1, endpoint + ' did not reach model')
    if (endpoint !== '/api/ask') {
      const busy = await nativeFetch(base + '/api/cache/clear', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootDir: root }) })
      assert.equal(busy.status, 409)
    }
    await cancelled(active)
    await until(() => closed === beforeClosed + 1, endpoint + ' left model generating')
    assert.equal(calls, beforeCalls + 1, 'Cancellation must not retry')
  }
  assert.equal(fs.readdirSync(path.join(process.env.HOME, '.code-lens-cache')).some(name =>
    name.startsWith('_atlas-') || name.startsWith('_module-') || name.endsWith('-test.json') || name === '_usage.jsonl'), false,
    'Cancelled tasks must not save results or usage as completed work')

  // Cancel each kind while another request holds the single shared model slot.
  for (const endpoint of endpoints) {
    const beforeCalls = calls, beforeClosed = closed
    const active = start('/api/ask'); await observed(active)
    await until(() => calls === beforeCalls + 1, 'Holding task did not start')
    const queued = start(endpoint); await observed(queued)
    const probe = start('/api/analyze-stream')
    const response = await probe.done, reader = response.body.getReader()
    let frames = ''
    while (!frames.includes('"queued"')) {
      const { value, done } = await reader.read()
      assert.equal(done, false)
      frames += new TextDecoder().decode(value)
    }
    const position = frames.match(/"type":"queued","position":(\d+)/)?.[1]
    assert.equal(Number(position), 2, endpoint + ' bypassed shared queue')
    await cancelled(queued)
    await cancelled(probe)
    await cancelled(active)
    await until(() => closed === beforeClosed + 1, 'Holding task did not cancel')
    assert.equal(calls, beforeCalls + 1, 'Cancelled queued task reached model')
  }
  succeed = true
  const next = start('/api/ask')
  const response = await next.done
  assert.equal(response.status, 200)
  assert.equal((await response.json()).answer, 'success', 'Queue stuck after cancellations')
} finally {
  controllers.forEach(controller => controller.abort())
  server.closeAllConnections(); upstream.closeAllConnections()
  await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))])
}
