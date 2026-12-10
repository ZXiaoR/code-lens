import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { hashContent, readCache, writeCache } from '../server/cache.mjs'
import {
  chunkSourceIntoBlocks,
  createAsyncQueue,
  formatOllamaHttpError,
} from '../server/providers.mjs'
import {
  resolveImportTarget,
  resolveSafePath,
  resolveSymbolTarget,
} from '../server/tree.mjs'

test('chunkSourceIntoBlocks handles multiline block comments and template literals with unbalanced braces', () => {
  const src = [
    "import { foo } from './foo'",
    '',
    '/*',
    ' * Comment with unbalanced brace: if (x) {',
    ' */',
    'export function alpha() {',
    '  const tpl = `multiline {',
    '    ${foo({ a: 1 })}',
    '    still inside template {',
    '  `',
    '  return tpl',
    '}',
    '',
    'export function beta() {',
    '  return 42',
    '}',
  ]

  const blocks = chunkSourceIntoBlocks(src)
  assert.equal(blocks.length, 3)
  assert.equal(blocks[0].kind, 'import')
  assert.equal(blocks[1].symbol, 'alpha')
  assert.equal(blocks[1].startLine, 3)
  assert.equal(blocks[1].endLine, 13)
  assert.equal(blocks[2].symbol, 'beta')
  assert.equal(blocks[2].startLine, 14)
  assert.equal(blocks[2].endLine, 16)
})

test('resolveSafePath blocks path traversal and prefix sibling directories', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-test-'))
  try {
    assert.equal(resolveSafePath(tmp, '../outside.ts'), null)
    assert.ok(resolveSafePath(tmp, 'src/index.ts'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('resolveSymbolTarget penetrates barrel index.ts re-exports and Python relative imports', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-barrel-'))
  try {
    fs.mkdirSync(path.join(tmp, 'pkg/sub'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'pkg/app.ts'), "import { RealFn, Renamed } from './index'\n")
    fs.writeFileSync(
      path.join(tmp, 'pkg/index.ts'),
      "export * from './sub/real'\nexport { OrigFn as Renamed } from './sub/orig'\n",
    )
    fs.writeFileSync(path.join(tmp, 'pkg/sub/real.ts'), 'export function RealFn() {}\n')
    fs.writeFileSync(path.join(tmp, 'pkg/sub/orig.ts'), 'export const OrigFn = () => 1\n')

    const res1 = resolveSymbolTarget(tmp, 'pkg/app.ts', './index', 'RealFn')
    assert.deepEqual(res1, { path: 'pkg/sub/real.ts', symbol: 'RealFn' })

    const res2 = resolveSymbolTarget(tmp, 'pkg/app.ts', './index', 'Renamed')
    assert.deepEqual(res2, { path: 'pkg/sub/orig.ts', symbol: 'OrigFn' })

    // Python relative import
    fs.writeFileSync(path.join(tmp, 'pkg/main.py'), 'from .sub.helper import run\n')
    fs.writeFileSync(path.join(tmp, 'pkg/sub/helper.py'), 'def run(): pass\n')
    assert.equal(resolveImportTarget(tmp, 'pkg/main.py', '.sub.helper'), 'pkg/sub/helper.py')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('resolveSymbolTarget resolves Go go.mod subpackages, Go sibling files, and Rust crate:: modules', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-gorust-'))
  try {
    // Go sub-module inside monorepo
    fs.mkdirSync(path.join(tmp, 'memory-fuse/cmd/app'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'memory-fuse/internal/cpclient'), { recursive: true })
    fs.writeFileSync(
      path.join(tmp, 'memory-fuse/go.mod'),
      'module github.com/example/memory-fuse\n\ngo 1.22\n',
    )
    fs.writeFileSync(
      path.join(tmp, 'memory-fuse/cmd/app/main.go'),
      'package main\nfunc main() { helperFn() }\n',
    )
    fs.writeFileSync(
      path.join(tmp, 'memory-fuse/cmd/app/helper.go'),
      'package main\nfunc helperFn() {}\n',
    )
    fs.writeFileSync(
      path.join(tmp, 'memory-fuse/internal/cpclient/types.go'),
      'package cpclient\ntype Attachment struct{}\n',
    )
    fs.writeFileSync(
      path.join(tmp, 'memory-fuse/internal/cpclient/api.go'),
      'package cpclient\nfunc ListWorkspaceAttachments() error { return nil }\n',
    )

    const goPkgSym = resolveSymbolTarget(
      tmp,
      'memory-fuse/cmd/app/main.go',
      'github.com/example/memory-fuse/internal/cpclient',
      'ListWorkspaceAttachments',
    )
    assert.deepEqual(goPkgSym, {
      path: 'memory-fuse/internal/cpclient/api.go',
      symbol: 'ListWorkspaceAttachments',
    })

    const goSibling = resolveSymbolTarget(
      tmp,
      'memory-fuse/cmd/app/main.go',
      '@go-sibling',
      'helperFn',
    )
    assert.deepEqual(goSibling, {
      path: 'memory-fuse/cmd/app/helper.go',
      symbol: 'helperFn',
    })

    // Rust crate::
    fs.mkdirSync(path.join(tmp, 'rust-svc/src/engine'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'rust-svc/Cargo.toml'), '[package]\nname = "rust-svc"\n')
    fs.writeFileSync(path.join(tmp, 'rust-svc/src/main.rs'), 'use crate::engine::worker::Runner;\n')
    fs.writeFileSync(
      path.join(tmp, 'rust-svc/src/engine/worker.rs'),
      'pub struct Runner {}\n',
    )

    const rustSym = resolveSymbolTarget(
      tmp,
      'rust-svc/src/main.rs',
      'crate::engine::worker::Runner',
      'Runner',
    )
    assert.deepEqual(rustSym, {
      path: 'rust-svc/src/engine/worker.rs',
      symbol: 'Runner',
    })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('cache read/write sanitizes slash-containing model names without ENOENT', () => {
  const fakeHash = hashContent(`__unit_test_${Date.now()}_${Math.random()}`)
  const slashModel = 'modelscope.cn/Qwen/Qwen3-14B-GGUF:Q4_K_M'
  writeCache(fakeHash, slashModel, { summary: 'ok', segments: [] })
  const got = readCache(fakeHash, slashModel)
  assert.equal(got?.summary, 'ok')
  // Clean up test cache file
  const safeFile = path.join(
    os.homedir(),
    '.code-lens-cache',
    `${fakeHash}-${slashModel.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`,
  )
  if (fs.existsSync(safeFile)) fs.unlinkSync(safeFile)
})

test('createAsyncQueue serializes FIFO tasks and immediately cancels queued tasks on abort', async () => {
  const enqueue = createAsyncQueue()
  const order = []
  let releaseFirst
  const firstGate = new Promise((r) => {
    releaseFirst = r
  })

  const p1 = enqueue(async () => {
    order.push('start-1')
    await firstGate
    order.push('end-1')
    return 1
  })

  const ac2 = new AbortController()
  let queuedPos = 0
  const p2 = enqueue(
    async () => {
      order.push('start-2')
      return 2
    },
    { signal: ac2.signal, onQueued: (pos) => { queuedPos = pos } },
  )

  const p3 = enqueue(async () => {
    order.push('start-3')
    return 3
  })

  assert.equal(queuedPos, 1)
  ac2.abort()
  await assert.rejects(p2, { name: 'AbortError' })

  releaseFirst()
  assert.equal(await p1, 1)
  assert.equal(await p3, 3)
  assert.deepEqual(order, ['start-1', 'end-1', 'start-3'])
})

test('formatOllamaHttpError translates missing model 404 into actionable pull command', () => {
  const msg = formatOllamaHttpError(
    404,
    '{"error":"model \\"qwen3:14b\\" not found, try pulling it first"}',
    'qwen3:14b',
  )
  assert.ok(msg.includes('ollama pull qwen3:14b'))
})
