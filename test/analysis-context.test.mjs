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
  return { ...await prepareAnalysisContext({ content, relPath, rootDir, blocks }), blocks }
}

test('small files include the entire implementation and explicit target ID ranges', async () => {
  const content = 'export function answer(x: number) {\n return x * 2\n}\n'
  const bundle = await prepare(content)
  const payload = buildSourceContext(bundle, bundle.blocks, '精读')
  assert.match(payload.userContent, /全文件完整源码/)
  assert.match(payload.userContent, /L2\|  return x \* 2/)
  assert.match(payload.userContent, /id=1 对应 L1-L4/)
  assert.equal(payload.numCtx, 16384)
})

test('large files select complete referenced implementations instead of head previews', async () => {
  const content = `const UNUSED = ${JSON.stringify('noise '.repeat(7000))}\nfunction helper(x: number) {\n  const doubled = x * 2\n  return doubled + 7\n}\nexport function target(x: number) {\n  return helper(x)\n}\n`
  const bundle = await prepare(content)
  const block = bundle.blocks.find((b) => b.memberSymbols.includes('target'))
  const payload = buildSourceContext(bundle, [block], '精读')
  assert.doesNotMatch(payload.userContent, /全文件完整源码/)
  assert.match(payload.userContent, /return doubled \+ 7/)
  assert.match(payload.userContent, /直接引用的定义/)
  assert.doesNotMatch(payload.userContent, /noise noise/)
  assert.ok(estimateTokens(payload.userContent) + estimateTokens('精读') + 256 + 4096 + 1024 <= payload.numCtx)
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
  assert.match(payload.userContent, /2 项依赖未展开/)
  assert.ok(estimateTokens(payload.userContent) + estimateTokens('精读') + 256 + 4096 + 1024 < payload.numCtx)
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
  const phases = payloads[1].batch
  assert.ok(phases.length > 1)
  assert.ok(phases.every(block => block.parentGroup?.symbol === 'longFunction'))
  assert.equal(phases.map(block => block.code).join('\n').match(/console\.log\(x\)/g).length, 350)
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

test('only explicit runtime exports reach the model, including renamed, forwarded and default values', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-export-'))
  try {
    fs.writeFileSync(path.join(root, 'leaf.ts'), 'export function item() { return 888 }')
    for (const local of ['run', 'computeTotal']) {
      const inspect = async (lib, caller = 'return ' + local + '()', clause = '{ item as ' + local + ' }') => {
        fs.writeFileSync(path.join(root, 'port.ts'), lib)
        const bundle = await prepare("import " + clause + " from './port.js'\nexport function outer() {\n  " + caller + "\n}", 'caller.ts', root)
        const target = bundle.blocks.at(-1)
        return buildSourceContext(bundle, [target], '精读').userContent
      }
      for (const lib of [
        'function item() { return 111 }',
        "// export { item } from './leaf'",
        "const text = \"export { item } from './leaf'\"",
        "export type { item } from './leaf'",
        "export * from './leaf'",
        "export { item } from './port'",
        'export function item() { return 111 }\nitem = replacement',
      ]) {
        assert.doesNotMatch(await inspect(lib), /已解析绑定|return 111|return 888/)
      }
      const exported = 'export function item() { return 111 }'
      assert.doesNotMatch(await inspect(exported, undefined, 'type { item as ' + local + ' }'), /已解析绑定/)
      assert.doesNotMatch(await inspect(exported, 'const ' + local + ' = () => 42\n  function nested() { return ' + local + '() }\n  return nested()'), /已解析绑定/)
      assert.doesNotMatch(await inspect(exported, 'try {} catch (' + local + ') { ' + local + '() }'), /已解析绑定/)
      assert.match(await inspect("export { item } from './leaf'"), /return 888/)
      assert.match(await inspect('export default function actual() { return 567 }', undefined, local), /return 567/)
      const alias = await inspect('function item() { return 111 }\nconst real = () => 222\nexport { real as item }')
      assert.match(alias, /real = \(\) => 222/)
      assert.doesNotMatch(alias, /return 111/)
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('reference hints exclude same-spelled comments, strings and parameters', () => {
  for (const id of ['run', 'parse结果']) {
    const lines = [
      'function ' + id + '() {}', '// ' + id + '()', 'const message = "' + id + '"',
      'function inner(' + id + ') { return ' + id + '() }', 'function outer() { return ' + id + '() }',
    ]
    assert.deepEqual(chunkSourceIntoBlocks(lines, 'entry.ts')[0].refs, ['L5'])
    assert.deepEqual(chunkSourceIntoBlocks(lines.slice(0, 4), 'entry.ts')[0].refs, [])
  }
})

test('configured aliases require path evidence and file dependencies cannot cross linked directories', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-boundary-'))
  const root = path.join(home, 'source')
  try {
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src', 'values.ts'), 'export const factor = 666')
    const inspect = async spec => {
      const content = "import { factor } from '" + spec + "'\nfunction apply(x) { return x * factor }"
      const bundle = await prepare(content, 'entry.ts', root)
      return buildSourceContext(bundle, [bundle.blocks.at(-1)], '精读').userContent
    }
    assert.doesNotMatch(await inspect('@/values'), /666/)
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }))
    assert.match(await inspect('@/values'), /666/)
    fs.symlinkSync(home, path.join(root, 'link'), 'junction')
    assert.doesNotMatch(await inspect('./link/source/src/values'), /666/)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})
