import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { chunkSourceIntoBlocks } from '../server/code/chunker.ts'
import { ANALYSIS_PROFILE, ContextBudgetError, buildSourceContext, estimateTokens,
  packEvidence, planAnalysisBatches, prepareAnalysisContext } from '../server/analysis/context.ts'
import { requestOllamaJson } from '../server/llm/ollama-json.ts'
import { validBlocks } from '../server/analysis/schema.ts'

async function prepare(content, relPath = 'fixture.ts', rootDir) {
  const blocks = chunkSourceIntoBlocks(content.split('\n'), relPath)
  return prepareAnalysisContext({ content, relPath, rootDir, blocks })
}

test('small files include the entire implementation and explicit target ID ranges', async () => {
  const content = 'export function answer(x: number) {\n return x * 2\n}\n'
  const bundle = await prepare(content)
  const payload = buildSourceContext(bundle, bundle.blocks, '精读')
  assert.equal(payload.mode, 'full-file')
  assert.match(payload.userContent, /L2\|  return x \* 2/)
  assert.match(payload.userContent, /id=1 对应 L1-L4/)
  assert.equal(payload.numCtx, 16384)
})

test('large files select complete referenced implementations instead of head previews', async () => {
  const content = `const UNUSED = ${JSON.stringify('noise '.repeat(7000))}\nfunction helper(x: number) {\n  const doubled = x * 2\n  return doubled + 7\n}\nexport function target(x: number) {\n  return helper(x)\n}\n`
  const bundle = await prepare(content)
  const block = bundle.blocks.find((b) => b.memberSymbols.includes('target'))
  const payload = buildSourceContext(bundle, [block], '精读')
  assert.equal(payload.mode, 'dependencies')
  assert.match(payload.userContent, /return doubled \+ 7/)
  assert.match(payload.userContent, /直接引用的定义/)
  assert.doesNotMatch(payload.userContent, /noise noise/)
  assert.ok(payload.estimatedInputTokens + 4096 + 1024 <= payload.numCtx)
})

test('parameter shadows, string literals, and unrelated class members are not dependencies', async () => {
  const bundle = await prepare(`function helper(x: number) { return x * 999 }
function target(helper: (x: number) => number) {
  const comment = 'helper'
  return helper(2)
}
class A {
  shared = 2
  run() { return this.shared }
}
class B {
  shared = 999
  run() { return this.shared }
}
`)
  const target = bundle.blocks.find((b) => b.memberSymbols.includes('target'))
  assert.ok(!bundle.dependencies.get(target.id).definitions.some((def) => def.name === 'helper'))
  const a = bundle.blocks.find((b) => b.code.includes('class A'))
  assert.ok(!bundle.dependencies.get(a.id).definitions.some((def) => def.owner === 'B'))
})

test('named import aliases resolve through re-exports and record dependency fingerprints', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-deps-'))
  try {
    fs.writeFileSync(path.join(root, 'barrel.ts'), "export { scale as adjust } from './impl.js'\n")
    fs.writeFileSync(path.join(root, 'impl.ts'), 'export function scale(value: number) { return value * 2 }\n')
    const content = "import { adjust as calculate } from './barrel.js'\nexport function target(x: number) { return calculate(x) }\n"
    const bundle = await prepare(content, 'main.ts', root)
    const block = bundle.blocks.find((b) => b.memberSymbols.includes('target'))
    const payload = buildSourceContext(bundle, [block], '精读')
    assert.match(payload.userContent, /impl.ts:L1-L1 scale/)
    assert.match(payload.userContent, /return value \* 2/)
    assert.ok(bundle.manifest.some((file) => file.path === 'barrel.ts'))
    const before = bundle.manifest.find((file) => file.path === 'impl.ts').hash
    fs.writeFileSync(path.join(root, 'impl.ts'), 'export function scale(value: number) { return value * 3 }\n')
    const updated = await prepare(content, 'main.ts', root)
    assert.notEqual(updated.manifest.find((file) => file.path === 'impl.ts').hash, before)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('optional dependencies never displace required source; omissions are disclosed', () => {
  const block = { id: 1, startLine: 1, endLine: 3, code: 'function main() {\n return helper()\n}', refs: [] }
  const bundle = {
    relPath: 'main.js', content: 'noise'.repeat(10000), blocks: [block],
    dependencies: new Map([[1, { definitions: [{ name: 'helper', path: 'other.js',
      startLine: 1, endLine: 1, code: 'x'.repeat(50000) }], unresolved: ['missing ← ./missing.js'] }]]),
  }
  const payload = buildSourceContext(bundle, [block], '精读')
  assert.match(payload.userContent, /return helper\(\)/)
  assert.match(payload.userContent, /上下文边界/)
  assert.equal(payload.omitted.length, 2)
  assert.ok(payload.estimatedInputTokens + 4096 + 1024 < payload.numCtx)
})

test('namespace imports use the property definition and respect a shadowing parameter', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-namespace-'))
  try {
    fs.writeFileSync(path.join(root, 'helper.ts'), 'export function scale(x: number) { return x * 2 }\n')
    const bundle = await prepare(`import * as tools from './helper.js'
function actual(x: number) { return tools.scale(x) }
function shadow(tools: { scale: (x: number) => number }) { return tools.scale(4) }
`, 'main.ts', root)
    const actual = bundle.blocks.find((b) => b.memberSymbols.includes('actual'))
    const shadow = bundle.blocks.find((b) => b.memberSymbols.includes('shadow'))
    assert.ok(bundle.dependencies.get(actual.id).definitions.some((def) => def.name === 'scale'))
    assert.ok(!bundle.dependencies.get(shadow.id).definitions.some((def) => def.name === 'scale'))
    const payload = buildSourceContext(bundle, [actual], '精读')
    assert.match(payload.userContent, /已解析绑定：目标源码中的 tools.scale/)
    assert.ok(payload.userContent.lastIndexOf('本轮任务') > payload.userContent.indexOf('return x * 2'))
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('oversized required source raises context to 32K or fails before inference without truncation', () => {
  const block = { id: 1, startLine: 1, endLine: 1, code: 'x'.repeat(40000), refs: [] }
  const bundle = { relPath: 'large.js', content: block.code, blocks: [block], dependencies: new Map() }
  const payload = buildSourceContext(bundle, [block], '精读')
  assert.equal(payload.numCtx, 32768)
  assert.ok(payload.userContent.includes(block.code))
  block.code = 'x'.repeat(100000)
  assert.throws(() => buildSourceContext(bundle, [block], '精读'), ContextBudgetError)
})

test('batch planning combines ordinary branches but isolates long functions by cost', async () => {
  const bundle = await prepare(`function smallA(x) { return x + 1 }
function smallB(x) { return x + 2 }
function ordinary(items) {
  for (const item of items) {
    if (item.active) console.log(item)
  }
}
function longFunction(x) {
${'  console.log(x)\n'.repeat(350)}}
`)
  const payloads = planAnalysisBatches(bundle, bundle.blocks, '精读')
  assert.equal(payloads.length, 2)
  assert.equal(payloads[0].batch.length, 3)
  assert.equal(payloads[1].batch.length, 1)
})

test('hierarchical evidence packing preserves all source records within budget', () => {
  const items = Array.from({ length: 30 }, (_, i) => `L${i}: ${'事实'.repeat(100)}`)
  const groups = packEvidence(items, '汇总', 1000)
  assert.ok(groups.length > 1)
  assert.deepEqual(groups.flat(), items)
  for (const group of groups) assert.ok(estimateTokens(group.join('\n')) < 1000)
})

test('batching uses AST branches rather than keywords in comments and preserves scope boundaries', async () => {
  const bundle = await prepare(`// ${'if for try '.repeat(30)}
function first(x) { if (x) return 1; return 0 }
function second(x) { for (const v of x) console.log(v) }
`)
  assert.equal(bundle.complexity.get(bundle.blocks[0].id).branches, 1)
  assert.equal(planAnalysisBatches(bundle, bundle.blocks, '精读').length, 1)
  bundle.blocks[0].parentGroup = { id: 'class-a' }
  bundle.blocks[1].parentGroup = { id: 'class-b' }
  assert.equal(planAnalysisBatches(bundle, bundle.blocks, '精读').length, 2)
})

test('retry budgets retain fixed context and schema; excessive prompts never reach fetch', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls++
    const body = JSON.parse(init.body)
    assert.equal(body.options.num_ctx, 16384)
    assert.ok(body.options.num_predict <= ANALYSIS_PROFILE.maxOutputTokens)
    assert.equal(body.format.type, 'object')
    return new Response(JSON.stringify({ message: { content: calls === 1 ? 'broken' : '{"ok":true}' } }))
  })
  await requestOllamaJson({ baseUrl: 'http://test', model: 'test', prompt: '读取', userContent: '代码',
    numPredict: 2400, fixedNumCtx: 16384, schema: { type: 'object' } })
  assert.equal(calls, 2)
  await assert.rejects(requestOllamaJson({ baseUrl: 'http://test', model: 'test', prompt: '读取',
    userContent: 'x'.repeat(100000), fixedNumCtx: 16384 }), ContextBudgetError)
  assert.equal(calls, 2)
})

test('model cannot attach dependency-file lines or duplicate IDs to target blocks', () => {
  const batch = [{ id: 2, startLine: 10, endLine: 20 }]
  const item = { id: 2, title: '标题', role: '说明', keyLines: [{ line: 'L1', note: '越界' }] }
  assert.equal(validBlocks({ blocks: [item] }, batch), false)
  item.keyLines[0].line = 'L10-20'
  assert.equal(validBlocks({ blocks: [item] }, batch), true)
  assert.equal(validBlocks({ blocks: [item, item] }, batch), false)
})
