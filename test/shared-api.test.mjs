import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const checkout = fileURLToPath(new URL('../', import.meta.url))
test('shared contracts and negative type cases also pass the frontend TypeScript compiler', { timeout: 25000 }, () => {
  execFileSync(process.execPath, [path.join(checkout, 'web/node_modules/typescript/bin/tsc'), '-p', 'tsconfig.contracts.json'],
    { cwd: checkout, stdio: 'pipe', timeout: 22000 })
})

test('real frontend client consumes server API responses and SSE using the shared contracts', { timeout: 25000 }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-shared-api-'))
  try {
    execFileSync(process.execPath, ['--import', 'tsx', new URL('./fixtures/shared-api.mjs', import.meta.url).pathname],
      { env: { ...process.env, HOME: home }, stdio: 'pipe', timeout: 22000 })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})
