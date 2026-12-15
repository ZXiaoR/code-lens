import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRepoSnapshots } from '../server/analysis/repo-snapshot.ts'
import { scanRepoStatic } from '../server/code/repo-scan.ts'

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-snapshot-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function write(rel, text) {
    const file = path.join(root, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  write('client/start.ts', 'import { convert } from "../logic/convert"\nexport const result = convert(3)')
  const source = write('logic/convert.ts', 'export function convert(n: number) { return n * 2 }')
  return { root, write, source }
}

test('unchanged projects reuse analysis snapshot, but refresh the tree and keep server state private', t => {
  const { root, write } = project(t)
  const cache = createRepoSnapshots()
  const first = cache.load(root)
  write('dist/output.ts', 'generated')
  const next = cache.load(root)
  assert.notEqual(next.tree, first.tree)
  assert.deepEqual(next.tree, first.tree)
  assert.equal(next.snapshot, first.snapshot)
  assert.equal(next.snapshot.info.factPage, first.snapshot.info.factPage)
  assert.notEqual(createRepoSnapshots().load(root).snapshot.info, first.snapshot.info)
  cache.clear()
  const reset = cache.load(root).snapshot
  assert.notEqual(reset.info, first.snapshot.info)
  assert.equal(reset.info.home.repoHash, first.snapshot.info.home.repoHash)
})

test('same-length edits, configuration, documentation, additions, renames and removals invalidate the snapshot', t => {
  const { root, write, source } = project(t)
  const cache = createRepoSnapshots()
  const file = path.join(root, 'logic/new.ts')
  const moved = path.join(root, 'logic/renamed.ts')
  fs.utimesSync(source, 1000, 1000)
  let snapshot = cache.load(root).snapshot
  write('logic/convert.ts', 'export function convert(n: number) { return n * 3 }')
  fs.utimesSync(source, 1000, 1000)
  const changed = cache.load(root).snapshot
  assert.notEqual(changed.info.home.repoHash, snapshot.info.home.repoHash)
  snapshot = changed
  for (const change of [
    () => write('README.md', 'A public package for converting numeric values.'),
    () => write('tsconfig.json', '{"compilerOptions":{"baseUrl":"."}}'),
    () => write('logic/package.json', '{"name":"example","description":"logic package"}'),
    () => write('logic/new.ts', 'export const next = true'),
    () => fs.renameSync(file, moved),
    () => fs.unlinkSync(moved),
    () => fs.unlinkSync(source),
  ]) {
    change()
    const next = cache.load(root).snapshot
    assert.notEqual(next.info.home.repoHash, snapshot.info.home.repoHash)
    assert.equal(next.info.home.repoHash, scanRepoStatic(root).home.repoHash)
    assert.equal(cache.load(root).snapshot, next)
    snapshot = next
  }
  assert.equal(snapshot.info.factPage('convert').total, 0)
})

test('switching away and back cannot revive a previous snapshot or displace the new one', t => {
  const a = project(t), b = project(t)
  const cache = createRepoSnapshots()
  const original = cache.load(a.root).snapshot
  const other = cache.load(b.root).snapshot
  assert.notEqual(other.info.home.repoHash, original.info.home.repoHash)
  const active = cache.load(a.root).snapshot
  assert.notEqual(original, active)
  assert.equal(active.info.home.repoHash, original.info.home.repoHash)
  assert.equal(cache.load(a.root).snapshot, active)
})

test('a transient read failure does not become a permanent incomplete graph', t => {
  const { root, source } = project(t)
  const cache = createRepoSnapshots()
  const read = fs.readFileSync
  const stub = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === source) throw new Error('transient read error')
    return read(file, ...args)
  })
  const partial = cache.load(root).snapshot
  assert.equal(partial.info.importScan.unreadable, 1)
  stub.mock.restore()
  const recovered = cache.load(root).snapshot
  assert.equal(recovered.fingerprint, partial.fingerprint)
  assert.equal(recovered.info.importScan.unreadable, 0)
  assert.notEqual(recovered.info.home.repoHash, partial.info.home.repoHash)
  assert.equal(cache.load(root).snapshot, recovered)
})

function mockWatchers(t) {
  const active = new Set()
  t.mock.method(fs, 'watch', (_dir, _options, listener) => {
    const watcher = new EventEmitter()
    watcher.on('change', listener)
    watcher.close = () => active.delete(watcher)
    active.add(watcher)
    return watcher
  })
  return active
}

test('symbol searches share a short watch window, then revalidate on edit or clear', t => {
  const { root, write } = project(t)
  const cache = createRepoSnapshots()
  t.after(() => cache.clear())
  const watchers = mockWatchers(t)
  const first = cache.load(root).snapshot
  const stat = t.mock.method(fs, 'lstatSync')
  assert.equal(cache.search(root), first)
  const checks = stat.mock.callCount()
  assert.ok(checks > 0)
  assert.equal(cache.search(root).info.factPage('conv').total, 1)
  assert.equal(cache.search(root).info.factPage('convert').total, 1)
  assert.equal(stat.mock.callCount(), checks)
  write('logic/new.ts', 'export function another() {}')
  const [watcher] = watchers
  watcher.emit('change', 'rename', 'new.ts')
  assert.equal(watchers.size, 0)
  const changed = cache.search(root)
  assert.notEqual(changed.info.home.repoHash, first.info.home.repoHash)
  assert.equal(changed.info.factPage('another').total, 1)
  cache.clear()
  assert.equal(watchers.size, 0)
  assert.notEqual(cache.search(root), changed)
})

test('search discards failed watchers and never reuses a snapshot for another repository', t => {
  const a = project(t), b = project(t)
  const cache = createRepoSnapshots()
  t.after(() => cache.clear())
  const watch = t.mock.method(fs, 'watch', () => { throw new Error('watch unavailable') })
  const first = cache.search(a.root)
  a.write('client/new.ts', 'export function created() {}')
  assert.notEqual(cache.search(a.root), first)
  watch.mock.restore()
  assert.equal(cache.search(a.root).info.factPage('created').total, 1)
  assert.equal(cache.search(b.root).info.factPage('created').total, 0)
})

test('a watcher error or missed notification cannot keep stale search results alive', async t => {
  const { root, write } = project(t)
  const cache = createRepoSnapshots()
  t.after(() => cache.clear())
  const watchers = mockWatchers(t)
  const first = cache.search(root)
  write('logic/new.ts', 'export function another() {}')
  const [watcher] = watchers
  watcher.emit('error', new Error('watch failed'))
  assert.equal(watchers.size, 0)
  const second = cache.search(root)
  assert.notEqual(second, first)
  write('logic/new.ts', 'export function changed() {}')
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(watchers.size, 0)
  assert.equal(cache.search(root).info.factPage('changed').total, 1)
})
