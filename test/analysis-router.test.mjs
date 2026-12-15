import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('streaming API summarizes last, reuses cache, and invalidates changes in imported implementations and barrels', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-router-analysis-'))
  try {
    const script = `
      import assert from 'node:assert/strict'
      import fs from 'node:fs'
      import path from 'node:path'
      import http from 'node:http'
      import { createRequestHandler } from ${JSON.stringify(new URL('../server/http/router.ts', import.meta.url).href)}
      const root = path.join(process.env.HOME, 'repo')
      fs.mkdirSync(root)
      fs.writeFileSync(path.join(root, 'main.ts'), "import { adjust } from './barrel.js'\\nexport function calculate(x: number) { return adjust(x) }\\n")
      fs.writeFileSync(path.join(root, 'barrel.ts'), "export { scale as adjust } from './impl.js'\\n")
      fs.writeFileSync(path.join(root, 'impl.ts'), 'export function scale(x: number) { return x * 2 }\\n')
      const originalFetch = globalThis.fetch
      let modelCalls = 0
      globalThis.fetch = async (url, init) => {
        if (!String(url).endsWith('/api/chat')) return originalFetch(url, init)
        modelCalls++
        const request = JSON.parse(init.body)
        const user = request.messages[1].content
        const ids = user.match(/仅输出区块 id 为 \\[([\\d, ]+)\\]/)?.[1].split(',').map(Number)
        const parsed = ids ? { blocks: ids.map(id => ({
          id, title: '计算', role: '调用缩放函数返回计算值', importance: 'normal', category: 'core',
          why: '', keyLines: [], pitfalls: [],
        })) } : { summary: '计算结果', flow: '输入 → 缩放 → 返回' }
        return new Response(JSON.stringify({ message: { content: JSON.stringify(parsed) }, done_reason: 'stop' }))
      }
      const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
      const base = 'http://127.0.0.1:' + server.address().port
      const checkMarkers = async expected => {
        const tree = await originalFetch(base + '/api/tree').then(res => res.json())
        const home = await originalFetch(base + '/api/atlas?includeTree=1&view=home').then(res => res.json())
        assert.deepEqual(tree.cachedPaths, expected)
        assert.deepEqual(home.fileTree.cachedPaths, expected)
      }
      const dependencies = () => {
        const dir = path.join(process.env.HOME, '.code-lens-cache')
        return fs.readdirSync(dir).filter(n => n.startsWith('_file-'))
          .flatMap(n => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).dependencyFiles)
      }
      const analyze = async () => {
        const res = await originalFetch(base + '/api/analyze-stream', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: 'main.ts', provider: 'test', mode: 'full' }),
        })
        return (await res.text()).trim().split('\\n\\n').map(frame => JSON.parse(frame.slice(6)))
      }
      try {
        const first = await analyze()
        assert.ok(first.findIndex(event => event.type === 'summarizing') > first.findLastIndex(event => event.type === 'batch'))
        assert.equal(first.at(-1).type, 'done')
        assert.equal(first.at(-1).cached, false)
        assert.ok(dependencies().some(file => file.path === 'barrel.ts'))
        await checkMarkers(['main.ts'])
        const calls = modelCalls
        const cached = await analyze()
        assert.equal(cached.at(-1).cached, true)
        assert.equal(modelCalls, calls)
        fs.writeFileSync(path.join(root, 'impl.ts'), 'export function scale(x: number) { return x * 3 }\\n')
        await checkMarkers([])
        assert.equal(modelCalls, calls)
        const file = await originalFetch(base + '/api/file?path=main.ts&provider=test').then(res => res.json())
        assert.equal(file.cached, false)
        assert.equal((await analyze()).at(-1).cached, false)
        fs.writeFileSync(path.join(root, 'impl2.ts'), 'export function scale(x: number) { return x * 4 }\\n')
        fs.writeFileSync(path.join(root, 'barrel.ts'), "export { scale as adjust } from './impl2.js'\\n")
        await checkMarkers([])
        const changed = await analyze()
        assert.equal(changed.at(-1).cached, false)
        assert.ok(dependencies().some(file => file.path === 'impl2.ts'))
      } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
    `
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 30000,
    })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
  assert.ok(true)
})
