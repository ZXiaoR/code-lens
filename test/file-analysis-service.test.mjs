import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { prepareFileAnalysis } from '../server/analysis/file-service.ts'

test('file analysis service honors cancellation before reading or validating a request', async () => {
  const controller = new AbortController(); controller.abort()
  await assert.rejects(prepareFileAnalysis({ rootDir: '/does-not-exist', defaultModel: 'test', body: null,
    signal: controller.signal }), { name: 'AbortError' })
})

for (const [scenario, description] of [
  ['validation', 'ordinary and SSE analysis share validation status, errors and generation failure messages'],
  ['cache', 'ordinary and SSE analysis share defaults, all reading modes, force, cache and usage accounting'],
  ['resume', 'persisted service checkpoints resume through SSE and are reusable by ordinary analysis'],
  ['snapshot', 'prepared analysis retains its repository, source and prompt snapshot across repository changes'],
]) {
  test(description, { timeout: 25000 }, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-file-service-'))
    try {
      execFileSync(process.execPath, ['--import', 'tsx', new URL('./fixtures/file-analysis-service.mjs', import.meta.url).pathname, scenario],
        { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 22000 })
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
}
