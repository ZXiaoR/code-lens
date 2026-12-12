import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanRepoStatic } from '../server/code/repo-scan.ts'
import { generateModuleGuide, planModuleGuide, restoreModuleGuide } from '../server/analysis/module-guide.ts'
import { bindReference } from '../server/analysis/module-references.ts'

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'module-guide-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text)
  for (const dir of ['source', 'middle', 'sink', 'elsewhere']) {
    fs.mkdirSync(path.join(root, dir))
    write(dir + '/package.json', JSON.stringify({ name: dir }))
  }
  write('source/main.ts', 'import { fn } from "../middle/start"\nexport function clientSecret() { return fn() }')
  write('middle/start.ts', 'import { inner } from "./inner"\nimport type { T } from "../sink/types"\nexport function fn():T { return inner() }')
  write('middle/inner.ts', 'export function inner() { return 123 }')
  write('sink/types.ts', 'export type T = number')
  write('elsewhere/other.ts', 'export function unrelatedSecret() {}')
  for (let i = 0; i < 10; i++) write('middle/f'+i+'.ts', 'export const value = 1')
  function plan() {
    const info = scanRepoStatic(root)
    return planModuleGuide(info, info.coreModules.find(m => m.path === 'middle'))
  }
  return { root, write, plan }
}

test('same-size edits to oversized module sources invalidate the guide without sending their text', t => {
  const { root, write, plan } = workspace(t)
  const file = 'middle/big.ts'
  write(file, 'x'.repeat(170 * 1024))
  fs.utimesSync(path.join(root, file), 1000, 1000)
  const first = plan()
  write(file, 'y'.repeat(170 * 1024))
  const second = plan()
  assert.equal(second.userContent, first.userContent)
  assert.notEqual(second.fingerprint, first.fingerprint)
})

test('only scoped source and inbound, outbound and internal evidence reach the model', async t => {
  const { plan } = workspace(t)
  const p = plan()
  assert.doesNotMatch(p.userContent, /unrelatedSecret|clientSecret/)
  assert.match(p.userContent, /function inner/)
  assert.deepEqual(p.references.map(r => r.direction), ['internal', 'incoming', 'outgoing'])
  assert.equal(p.references.at(-1).example.kind, 'type_import')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls++
    const body = JSON.parse(options.body)
    const facts = JSON.parse(body.messages[1].content)
    const answer = { role: '计算', input: '', output: '结果',
      implementations: [{ id: calls === 1 ? 'fabricated' : facts.sources[0].id, reason: '实现', file: '../wrong.ts', line: 999 }],
      purposes: { R1: '导出到其他模块', R2: '计算结果', R3: '执行任务', R4: '新增引用' },
      relations: [{ id: facts.references[0].id, reason: '导出到其他模块', direction: 'incoming' }] }
    return Response.json({ message: { content: JSON.stringify(answer) }, prompt_eval_count: 4, eval_count: 7 })
  })
  const guide = await generateModuleGuide(p, 'mock')
  assert.equal(calls, 2)
  assert.equal(guide.usage.total, 22)
  assert.equal(guide.implementations[0].file, p.sources[0].file)
  assert.deepEqual(guide.relations.map(r => r.direction), ['internal', 'incoming', 'outgoing'])
  assert.deepEqual(guide.relations.map(r => r.purpose), [undefined, '计算结果', undefined])
  assert.match(guide.relations[0].reason, /导入 inner/)
  assert.match(guide.relations[2].reason, /仅涉及类型/)
  assert.deepEqual(p.schema.properties.purposes.required, ['R1', 'R2'])
  assert.doesNotMatch(JSON.stringify(guide), /wrong.ts|function inner/)
  const saved = { guide, fingerprint: p.fingerprint }
  assert.deepEqual(restoreModuleGuide(p, saved), guide)
  const tampered = structuredClone(saved)
  tampered.guide.relations[0].reason = '模型写反了方向'
  tampered.guide.relations[0].purpose = '反向导出'
  assert.deepEqual(restoreModuleGuide(p, tampered), guide)
  tampered.guide.relations.pop()
  assert.equal(restoreModuleGuide(p, tampered), null)
  tampered.guide.relations.push(guide.relations[2])
  tampered.guide.relations[0].example.from = '../escape.ts'
  assert.equal(restoreModuleGuide(p, tampered), null)
  saved.guide.implementations[0].line++
  assert.equal(restoreModuleGuide(p, saved), null)
})

test('diverse named imports win over a long list of types without dropping a direction', t => {
  const { plan, write } = workspace(t)
  const types = Array.from({ length: 18 }, (_, i) => {
    write('middle/type' + i + '.ts', 'export type D = number')
    return 'import type { D as D' + i + ' } from "./type' + i + '"'
  })
  write('middle/alpha.ts', types.join('\n') + '\nimport { inner } from "./inner"')
  write('middle/beta.ts', 'import { value } from "./f0"')
  write('sink/work.ts', 'export function reduce() { return 0 }')
  write('middle/worker.ts', 'import { reduce } from "../sink/work"')
  const { references } = plan()
  assert.equal(references.length, 4)
  assert.equal(new Set(references.map(r => r.direction)).size, 3)
  assert.equal(new Set(references.map(r => r.example.from)).size, 4)
  assert.ok(references.every(r => r.example.kind === 'import' && r.symbols.length))
})

test('an isolated module gets no invented relations and a re-export has no inferred purpose', t => {
  const { plan, write } = workspace(t)
  write('source/main.ts', 'export const total = 0')
  write('middle/start.ts', 'export { inner } from "./inner"')
  const barrel = plan()
  assert.equal(barrel.references.length, 1)
  assert.equal(barrel.references[0].example.kind, 're_export')
  assert.equal(barrel.schema.properties.purposes, undefined)
  const fact = bindReference(barrel.references[0], '执行任务')
  assert.match(fact.reason, /转出/)
  assert.equal(fact.purpose, undefined)
  write('middle/start.ts', 'export const ready = true')
  assert.deepEqual(plan().references, [])
})

test('module-level documentation is scoped and participates in the cache key', t => {
  const { plan, write } = workspace(t)
  const original = plan()
  write('source/README.md', 'A different package should never appear in the selected module.')
  assert.equal(plan().fingerprint, original.fingerprint)
  write('middle/README.md', 'Computes the final amount for a given numeric input and returns a number.')
  const documented = plan()
  assert.match(JSON.parse(documented.userContent).module.documentation, /final amount/)
  assert.notEqual(documented.fingerprint, original.fingerprint)
})

test('copied descriptions and untranslated type lists cannot be saved as a deep explanation', async t => {
  const { plan, write } = workspace(t)
  write('middle/package.json', JSON.stringify({ name: 'middle', description: '负责计算金额' }))
  const p = plan()
  const answers = [
    { role: '负责计算金额。', input: '', output: '' },
    { role: '汇总记录中的数值', input: 'Options, State', output: 'InternalRecord' },
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    message: { content: JSON.stringify({ ...answers.shift(), implementations: [] }) },
  }))
  await assert.rejects(generateModuleGuide(p, 'mock'), /职责要用中文/)
  assert.equal(answers.length, 0)
})

test('module fingerprint ignores unrelated edits but covers unsampled code and direct edge changes', t => {
  const { plan, write } = workspace(t)
  const first = plan()
  write('elsewhere/other.ts', 'export function ignored() {return 1}')
  assert.equal(plan().fingerprint, first.fingerprint)
  write('middle/f9.ts', 'export const value = 2')
  const changed = plan()
  assert.equal(changed.userContent, first.userContent)
  assert.notEqual(changed.fingerprint, first.fingerprint)
  write('source/main.ts', 'export function removed() {}')
  assert.notEqual(plan().fingerprint, changed.fingerprint)
})

test('a production type consumer outranks test helpers, which remain evidence when alone', t => {
  const { plan, write } = workspace(t)
  write('source/main.ts', 'import type { Payload } from "../middle/inner"')
  write('middle/inner.ts', 'export type Payload = string\nexport function inner() { return 0 }')
  write('elsewhere/fixture.ts', 'import { inner } from "../middle/inner"')
  const firstConsumer = () => plan().references.find(r => r.direction === 'incoming').example
  assert.equal(firstConsumer().kind, 'type_import')
  write('source/main.ts', 'export const active = false')
  assert.equal(firstConsumer().from, 'elsewhere/fixture.ts')
})

test('a longer module excerpt preserves a deferred execution guard without expanding overview context', t => {
  const { root, plan, write } = workspace(t)
  write('middle/start.ts', [
    'export function prepareRequest(enabled: boolean) {',
    ...Array.from({ length: 32 }, (_, i) => '  // validate request option ' + i),
    '  return () => {',
    '    if (!enabled) return null',
    ...Array.from({ length: 18 }, (_, i) => '    // prepare result field ' + i),
    '    return 123',
    '  }',
    '}',
    'export function defaultRequest() { return prepareRequest(true) }',
  ].join('\n'))
  const info = scanRepoStatic(root)
  const summary = info.sourceContext.find(s => s.file === 'middle/start.ts')
  assert.ok(summary.lines.every(l => !l.text.includes('if (!enabled)')))
  assert.ok(plan().sources.some(s => s.text.includes('if (!enabled)')))
})

test('aliases retain the source binding and purpose text cannot reverse the import', t => {
  const { plan, write } = workspace(t)
  write('middle/start.ts', 'import { measure as calculate } from "./inner"\nexport function fn() { return calculate() }')
  write('middle/inner.ts', 'export function measure() { return 1 }')
  const r = plan().references.find(r => r.direction === 'internal')
  assert.deepEqual(r.symbols, ['measure'])
  const fact = bindReference(r, '导出给对方')
  assert.equal(fact.reason, '从目标文件导入 measure。')
  assert.equal(fact.purpose, undefined)
  assert.equal(fact.example.from, 'middle/start.ts')
  assert.equal(fact.example.to, 'middle/inner.ts')
})

test('module requests round context up in the same bounded steps as global guides', async t => {
  const p = workspace(t).plan()
  const contexts = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    contexts.push(JSON.parse(options.body).options.num_ctx)
    return Response.json({ message: { content: JSON.stringify({ role: '读取文档', input: '', output: '', implementations: [] }) } })
  })
  for (const size of [0, 7000, 7100, 15000]) {
    await generateModuleGuide({ ...p, userContent: JSON.stringify({ text: '图'.repeat(size) }) }, 'mock')
  }
  assert.deepEqual(contexts, [16384, 20480, 20480, 32768])
})
