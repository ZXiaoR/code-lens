import assert from 'node:assert/strict'
import fs from 'node:fs'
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

test('unchanged projects reuse analysis and lazy plans, but refresh the tree and keep server state private', t => {
  const { root, write } = project(t)
  const cache = createRepoSnapshots()
  const first = cache.load(root)
  const mod = first.snapshot.info.coreModules.find(m => m.path === 'logic')
  const plan = first.snapshot.modulePlan(mod)
  write('dist/output.ts', 'generated')
  const next = cache.load(root)
  assert.notEqual(next.tree, first.tree)
  assert.deepEqual(next.tree, first.tree)
  assert.equal(next.snapshot, first.snapshot)
  assert.equal(next.snapshot.modulePlan(mod), plan)
  assert.ok(cache.isCurrent(next.snapshot))
  assert.notEqual(createRepoSnapshots().load(root).snapshot.info, first.snapshot.info)
  cache.clear()
  assert.equal(cache.isCurrent(first.snapshot), false)
  const reset = cache.load(root).snapshot
  assert.notEqual(reset.info, first.snapshot.info)
  assert.equal(reset.info.repoHash, first.snapshot.info.repoHash)
})

test('same-length edits, configuration, documentation, additions, renames and removals invalidate the graph', t => {
  const { root, write, source } = project(t)
  const cache = createRepoSnapshots()
  const file = path.join(root, 'logic/new.ts')
  const moved = path.join(root, 'logic/renamed.ts')
  fs.utimesSync(source, 1000, 1000)
  let snapshot = cache.load(root).snapshot
  const original = snapshot.modulePlan(snapshot.info.coreModules.find(m => m.path === 'logic'))
  write('logic/convert.ts', 'export function convert(n: number) { return n * 3 }')
  fs.utimesSync(source, 1000, 1000)
  assert.equal(cache.isCurrent(snapshot), false)
  const changed = cache.load(root).snapshot
  const plan = changed.modulePlan(changed.info.coreModules.find(m => m.path === 'logic'))
  assert.notEqual(plan.fingerprint, original.fingerprint)
  assert.match(plan.userContent, /return n \* 3/)
  snapshot = changed
  for (const change of [
    () => write('logic/README.md', 'A public package for converting numeric values.'),
    () => write('tsconfig.json', '{"compilerOptions":{"baseUrl":"."}}'),
    () => write('logic/package.json', '{"name":"example"}'),
    () => write('logic/new.ts', 'export const next = true'),
    () => fs.renameSync(file, moved),
    () => fs.unlinkSync(moved),
    () => fs.unlinkSync(source),
  ]) {
    change()
    const next = cache.load(root).snapshot
    assert.notEqual(next.info.repoHash, snapshot.info.repoHash)
    assert.equal(next.info.repoHash, scanRepoStatic(root).repoHash)
    assert.equal(cache.isCurrent(snapshot), false)
    assert.equal(cache.load(root).snapshot, next)
    snapshot = next
  }
  assert.equal(snapshot.info.moduleEdges.length, 0)
})

test('switching away and back cannot revive a previous snapshot or displace the new one', t => {
  const a = project(t), b = project(t)
  const cache = createRepoSnapshots()
  const original = cache.load(a.root).snapshot
  const other = cache.load(b.root).snapshot
  assert.notEqual(other.info.repoHash, original.info.repoHash)
  const active = cache.load(a.root).snapshot
  assert.notEqual(original, active)
  assert.equal(active.info.repoHash, original.info.repoHash)
  assert.equal(cache.isCurrent(original), false)
  assert.equal(cache.isCurrent(other), false)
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
  assert.notEqual(recovered.info.repoHash, partial.info.repoHash)
  assert.equal(cache.load(root).snapshot, recovered)
})
