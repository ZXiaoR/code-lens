import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoIndex } from '../server/code/repo-index.ts'
import { scanRepoStatic } from '../server/code/repo-scan.ts'
import { scanTree } from '../server/code/tree.ts'
import { atlasPrompt, moduleBatches } from '../server/analysis/atlas-prompt.ts'

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-index-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, content = '') => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return { root, write }
}

test('dependency and output directories need local toolchain evidence, even in nested workspaces', t => {
  const { root, write } = setup(t)
  write('backend/go.mod', 'module example.test/app')
  write('backend/app/main.go', 'package main')
  write('php/composer.json', '{}')
  write('ios/Podfile')
  write('ruby/Gemfile')
  write('client/tsconfig.app.json', '{ // JSONC\n"compilerOptions":{"outDir":"./out/",},}')
  write('another/tsconfig.json', '{"compilerOptions":{"outDir":"./dist"}}')
  write('legacy/vendor/modules.txt')
  write('mobile/Pods/Manifest.lock')
  const kept = ['backend/app/main.go', 'backend/src/vendor/tax.go', 'ruby/vendor/assets/main.js',
    'another/out/output.ts', 'src/Pods/list.ts', 'src/vendor/model.ts', 'src/vendor/ui.min.js', 'src/out/adapter.ts']
  for (const f of kept.slice(1)) write(f)
  const before = buildRepoIndex(root)
  for (const f of ['backend/vendor/example.test/lib/code.go', 'php/vendor/dep/index.js',
    'ios/Pods/lib/api.ts', 'ruby/vendor/bundle/pkg/main.js', 'client/out/a.js',
    'legacy/vendor/lib/old.go', 'mobile/Pods/pkg/main.js', 'ui/.gradle/build.kt',
    'assets/view/vendor/grid.min.js', 'assets/view/vendor/theme.min.css']) write(f)
  const index = buildRepoIndex(root)
  assert.equal(index.fingerprint, before.fingerprint)
  assert.deepEqual(index.sources.sort(), kept.sort())
  assert.equal(scanRepoStatic(index).importScan.scanned, kept.length)
})

test('one tree and index include deep sources, config, package boundaries and nested tests', t => {
  const { root, write } = setup(t)
  const pkg = 'platform/runtime/features/services/cli'
  const main = pkg + '/src/a/b/c/d/main.mts'
  write('package.json', '{}')
  write(pkg + '/package.json', JSON.stringify({ name: 'demo-cli', bin: './src/a/b/c/d/main.mts' }))
  write(pkg + '/tsconfig.base.json', '{}')
  write(main, 'export const start = 42')
  write(pkg + '/nested/Cargo.toml', '[package]\nname="demo"')
  write(pkg + '/nested/src/lib.rs')
  write(pkg + '/src/__tests__/main.ts')
  write('web/main.spec.ts')
  write('go/main_test.go')
  write('python/test_main.py')
  write('docs/README.md')
  for (const name of ['dist/main.js','x/node_modules/test/lib.ts','build/bundle.js','target/app.rs','coverage/index.js','.cache/hidden.js','web/icon.png']) write(name)
  fs.symlinkSync(root, path.join(root, 'loop'))
  fs.symlinkSync(path.join(root, main), path.join(root, 'duplicate.ts'))
  const index = buildRepoIndex(root)
  assert.deepEqual(index.tree, scanTree(root))
  assert.equal(index.files.size, 11)
  assert.equal(index.files.get(main).packageDir, pkg)
  assert.equal(index.files.get(main).language, 'typescript')
  assert.equal(index.files.get(pkg + '/nested/src/lib.rs').packageDir, pkg + '/nested')
  assert.equal(index.manifests.length, 3)
  assert.deepEqual(index.configs, [pkg + '/tsconfig.base.json'])
  assert.deepEqual(index.directories.get(pkg), { fileCount: 6, sourceCount: 3, testCount: 1 })
  assert.deepEqual([...index.sources].sort(), [pkg + '/nested/src/lib.rs', main])
  const info = scanRepoStatic(index)
  assert.deepEqual(info.importScan, { scanned: 2, tests: 4, unsupported: 0, oversized: 0, unreadable: 0 })
  assert.deepEqual(info.subPackages.map(p => p.dir), [pkg])
  assert.equal(info.entrypoints[0].path, main)
  assert.equal(info.totalFiles, index.files.size)
  assert.equal(info.totalCodeFiles, 6)
  assert.equal(info.repoHash, scanRepoStatic(root).repoHash)
  write('dist/another.js')
  assert.equal(buildRepoIndex(root).fingerprint, index.fingerprint)
  write(main, 'export const start = 43')
  assert.notEqual(buildRepoIndex(root).fingerprint, index.fingerprint)
})

test('all packages remain available for analysis when the model context is limited', t => {
  const { root, write } = setup(t)
  for (let i = 0; i < 32; i++) {
    const pkg = 'pkg-' + String(i).padStart(2, '0')
    const dependencies = i === 31 ? { 'pkg-30': 'workspace:*' } : {}
    write('packages/' + pkg + '/package.json', JSON.stringify({ name: pkg, description: pkg, dependencies }))
    write('packages/' + pkg + '/src/index.ts')
  }
  const info = scanRepoStatic(root)
  assert.equal(info.subPackages.length, 32)
  assert.ok(info.coreModules.some(m => m.path === 'packages/pkg-31'))
  const packages = moduleBatches(info).flatMap(batch => {
    const { userContent } = atlasPrompt(info, batch, false)
    return JSON.parse(userContent.split('\n').at(-1)).modules.flatMap(m => m.packages)
  })
  assert.deepEqual(packages.map(p => p.dir).sort(), info.subPackages.map(p => p.dir).sort())
  assert.ok(packages.some(p => p.description === 'pkg-31'))
})

test('imports past 320 files participate, including explicit test imports, but unrelated tests, ignored paths, oversized and unindexed targets do not', t => {
  const { root, write } = setup(t)
  for (let i = 0; i < 400; i++) write('app/source-' + i + '.ts', 'export const item = 1')
  write('app/z.ts', 'import "../core/run.js"\nimport "../dist/output"\nimport "../other/test.spec.ts"')
  write('app/tests/test.ts', 'import "../../other/main"')
  write('app/huge.js', 'import "../other/main"\n' + ' '.repeat(161 * 1024))
  write('dist/output.ts')
  write('core/run.ts', 'export function run() {}')
  write('other/test.spec.ts')
  write('other/main.ts')
  write('another/src/main.java')
  const index = buildRepoIndex(root)
  write('other/late.ts')
  write('app/z.ts', 'import "../core/run.js"\nimport "../other/late"\nimport "../dist/output"\nimport "../other/test.spec.ts"')
  const info = scanRepoStatic(index)
  assert.deepEqual(info.importScan, { scanned: 405, tests: 1, unsupported: 0, oversized: 1, unreadable: 0 })
  assert.equal(info.totalCodeFiles, 407)
  assert.deepEqual(info.moduleEdges, [
    { from: 'app', to: 'core', count: 1, kinds: ['import'],
      examples: [{ from: 'app/z.ts', to: 'core/run.ts', target: 'file', line: 1, kind: 'import' }] },
    { from: 'app', to: 'other', count: 1, kinds: ['import'],
      examples: [{ from: 'app/z.ts', to: 'other/test.spec.ts', target: 'file', line: 4, kind: 'import' }] },
  ])
  assert.ok(!info.coreModules.some(m => m.keyFiles.includes('app/tests/test.ts')))
  assert.equal(scanRepoStatic(root).moduleEdges.find(e => e.to === 'other').count, 2)
})
