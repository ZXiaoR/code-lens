import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('disconnect cancels upstream generation, removes queued work, and releases the file queue', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-cancel-'))
  try {
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import fs from 'node:fs'
      import path from 'node:path'
      import http from 'node:http'
      import { createRequestHandler } from ${JSON.stringify(new URL('../server/http/router.ts', import.meta.url).href)}
      const root = path.join(process.env.HOME, 'repo')
      fs.mkdirSync(root)
      fs.writeFileSync(path.join(root, 'main.ts'), 'export function calculate(x: number) { return x * 2 }\\n')
      let calls = 0
      let closed = 0
      const upstream = http.createServer((req, res) => {
        req.resume()
        req.on('end', () => {
          calls++
          // Abort while reading the response body, not merely before fetch resolves.
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.write('{"message":')
          res.on('close', () => { if (!res.writableEnded) closed++ })
        })
      })
      await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
      const nativeFetch = globalThis.fetch
      globalThis.fetch = (url, options) => nativeFetch(String(url).endsWith('/api/chat')
        ? 'http://127.0.0.1:' + upstream.address().port : url, options)
      const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
      const base = 'http://127.0.0.1:' + server.address().port
      const waitFor = async (predicate) => {
        const until = Date.now() + 2500
        while (!predicate()) {
          if (Date.now() > until) throw new Error('cancellation did not propagate')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }
      const controllers = []
      const start = async () => {
        const controller = new AbortController()
        controllers.push(controller)
        const response = await nativeFetch(base + '/api/analyze-stream', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ path: 'main.ts', provider: 'test', mode: 'full', force: true }),
        })
        return { controller, reader: response.body.getReader() }
      }
      try {
        const active = await start()
        await active.reader.read()
        await waitFor(() => calls === 1)
        const queued = await start()
        let frames = ''
        while (!frames.includes('queued')) {
          const chunk = await queued.reader.read()
          frames += new TextDecoder().decode(chunk.value)
        }
        queued.controller.abort()
        // Wait until the server has observed the queued disconnect before
        // releasing the active request, so this isn't a scheduling race.
        await new Promise(resolve => setTimeout(resolve, 40))
        active.controller.abort()
        await waitFor(() => closed === 1)
        await new Promise(resolve => setTimeout(resolve, 40))
        assert.equal(calls, 1, 'cancelled queued analysis must never reach the model')
        const file = await nativeFetch(base + '/api/file?path=main.ts&provider=test').then(res => res.json())
        assert.equal(file.cached, false, 'cancelled work must not create a successful cache entry')
        const next = await start()
        await next.reader.read()
        await waitFor(() => calls === 2)
        next.controller.abort()
        await waitFor(() => closed === 2)
        assert.equal(calls, 2, 'aborted generation must not retry or start a summary')
      } finally {
        controllers.forEach(controller => controller.abort())
        server.closeAllConnections(); upstream.closeAllConnections()
        await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))])
      }
    `], { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 15000 })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})
