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
  ['alias', 'alias checkpoints read only related files and detect configuration and target changes'],
  ['usage-failure', 'failed analysis counts received usage once across retries, checkpoints and synthesis'],
  ['utf8', 'split UTF-8 request bodies preserve Chinese and four-byte characters on disk'],
  ['stale', 'live analysis rejects changed dependencies, import targets and prompt versions before publication'],
  ['refresh', 'changing a section replaces the full overview and interrupted synthesis resumes without rerunning sections'],
  ['validation', 'SSE analysis handles validation status, errors and generation failure messages'],
  ['cache', 'SSE analysis handles defaults, all reading modes, force, cache and usage accounting'],
  ['isolation', 'identical sources retain independent checkpoints across paths, repositories and cache variants'],
  ['clear-failure', 'a failed log replacement leaves the original log and project checkpoints available for retry'],
  ['legacy', 'legacy annotations require matching ownership and invalid or missing data never marks a path'],
  ['segmentation', 'file skeleton and section prompts share boundaries and invalidate previous local-only annotations'],
  ['resolution', 'cached sections recheck missing re-export targets and extension priority changes'],
  ['resume', 'persisted service checkpoints resume through SSE and remain reusable on subsequent requests'],
  ['progress', 'batch deltas survive interruption and compact after resume without losing checkpoint ownership'],
  ['snapshot', 'prepared analysis retains its repository, source and prompt snapshot across repository changes'],
  ['identity', 'in-flight work stays pinned while stale tabs and edited source fail before model or cache use'],
]) {
  test(description, { timeout: 25000 }, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-file-service-'))
    try {
      execFileSync(process.execPath, ['--import', 'tsx', new URL('./fixtures/file-analysis-service.mjs', import.meta.url).pathname, scenario],
        { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 22000 })
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
}
