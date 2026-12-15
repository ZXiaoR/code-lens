import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanRepoStatic } from '../server/code/repo-scan.ts'

test('atlas cache invalidates on source edits, README changes, and file additions/removals', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-atlas-'))
  try {
    const source = path.join(root, 'main.js')
    fs.writeFileSync(source, 'export const value = 1\n')
    const before = scanRepoStatic(root).home.repoHash
    assert.equal(scanRepoStatic(root).home.repoHash, before)

    const stat = fs.statSync(source)
    fs.writeFileSync(source, 'export const value = 2\n')
    fs.utimesSync(source, stat.atime, stat.mtime)
    const edited = scanRepoStatic(root).home.repoHash
    assert.notEqual(edited, before, 'same-size edit with restored mtime must invalidate cache')

    fs.writeFileSync(path.join(root, 'README.md'), '# First description')
    const readmeAdded = scanRepoStatic(root).home.repoHash
    assert.notEqual(readmeAdded, edited)
    fs.writeFileSync(path.join(root, 'README.md'), '# Other description')
    assert.notEqual(scanRepoStatic(root).home.repoHash, readmeAdded)

    const beforeAdd = scanRepoStatic(root).home.repoHash
    fs.writeFileSync(path.join(root, 'helper.js'), 'export function helper() {}')
    const added = scanRepoStatic(root).home.repoHash
    assert.notEqual(added, beforeAdd)
    fs.unlinkSync(path.join(root, 'helper.js'))
    assert.notEqual(scanRepoStatic(root).home.repoHash, added)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('atlas tracks files beyond the previous 320-file sample', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-atlas-large-'))
  try {
    for (let i = 0; i < 351; i++) {
      fs.writeFileSync(path.join(root, `file-${String(i).padStart(3, '0')}.js`), 'export const x = 1')
    }
    const before = scanRepoStatic(root).home.repoHash
    fs.writeFileSync(path.join(root, 'file-350.js'), 'export const x = 200')
    assert.notEqual(scanRepoStatic(root).home.repoHash, before)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('usage counts all history, limits only details, and uses local midnight', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-usage-'))
  try {
    // Isolate module-level cache paths and timezone from the real user's data.
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import fs from 'node:fs'
      import path from 'node:path'
      import http from 'node:http'
      import { readUsageSummary } from ${JSON.stringify(new URL('../server/storage/cache.ts', import.meta.url).href)}
      import { createRequestHandler } from ${JSON.stringify(new URL('../server/http/router.ts', import.meta.url).href)}

      const now = new Date('2026-12-10T01:00:00+08:00')
      const empty = await readUsageSummary({ now })
      assert.equal(empty.totalTokens, 0)
      assert.deepEqual(empty.entries, [])
      const cache = path.join(process.env.HOME, '.code-lens-cache')
      fs.mkdirSync(cache, { recursive: true })
      const entries = Array.from({ length: 205 }, (_, i) => ({
        ts: '2026-12-09T23:59:59+08:00', path: String(i), provider: 'old', usage: { total: 2 },
      }))
      entries.push(
        { ts: '2026-12-10T00:00:00+08:00', path: 'midnight', provider: 'local', usage: { total: 3 } },
        { ts: '2026-12-10T23:59:59+08:00', path: 'evening', provider: 'local', usage: { total: 5 } },
        { ts: '2026-12-11T00:00:00+08:00', path: 'tomorrow', provider: 'local', usage: { total: 7 } },
      )
      fs.writeFileSync(path.join(cache, '_usage.jsonl'),
        entries.map(e => JSON.stringify(e)).join('\\n') + '\\ninvalid JSON\\nnull\\n[]\\n')
      const result = await readUsageSummary({ now })
      assert.equal(result.totalCalls, 208)
      assert.equal(result.totalTokens, 425)
      assert.equal(result.todayTokens, 8)
      assert.deepEqual({ ...result.byProvider }, { old: 410, local: 15 })
      assert.equal(result.entries.length, 200)
      assert.equal(result.entries[0].path, 'tomorrow')
      assert.equal(result.entries[199].path, '8')
      assert.equal((await readUsageSummary({ now, limit: 0 })).entries.length, 0)

      const server = http.createServer(createRequestHandler({
        initialRootDir: process.env.HOME, defaultModel: 'fake', webDistDir: process.env.HOME,
      }))
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
      try {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/usage')
        assert.equal(res.status, 200)
        const body = await res.json()
        assert.equal(body.totalTokens, 425)
        assert.equal(body.totalCalls, 208)
        assert.equal(body.entries.length, 200)
      } finally {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      }
    `], { env: { ...process.env, HOME: home, TZ: 'Asia/Shanghai' }, timeout: 15000, stdio: 'pipe' })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
