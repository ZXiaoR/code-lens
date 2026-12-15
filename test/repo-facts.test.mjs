import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanRepoStatic } from '../server/code/repo-scan.ts'
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-facts-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const put = (file, text) => {
    const full = path.join(root, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
  return { put, read: () => scanRepoStatic(root) }
}

test('extension counts cover visible sources while search excludes unreferenced tests', t => {
  const { put, read } = fixture(t)
  put('app.ts', 'function start() {}')
  put('src/a.test.ts', 'function hidden() {}')
  put('run.py', 'def run(): pass')
  const { home, factPage } = read()
  assert.deepEqual(home.facts.extensions, [{ name: '.ts', count: 2 }, { name: '.py', count: 1 }])
  assert.equal(factPage('hidden').total, 0)
  put('app.ts', 'import "./src/a.test.ts"')
  assert.equal(read().factPage('hidden').total, 1)
})

test('Kotlin positional names and unique JVM declarations in skipped paths are searchable only when reached', t => {
  const { put, read } = fixture(t)
  put('View.kt', 'package ui\nclass View {\n  fun refresh() {}\n}\nfun launch() {}')
  put('test/nested/Module.java', 'package feature; import storage.save; class Ledger { void update() {} }')
  put('fixture/Writer.kt', 'package storage\nfun save() {}')
  put('test/unused/Extra.java', 'package feature; class Extra {}')
  put('Start.java', 'import feature.*; class Start {}')
  const before = read()
  assert.deepEqual(before.factPage('View.kt').items.map(s => [s.name, s.line]), [['View', 2], ['refresh', 3], ['launch', 5]])
  assert.equal(before.factPage('Ledger').total, 0)
  put('Start.java', 'import feature.Ledger; class Start {}')
  const linked = read()
  assert.equal(linked.factPage('Ledger').items[0].file, 'test/nested/Module.java')
  assert.equal(linked.factPage('save').items[0].file, 'fixture/Writer.kt')
  assert.equal(linked.factPage('Extra').total, 0)
  assert.equal(linked.importScan.tests, 1)
  put('tests/duplicate.kt', 'package feature\nclass Ledger')
  assert.equal(read().factPage('Ledger').total, 0)
})

test('a shadowed CommonJS parameter cannot activate skipped files', t => {
  const { put, read } = fixture(t)
  put('tests/sub.js', 'function calculate() {}')
  put('entry.js', 'function start(require) { return require("./tests/sub") }')
  assert.equal(read().factPage('calculate').total, 0)
  put('entry.js', 'function start(loader) { return require("./tests/sub") }')
  assert.equal(read().factPage('calculate').total, 1)
})

test('outline pages include import-free files and component line offsets and omit implementations', t => {
  const { put, read } = fixture(t)
  put('defs.ts', Array.from({ length: 12 }, (_, i) => 'function sample' + i + '(){return "secret"}').join('\n'))
  put('ui.vue', '<template/>\n<script>\nfunction activate(){}\n</script>')
  const info = read()
  const first = info.factPage('SAMPLE')
  const next = info.factPage('sample', 1)
  assert.equal(first.total, 12)
  assert.equal(first.items.length, first.limit)
  assert.equal(next.items[0].line, first.limit + 1)
  assert.doesNotMatch(JSON.stringify(first), /secret/)
  assert.equal(info.factPage('activate').items[0].line, 3)
  assert.equal(info.factPage().total, 13)
  put('short.ts', 'function f() {}\nclass A {}\nfunction get值() {}')
  assert.deepEqual(read().factPage('short.ts').items.map(s => s.name), ['f', 'A', 'get值'])
})
