import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseCliOptions } from '../cli/options.ts'

const checkout = fileURLToPath(new URL('../', import.meta.url))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, message, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await delay(40)
  }
  throw new Error(message)
}
async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}
async function freePort() {
  const server = net.createServer()
  const port = await listen(server)
  await new Promise((resolve) => server.close(resolve))
  return port
}
async function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}
function fixture() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-dev-')))
  const app = path.join(home, 'tool with spaces')
  const repo = path.join(home, 'repo with spaces $literal')
  fs.mkdirSync(app); fs.mkdirSync(repo)
  for (const dir of ['bin', 'cli', 'server', 'dev', 'shared', 'dist']) fs.cpSync(path.join(checkout, dir), path.join(app, dir), { recursive: true })
  fs.copyFileSync(path.join(checkout, 'package.json'), path.join(app, 'package.json'))
  fs.copyFileSync(path.join(checkout, 'tsconfig.server.json'), path.join(app, 'tsconfig.server.json'))
  fs.symlinkSync(path.join(checkout, 'node_modules'), path.join(app, 'node_modules'), 'junction')
  fs.mkdirSync(path.join(app, 'web', 'src'), { recursive: true })
  fs.mkdirSync(path.join(app, 'web', 'dist'))
  for (const name of ['package.json', 'vite.config.ts']) fs.copyFileSync(path.join(checkout, 'web', name), path.join(app, 'web', name))
  // Vite replaces node_modules/.vite/deps during optimization. Sharing the
  // directory invalidates lazy chunks in a running development checkout.
  const modules = path.join(app, 'web', 'node_modules')
  fs.mkdirSync(modules)
  for (const name of ['.bin', 'vite', '@vitejs', 'react', 'react-dom']) {
    fs.symlinkSync(path.join(checkout, 'web', 'node_modules', name), path.join(modules, name), 'junction')
  }
  fs.writeFileSync(path.join(app, 'web', 'index.html'), '<div id="root">DEV_HTML</div><script type="module" src="/src/main.js"></script>')
  fs.writeFileSync(path.join(app, 'web', 'src', 'main.js'), "if (import.meta.hot) import.meta.hot.accept();\ndocument.querySelector('#root').textContent = 'DEV_MARKER_ONE'\n")
  fs.writeFileSync(path.join(app, 'web', 'dist', 'index.html'), 'PRODUCTION_DIST_MARKER')
  fs.writeFileSync(path.join(repo, 'main.ts'), 'export function calculate(x: number) { return x * 2 }\n')
  return { home, app, repo }
}
function run(f, args, cwd = f.repo, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(f.app, 'bin', 'code-lens.mjs'), ...args], {
    cwd, env: { ...process.env, HOME: f.home, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const done = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })))
  return { child, done, logs: () => logs }
}
async function stop(process) {
  if (process.child.exitCode === null) process.child.kill('SIGINT')
  let timer
  try {
    return await Promise.race([process.done, new Promise((_, reject) => {
      timer = setTimeout(() => { process.child.kill('SIGKILL'); reject(new Error(process.logs())) }, 7000)
    })])
  } finally { clearTimeout(timer) }
}

test('CLI retains production defaults and resolves dev paths and ports independently of tool checkout', () => {
  const options = { cwd: '/tmp/a repo', env: { OLLAMA_MODEL: 'configured' } }
  assert.deepEqual(parseCliOptions([], options), { mode: 'production', help: false,
    model: 'configured', port: 4173, webPort: 5173, rootDir: '/tmp/a repo' })
  const dev = parseCliOptions(['dev', '../another repo', '--port', '4111', '--web-port', '5111', '--model', 'explicit'], options)
  assert.equal(dev.rootDir, '/tmp/another repo')
  assert.equal(dev.mode, 'dev'); assert.equal(dev.model, 'explicit')
  assert.equal(dev.port, 4111); assert.equal(dev.webPort, 5111)
  assert.equal(parseCliOptions(['./dev'], options).mode, 'production')
  const api = parseCliOptions(['--dev-server'], { cwd: '/tool', env: { CODE_LENS_DEV_ROOT: '/target', CODE_LENS_DEV_PORT: '4222' } })
  assert.equal(api.rootDir, '/target'); assert.equal(api.port, 4222)
  assert.throws(() => parseCliOptions(['dev', '--port', '5173']), /必须不同/)
  assert.throws(() => parseCliOptions(['--port', '0']), /1–65535/)
  assert.throws(() => parseCliOptions(['--model']), /缺少参数/)
})

test('development runs TypeScript without dist, sends HMR, restarts API, cancels generation and cleans up both processes', { timeout: 45000 }, async () => {
  const f = fixture()
  fs.rmSync(path.join(f.app, 'dist'), { recursive: true })
  const apiPort = await freePort(), webPort = await freePort()
  let activeRequest = false, cancelled = false
  const ollama = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'test' }] })); return }
      activeRequest = true
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{"message":')
      res.once('close', () => { cancelled = true })
    })
  })
  const ollamaPort = await listen(ollama)
  const process = run(f, ['dev', '--port', String(apiPort), '--web-port', String(webPort), '--model', 'test'], f.repo,
    { OLLAMA_HOST: `http://127.0.0.1:${ollamaPort}` })
  let socket
  const requestController = new AbortController()
  try {
    const web = `http://127.0.0.1:${webPort}`
    await until(() => portOpen(webPort), 'Vite did not start: ' + process.logs())
    await until(() => portOpen(apiPort), 'API did not start: ' + process.logs())
    const meta = await fetch(web + '/api/meta').then((res) => res.json())
    assert.equal(meta.rootDir, f.repo); assert.equal(meta.defaultProvider, 'test')
    const html = await fetch(web).then((res) => res.text())
    assert.match(html, /DEV_HTML/); assert.match(html, /@vite\/client/)
    assert.doesNotMatch(html, /PRODUCTION_DIST_MARKER/)
    await fetch(web + '/src/main.js')
    const cache = path.join(f.app, 'web', 'node_modules', '.vite', 'deps')
    await until(() => fs.existsSync(path.join(cache, '_metadata.json')), 'Vite did not populate the fixture cache')
    assert.ok(fs.realpathSync(cache).startsWith(f.home + path.sep), 'Vite cache must stay inside the fixture')
    const client = await fetch(web + '/@vite/client').then((res) => res.text())
    const token = client.match(/const wsToken = "([^"]+)"/)?.[1]
    assert.ok(token, 'Vite HMR token missing')
    socket = new WebSocket(`ws://127.0.0.1:${webPort}/?token=${token}`, 'vite-hmr')
    const updates = []
    socket.addEventListener('message', (event) => updates.push(JSON.parse(event.data)))
    await until(() => updates.some((item) => item.type === 'connected'), 'HMR did not connect')
    const main = path.join(f.app, 'web', 'src', 'main.js')
    fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace('DEV_MARKER_ONE', 'DEV_MARKER_TWO'))
    await until(() => updates.some((item) => item.type === 'update'), 'Frontend edit did not send HMR')
    assert.match(await fetch(web + '/src/main.js').then((res) => res.text()), /DEV_MARKER_TWO/)
    const stream = await fetch(web + '/api/analyze-stream', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, signal: requestController.signal,
      body: JSON.stringify({ path: 'main.ts', provider: 'test', mode: 'full' }) })
    const reader = stream.body.getReader(); await reader.read()
    await until(() => activeRequest, 'Model request did not start')
    const starts = () => (process.logs().match(/API \(development\) at/g) || []).length
    const before = starts()
    fs.appendFileSync(path.join(f.app, 'server', 'http', 'router.ts'), "\nconst watchMarker: string = 'TypeScript reload'\n")
    await until(() => starts() > before, 'Backend did not restart: ' + process.logs())
    await until(() => cancelled, 'Backend reload did not cancel inference')
    assert.equal(fs.existsSync(path.join(f.app, 'dist')), false, 'Dev must not require or emit compiled output')
    assert.ok(ollama.listening, 'Independent Ollama must survive backend restart')
    assert.equal((await fetch(web + '/api/meta').then((res) => res.json())).rootDir, f.repo)
    requestController.abort(); socket.close()
    const exit = await stop(process)
    assert.equal(exit.code, 0, process.logs())
    await until(async () => !(await portOpen(apiPort)) && !(await portOpen(webPort)), 'Development ports leaked after Ctrl+C')
  } finally {
    requestController.abort(); socket?.close()
    await stop(process)
    ollama.closeAllConnections(); await new Promise((resolve) => ollama.close(resolve))
    fs.rmSync(f.home, { recursive: true, force: true })
  }
})

test('dev rejects occupied ports without killing existing listeners or starting a sibling', { timeout: 15000 }, async () => {
  const f = fixture()
  const occupied = http.createServer((_, res) => res.end('existing'))
  const port = await listen(occupied), other = await freePort()
  try {
    for (const args of [['--port', String(port), '--web-port', String(other)], ['--port', String(other), '--web-port', String(port)]]) {
      const process = run(f, ['dev', ...args])
      const exit = await process.done
      assert.equal(exit.code, 1, process.logs())
      assert.match(process.logs(), /已被占用/)
      assert.equal(await portOpen(other), false)
      assert.equal(await fetch(`http://127.0.0.1:${port}`).then((res) => res.text()), 'existing')
    }
  } finally { occupied.closeAllConnections(); await new Promise((resolve) => occupied.close(resolve)); fs.rmSync(f.home, { recursive: true, force: true }) }
})

test('frontend startup failure terminates its backend watcher', { timeout: 20000 }, async () => {
  const f = fixture(), apiPort = await freePort(), webPort = await freePort()
  fs.writeFileSync(path.join(f.app, 'web', 'vite.config.ts'), "throw new Error('intentional frontend startup failure')\nexport default {}\n")
  const process = run(f, ['dev', '--port', String(apiPort), '--web-port', String(webPort)])
  try {
    const exit = await process.done
    assert.equal(exit.code, 1, process.logs())
    assert.match(process.logs(), /intentional frontend startup failure/)
    await until(async () => !(await portOpen(apiPort)) && !(await portOpen(webPort)), 'Sibling processes remained running')
  } finally { await stop(process); fs.rmSync(f.home, { recursive: true, force: true }) }
})

test('ordinary CLI still serves dist, supports model flag and uses port fallback', { timeout: 15000 }, async () => {
  const f = fixture()
  const occupied = http.createServer((_, res) => res.end('existing'))
  const port = await listen(occupied)
  const ollama = http.createServer((_, res) => res.end('{"models":[{"name":"test"}]}'))
  const ollamaPort = await listen(ollama)
  const process = run(f, ['--port', String(port), '--ollama-model', 'test'], f.repo, { OLLAMA_HOST: `http://127.0.0.1:${ollamaPort}` })
  try {
    await until(() => /Code Lens running at/.test(process.logs()), 'Production server did not start')
    const actual = Number(process.logs().match(/Code Lens running at http:\/\/127\.0\.0\.1:(\d+)/)?.[1])
    assert.ok(actual > port)
    assert.equal(await fetch(`http://127.0.0.1:${actual}`).then((res) => res.text()), 'PRODUCTION_DIST_MARKER')
    assert.equal((await fetch(`http://127.0.0.1:${actual}/api/meta`).then((res) => res.json())).rootDir, f.repo)
  } finally {
    await stop(process)
    occupied.closeAllConnections(); ollama.closeAllConnections()
    await Promise.all([new Promise((resolve) => occupied.close(resolve)), new Promise((resolve) => ollama.close(resolve))])
    fs.rmSync(f.home, { recursive: true, force: true })
  }
})
