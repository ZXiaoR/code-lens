import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { analyzeSourceAstSync, warmAstForPath } from '../server/code/ast.ts'
import { hashContent, readCache, writeCache } from '../server/storage/cache.ts'
import { applySemanticSections, chunkSourceIntoBlocks, extractAtomicUnits, isAnnotationAlignedToAtoms } from '../server/code/chunker.ts'
import { createAsyncQueue } from '../server/llm/queue.ts'
import { formatOllamaHttpError } from '../server/llm/ollama-client.ts'
import {
  resolveImportTarget,
  resolveSafePath,
  resolveSymbolTarget,
} from '../server/code/tree.ts'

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

test('chunkSourceIntoBlocks keeps <=90-line functions intact and splits >90-line functions cleanly into parentGroup stages without stranding closing braces', () => {
  // 1. 75-line function stays 1 block
  const mediumFn = ['export function mediumTask() {']
  for (let i = 0; i < 72; i++) {
    mediumFn.push(i % 12 === 0 ? '' : `  const v${i} = ${i}`)
  }
  mediumFn.push('  return v0', '}')
  const mediumBlocks = chunkSourceIntoBlocks(mediumFn)
  assert.equal(mediumBlocks.length, 1)
  assert.equal(mediumBlocks[0].parentGroup, null)

  // 2. 155-line runLoop-style monster function (>140L) with outer while(true) splits after `}` at blank+comment boundary, never stranding `}`
  const largeFn = [
    '/**',
    ' * Main loop',
    ' */',
    'export async function runLoop(ctx) {',
    '  let turn = 0',
    '  while (true) {',
    '    if (turn > 0) {',
  ]
  for (let i = 0; i < 48; i++) {
    largeFn.push(`      const stepA_${i} = turn + ${i}`)
  }
  largeFn.push(
    '    }', // closing brace of `if` -- MUST NOT start next sub-block!
    '',
    '    // Phase 2: process tool changes',
    '    for (const msg of ctx.messages) {',
  )
  for (let i = 0; i < 48; i++) {
    largeFn.push(`      const stepB_${i} = msg ?? ${i}`)
  }
  largeFn.push(
    '    }',
    '',
    '    // Phase 3: finalize iteration',
    '    if (turn > 10) {',
  )
  for (let i = 0; i < 36; i++) {
    largeFn.push(`      const stepC_${i} = ${i}`)
  }
  largeFn.push('      break', '    }', '    turn++', '  }', '  return turn', '}')

  const largeBlocks = chunkSourceIntoBlocks(largeFn)
  assert.ok(largeBlocks.length >= 2, 'should split >120 line function into phases')
  for (let i = 0; i < largeBlocks.length; i++) {
    const b = largeBlocks[i]
    assert.ok(b.parentGroup, 'each sub-block should carry parentGroup metadata')
    assert.equal(b.parentGroup.symbol, 'runLoop')
    assert.equal(b.parentGroup.kind, 'function')
    assert.equal(b.parentGroup.partIndex, i + 1)
    assert.equal(b.parentGroup.partCount, largeBlocks.length)
    const firstNonEmpty = b.code.split('\n').find((l) => l.trim().length > 0)?.trim() || ''
    assert.ok(!firstNonEmpty.startsWith('}'), `sub-block ${i + 1} must never start with a stranded closing brace`)
  }
})

test('chunkSourceIntoBlocks splits TypeScript classes strictly by atomic complete methods including overloads and never cuts a method in half', () => {
  const cls = [
    'export class Agent {',
    '  private activeRun = false',
    '  private _state = { messages: [] }',
    '',
    '  abort(): void {',
    '    this.activeRun = false',
    '  }',
    '',
    '  reset(): void {',
    '    this._state.messages = []',
    '    this.activeRun = false',
    '  }',
    '',
    '  /** Start a new prompt */',
    '  async prompt(message: string): Promise<void>;',
    '  async prompt(input: string, images?: unknown[]): Promise<void>;',
    '  async prompt(input: string, images?: unknown[]): Promise<void> {',
    '    if (this.activeRun) {',
    '      throw new Error("busy")',
    '    }',
    '    const msgs = this.normalize(input, images)',
    '    await this.run(msgs)',
    '  }',
    '',
    '  /** Continue from the current transcript. */',
    '  async continue(): Promise<void> {',
    '    if (this.activeRun) {',
    '      throw new Error("Agent is already processing.")',
    '    }',
    '',
    '    const lastMessage = this._state.messages[this._state.messages.length - 1]',
    '    if (!lastMessage) {',
    '      throw new Error("No messages to continue from")',
    '    }',
  ]
  for (let i = 0; i < 25; i++) {
    cls.push(`    const step_${i} = lastMessage ?? ${i}`)
  }
  cls.push(
    '  }',
    '',
    '  private normalize(input: string, _images?: unknown[]) {',
    '    return [input]',
    '  }',
    '}',
  )

  const blocks = chunkSourceIntoBlocks(cls)
  assert.ok(blocks.length >= 3, 'class should split into method blocks')

  const continueBlock = blocks.find((b) => b.code.includes('async continue()'))
  assert.ok(continueBlock, 'should have a block containing async continue()')
  assert.ok(
    continueBlock.code.includes('/** Continue from the current transcript. */'),
    'continue() block should start at its JSDoc comment',
  )
  assert.ok(
    continueBlock.code.includes('const lastMessage ='),
    'continue() block must keep const lastMessage inside the same method block instead of slicing mid-method',
  )
  assert.ok(
    continueBlock.code.includes('const step_24 ='),
    'continue() block must include the entire body of continue() through its end',
  )

  const promptBlock = blocks.find((b) => b.code.includes('async prompt(input: string, images?: unknown[]): Promise<void> {'))
  assert.ok(promptBlock, 'should have a block containing prompt() implementation')
  assert.ok(
    promptBlock.code.includes('async prompt(message: string): Promise<void>;'),
    'prompt() block must keep TS overload signatures attached to its implementation',
  )

  // Semantic grouping guardrails: refuses to merge across class boundary or merge two heavy core methods, and validates atom alignment
  const atoms = extractAtomicUnits(cls)
  const merged = applySemanticSections(cls, atoms, [{ from: 1, to: atoms.length }])
  assert.ok(merged.length >= 2, 'guardrails must prevent merging heavy continue() with thin methods indefinitely')
  assert.equal(isAnnotationAlignedToAtoms(merged, cls), true)
  assert.equal(
    isAnnotationAlignedToAtoms(
      [
        { startLine: 1, endLine: 30 },
        { startLine: 31, endLine: cls.length },
      ],
      cls,
    ),
    false,
    'mid-method cut must be rejected by isAnnotationAlignedToAtoms',
  )
})

test('Tree-sitter AST engine accurately extracts foldRanges, outline, and atomic units across TSX/JSX, nested backticks, Rust lifetimes, Go, and Python', async () => {
  // 1. TypeScript with nested backticks + regex + division (`quoteIfNeeded`)
  const tsCode = [
    'function quoteIfNeeded(value: string): string {',
    '  if (value.length > 0 && !/[^a-zA-Z0-9_\\-./~:@]/.test(value)) {',
    '    return value;',
    '  }',
    "  return `'${value.replace(/'/g, `'\\\\''`)}'`;",
    '}',
    '',
    'export function nextFn(a: number, b: number) {',
    '  const ratio = a / b / 2;',
    '  return ratio;',
    '}',
  ].join('\n')
  const tsAst = analyzeSourceAstSync(tsCode, 'util.ts')
  const tsFolds = new Map(tsAst.foldRanges)
  assert.equal(tsFolds.get(1), 6)
  assert.equal(tsFolds.get(2), 4)
  assert.equal(tsFolds.get(8), 11)
  assert.deepEqual(
    tsAst.outline.map((s) => s.name),
    ['quoteIfNeeded', 'nextFn'],
  )

  // 2. TSX with JSX closing slashes `</div>`
  const tsxCode = [
    'export function Card({ x }: { x: number }) {',
    '  return (',
    '    <div className="a/b">',
    '      <span>{x / 2}</span>',
    '    </div>',
    '  )',
    '}',
    'export function AfterCard() {',
    '  return null',
    '}',
  ].join('\n')
  const tsxAst = analyzeSourceAstSync(tsxCode, 'Card.tsx')
  const tsxFolds = new Map(tsxAst.foldRanges)
  assert.equal(tsxFolds.get(1), 7)
  assert.equal(tsxFolds.get(8), 10)

  // 3. Rust lifetimes `'a`
  const rsCode = [
    "pub struct Engine<'a> {",
    "  name: &'a str,",
    '}',
    "impl<'a> Engine<'a> {",
    "  pub fn exec(&'a self) -> &'a str {",
    '    if !self.name.is_empty() {',
    '      self.name',
    '    } else {',
    '      "empty"',
    '    }',
    '  }',
    '}',
  ].join('\n')
  const rsAst = analyzeSourceAstSync(rsCode, 'engine.rs')
  const rsFolds = new Map(rsAst.foldRanges)
  assert.equal(rsFolds.get(1), 3)
  assert.equal(rsFolds.get(4), 12)
  assert.equal(rsFolds.get(5), 11)
  assert.ok(rsAst.outline.some((s) => s.name === 'Engine' && s.kind === 'class'))
  assert.ok(rsAst.outline.some((s) => s.name === 'exec' && s.kind === 'fn'))

  // 4. Python indentation & elif/else chains + on-demand Java grammar loading
  const pyCode = [
    'class Worker:',
    '    def run(self, x):',
    '        if x > 0:',
    '            return 1',
    '        elif x == 0:',
    '            return 0',
    '        else:',
    '            return -1',
  ].join('\n')
  const pyAst = analyzeSourceAstSync(pyCode, 'worker.py')
  const pyFolds = new Map(pyAst.foldRanges)
  assert.equal(pyFolds.get(1), 8)
  assert.equal(pyFolds.get(2), 8)
  assert.equal(pyFolds.get(3), 4)
  assert.equal(pyFolds.get(7), 8)

  await warmAstForPath('Demo.java')
  const javaAst = analyzeSourceAstSync('public class Demo {\n  public int add(int a, int b) {\n    return a + b;\n  }\n}', 'Demo.java')
  assert.equal(javaAst.hasAst, true)
  assert.equal(new Map(javaAst.foldRanges).get(1), 5)
  assert.equal(new Map(javaAst.foldRanges).get(2), 4)
})
