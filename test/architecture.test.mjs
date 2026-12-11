import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkArchitecture } from '../tools/check-architecture.mjs'

function fixture(files, verify) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-architecture-'))
  try {
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(root, name)
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content)
    }
    verify(checkArchitecture(root))
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test('production source respects the documented architecture and has no dependency cycles', () => {
  const result = checkArchitecture(fileURLToPath(new URL('../', import.meta.url)))
  assert.ok(result.files > 50)
  assert.deepEqual(result.diagnostics, [])
})

test('legal module dependencies, source .js specifiers and frontend styles are accepted', () => {
  fixture({
    'shared/api.ts': 'export interface Contract { name: string }',
    'server/code/types.ts': "import type { Contract } from '../../shared/api.js'; export type Source = Contract",
    'server/analysis/service.ts': "import type { Source } from '../code/types.js'; export type Result = Source",
    'server/http/router.ts': "export type { Result } from '../analysis/service.js'",
    'web/src/main.tsx': "import type { Contract } from '../../shared/api.js'; import './style.css'",
    'web/src/style.css': 'body { margin: 0 }',
  }, result => assert.deepEqual(result.diagnostics, []))
})

test('type imports, re-exports and literal dynamic imports cannot bypass layer ownership', () => {
  fixture({
    'server/http/router.ts': 'export const router = 1',
    'server/analysis/service.ts': 'export interface Result { name: string }',
    'server/llm/client.ts': "import type { Result } from '../analysis/service.js'",
    'server/code/source.ts': "export { router } from '../http/router.js'",
    'server/storage/cache.ts': "const service = import('../analysis/service.js')",
    'web/src/api.ts': "export type { Result } from '../../server/analysis/service.js'",
  }, result => {
    assert.equal(result.diagnostics.filter(item => item.includes('禁止依赖')).length, 4)
  })
})

test('Node APIs in the browser, runtime shared code and unclassified server modules fail', () => {
  fixture({
    'web/src/bad.ts': "import type { Stats } from 'node:fs'",
    'shared/bad.ts': 'export const endpoint = "/api/meta"',
    'server/misc.ts': 'export const value = 1',
    'server/shared/bad.ts': 'export interface Hidden { value: string }',
  }, result => {
    assert.ok(result.diagnostics.some(item => item.includes('Node 模块')))
    assert.ok(result.diagnostics.some(item => item.includes('只允许类型')))
    assert.equal(result.diagnostics.filter(item => item.includes('未归类')).length, 2)
  })
})

test('cycles, unresolved relative imports and nonliteral dynamic imports are detected', () => {
  fixture({
    'server/code/a.ts': "import type { B } from './b.js'; export interface A { b: B }",
    'server/code/b.ts': "import type { A } from './a.js'; export interface B { a: A }",
    'server/llm/client.ts': "import './missing.js'; const name = './a.js'; import(name)",
  }, result => {
    assert.ok(result.diagnostics.some(item => item.includes('循环依赖')))
    assert.ok(result.diagnostics.some(item => item.includes('无法解析')))
    assert.ok(result.diagnostics.some(item => item.includes('字符串字面量')))
  })
})

test('tsconfig aliases cannot hide forbidden project dependencies', () => {
  fixture({
    'tsconfig.server.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@analysis/*': ['server/analysis/*'] } } }),
    'server/analysis/service.ts': 'export const service = 1',
    'server/llm/client.ts': "import { service } from '@analysis/service'",
  }, result => assert.ok(result.diagnostics.some(item => item.includes('禁止依赖'))))
})
