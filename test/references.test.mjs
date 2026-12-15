import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRepoIndex } from '../server/code/repo-index.ts'
import { scanReferences } from '../server/code/references/graph.ts'

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-lens-refs-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  }
  const index = buildRepoIndex(root)
  const edges = []
  const stats = { fileEdges: 0, packageEdges: 0, unmatched: 0 }
  scanReferences(index, [], (from, { kind, line }, result) => {
    if (!result) { stats.unmatched++; return }
    const { path: to, target } = result
    let edge = edges.find(item => item.from === from && item.to === to)
    if (!edge) {
      stats[target + 'Edges']++
      edge = { from, to, target, evidence: [] }
      edges.push(edge)
    }
    edge.evidence.push({ kind, line })
  })
  const graph = { edges, stats }
  const targets = from => graph.edges.filter(e => e.from === from).map(e => e.to).sort()
  return { graph, targets }
}

test('TS extends arrays use the last paths table, final baseUrl and declaration-relative paths', t => {
  const { targets } = fixture(t, {
    'config/first.json': { compilerOptions: { baseUrl: '../base', paths: { '@old/*': ['*'], 'app/*': ['old/*'] } } },
    'config/second.json': { compilerOptions: { paths: { 'app/*': ['lib/*'] } } },
    'base/file.ts': '', 'base/old/file.ts': '', 'base/lib/file.ts': '', 'config/lib/file.ts': '',
    'ui/tsconfig.json': { extends: ['../config/first', '../config/second.json'] },
    'ui/start.ts': 'import "app/file"; import "@old/file"',
    'tool/tsconfig.json': { extends: ['../config/second', 'external-config', '../absent'] },
    'tool/build.ts': 'import "app/file"',
    'client/tsconfig.json': { extends: ['../config/first', '../config/second'], compilerOptions: { baseUrl: '.' } },
    'client/lib/file.ts': '', 'client/start.ts': 'import "app/file"',
    'app/tsconfig.json': { extends: ['./loop', '../config/second'], compilerOptions: { paths: { 'app/*': ['src/*'] } } },
    'app/loop.json': { extends: ['./tsconfig'] }, 'app/src/file.ts': '', 'app/index.ts': 'import "app/file"',
  })
  assert.deepEqual(targets('ui/start.ts'), ['base/lib/file.ts'])
  assert.deepEqual(targets('tool/build.ts'), ['config/lib/file.ts'])
  assert.deepEqual(targets('client/start.ts'), ['client/lib/file.ts'])
  assert.deepEqual(targets('app/index.ts'), ['app/src/file.ts'])
})

test('TS scoped aliases, JSONC inheritance, ESM and CJS retain line evidence without counting duplicate file pairs', t => {
  const { graph, targets } = fixture(t, {
    'tsconfig.base.json': '{ // config\n"compilerOptions": {"baseUrl":".","paths":{"@/*":["missing/*","lib/*"],"@/ui/*":["ui/*"],},},}',
    'client/tsconfig.json': { extends: '../tsconfig.base' },
    'client/app.ts': [
      '// import "../lib/b"',
      'const fake = "require(\'../lib/b\')"',
      'import type {X} from "@/a"',
      'export { fn } from "../lib/a.js"',
      'const f = import("@/ui/view")',
      'const x = require("lib/a")',
      'import(name)',
      'import "../../outside"',
      'import "../test/fake"',
    ].join('\n'),
    'lib/a.ts': '', 'lib/b.ts': '', 'ui/view.tsx': '', 'lib/ui/view.tsx': '', 'test/fake.ts': '',
    'server/main.cts': 'import {type X} from "../lib/a.cjs"',
    'lib/a.cts': '',
  })
  assert.deepEqual(targets('client/app.ts'), ['lib/a.ts', 'test/fake.ts', 'ui/view.tsx'])
  assert.deepEqual(graph.edges.find(e => e.to === 'lib/a.ts').evidence.map(e => [e.kind, e.line]),
    [['type_import', 3], ['re_export', 4], ['require', 6]])
  assert.equal(graph.edges.find(e => e.to === 'ui/view.tsx').evidence[0].kind, 'dynamic_import')
  assert.deepEqual(targets('server/main.cts'), ['lib/a.cts'])
  assert.equal(graph.edges.filter(e => e.from === 'client/app.ts' && e.to === 'lib/a.ts').length, 1)
  assert.deepEqual(graph.edges.find(e => e.from === 'server/main.cts').evidence.map(e => e.kind), ['type_import'])
})

test('CommonJS calls only follow unshadowed require bindings', t => {
  for (const entry of ['boot.js', 'worker.ts']) {
    const { targets } = fixture(t, {
      [entry]: [
        'function load(require) { return require("./test/masked") }',
        'const read = ({ require }) => require("./test/masked")',
        '{ require("./test/masked"); const require = custom }',
        'function other(loader) { return require("./test/visible") }',
        'require("./test/outside")',
      ].join('\n'),
      'test/masked.ts': '', 'test/visible.ts': '', 'test/outside.ts': '',
    })
    assert.deepEqual(targets(entry), ['test/outside.ts', 'test/visible.ts'])
  }
})

test('workspace exports, package-only targets and declarations stay distinct, duplicate names are not guessed', t => {
  const { graph, targets } = fixture(t, {
    'packages/cli/package.json': { name: 'cli', dependencies: { '@app/unused': '*', '@app/core': '*' } },
    'packages/cli/main.ts': ['import "@app/core"', 'export * from "@app/core/api/foo"', 'import "@app/build"', 'import "dup"', 'import "@app/core/private"'].join('\n'),
    'packages/core/package.json': { name: '@app/core', exports: { '.': { import: './src/index.ts' }, './api/*': './src/*.js' } },
    'packages/core/src/index.ts': '', 'packages/core/src/foo.ts': '', 'packages/core/private.ts': '',
    'packages/building/package.json': { name: '@app/build', main: 'dist/index.js' },
    'packages/building/src/actual.ts': '',
    'packages/unused/package.json': { name: '@app/unused' }, 'packages/unused/src/index.ts': '',
    'packages/dup1/package.json': { name: 'dup' }, 'packages/dup1/index.js': '',
    'packages/dup2/package.json': { name: 'dup' }, 'packages/dup2/index.js': '',
  })
  assert.deepEqual(targets('packages/cli/main.ts'), ['packages/building','packages/core/src/foo.ts','packages/core/src/index.ts'])
  assert.deepEqual(graph.stats, { fileEdges: 2, packageEdges: 1, unmatched: 2 })
  assert.ok(!graph.edges.some(e => e.to.startsWith('packages/unused')))
})

test('Go resolves grouped and aliased imports by module boundary, never to an arbitrary file', t => {
  const { graph } = fixture(t, {
    'go.mod': 'module example.org/app\n',
    'cmd/main.go': 'package main\nimport (\n f "example.org/app/core"\n _ "example.org/app/nested"\n "fmt"\n)\n',
    'core/a.go': 'package core', 'core/b.go': 'package core',
    'nested/go.mod': 'module example.org/another', 'nested/start.go': 'package nested',
  })
  assert.deepEqual(graph.edges, [{ from: 'cmd/main.go', to: 'core', target: 'package',
    evidence: [{ kind: 'import', line: 3 }] }])
  assert.equal(graph.stats.packageEdges, 1)
  assert.equal(graph.stats.fileEdges, 0)
})

test('Python resolves src layouts, submodules, relative and multiline imports and explicitly imported test-like names, skipping strings', t => {
  const { targets, graph } = fixture(t, {
    'pyproject.toml': '[project]\nname="app"',
    'src/app/main.py': 'import app.util as util, os\nfrom . import worker\nfrom .data import (\n    model as m,\n)\n"""from app import ghost"""\nfrom app import test_bad\n',
    'src/app/worker.py': 'from .util import run\n', 'src/app/util.py': '',
    'src/app/data/model.py': 'from .. import worker', 'src/app/ghost.py': '', 'src/app/test_bad.py': '',
  })
  assert.deepEqual(targets('src/app/main.py'), ['src/app/data/model.py','src/app/test_bad.py','src/app/util.py','src/app/worker.py'])
  assert.deepEqual(targets('src/app/data/model.py'), ['src/app/worker.py'])
  assert.deepEqual(targets('src/app/worker.py'), ['src/app/util.py'])
  assert.equal(graph.edges.find(e => e.to === 'src/app/data/model.py').evidence[0].line, 4)
})

test('Rust resolves mod, crate, self, super, grouped use, renamed dependency paths and crate names', t => {
  const { targets, graph } = fixture(t, {
    'crates/app/Cargo.toml': '[package]\nname="app"\n[dependencies]\nhelper={path="../lib",package="core-lib"}',
    'crates/app/src/main.rs': 'mod network;\nuse crate::network::{client::Client, server::Server};\nuse helper::Something;\n',
    'crates/app/src/network/mod.rs': 'mod client; pub use self::server::Server;',
    'crates/app/src/network/client.rs': 'use super::server::Server; use core_lib::Foo;',
    'crates/app/src/network/server.rs': '',
    'crates/lib/Cargo.toml': '[package]\nname = "core-lib"\n[lib]\npath = "src/custom.rs"',
    'crates/lib/src/custom.rs': '',
  })
  assert.deepEqual(targets('crates/app/src/main.rs'), ['crates/app/src/network/client.rs','crates/app/src/network/mod.rs','crates/app/src/network/server.rs','crates/lib/src/custom.rs'])
  assert.deepEqual(targets('crates/app/src/network/client.rs'), ['crates/app/src/network/server.rs','crates/lib/src/custom.rs'])
  assert.deepEqual(targets('crates/app/src/network/mod.rs'), ['crates/app/src/network/client.rs','crates/app/src/network/server.rs'])
  assert.ok(graph.edges.some(e => e.evidence[0].kind === 'module'))
})

test('Vue and Svelte import evidence uses page line numbers and ignores markup', t => {
  const { graph } = fixture(t, {
    'view/Page.vue': '<template>import "../data/fake"</template>\n<script setup lang="ts">\nimport "../data/main"\n</script>',
    'view/Page.svelte': '<!--<script>import "../data/fake"</script>-->\n<script>import "../data/main"</script>',
    'data/main.ts': '', 'data/fake.ts': '',
  })
  assert.deepEqual(graph.edges.map(e => [e.to, e.evidence[0].line]).sort(), [['data/main.ts', 2], ['data/main.ts', 3]])
})

test('Java and Kotlin explicit imports use unique declared names across source roots, not directory guesses', t => {
  const { targets, graph } = fixture(t, {
    'api/Start.java': 'package app; import static lib.Tools.run; import lib.*; import lib.Dup; class Start {}',
    'api/View.kt': 'package app\nimport lib.Tools as T\nimport lib.save\nclass View',
    'common/Misc.java': 'package lib; class Tools { static void run() {} }',
    'common/Storage.kt': 'package lib\nfun save() {}',
    'first/Dup.java': 'package lib; class Dup {}',
    'second/Dup.java': 'package lib; class Dup {}',
  })
  assert.deepEqual(targets('api/Start.java'), ['common/Misc.java'])
  assert.deepEqual(targets('api/View.kt'), ['common/Misc.java', 'common/Storage.kt'])
  assert.equal(graph.stats.unmatched, 2)
})

test('import resolution includes example directories and type-only imports', t => {
  const { graph } = fixture(t, {
    'client/examples/main.ts': 'import "../../demo-target/start"',
    'client/a.ts': 'import type { Note } from "../core/note"',
    'client/b.ts': 'import type { Note } from "../core/note"',
    'client/c.ts': 'import type { Note } from "../core/note"',
    'client/d.ts': 'import { makeNote } from "../core/note"',
    'core/note.ts': 'export interface Note {}\nexport function makeNote() {}',
    'demo-target/start.ts': '',
  })
  assert.equal(graph.stats.fileEdges, 5)
})

test('project references select the source config by include, exclude and explicit files, without leaking aliases', t => {
  const { targets } = fixture(t, {
    'web/tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }, { path: './node' }] },
    'web/tsconfig.app.json': { extends: './base', exclude: ['src/tools'], references: [{ path: './tsconfig.json' }] },
    'web/base.json': { include: ['src/**/*.ts', 'src/**/*.vue'], compilerOptions: { paths: { '@/*': ['./src/*'] } } },
    'web/node/tsconfig.json': { files: ['../config.ts'], compilerOptions: { paths: { '@/*': ['./*'] } } },
    'web/src/main.ts': 'import "@/lib"; import("@/pages/Home.vue")',
    'web/src/pages/Home.vue': '<script setup lang="ts">import "@/lib"</script>',
    'web/src/tools/a.ts': 'import "@/lib"',
    'web/config.ts': 'import "@/lib"',
    'web/other.ts': 'import "@/lib"',
    'web/src/lib.ts': '', 'web/node/lib.ts': '',
  })
  assert.deepEqual(targets('web/src/main.ts'), ['web/src/lib.ts', 'web/src/pages/Home.vue'])
  assert.deepEqual(targets('web/src/pages/Home.vue'), ['web/src/lib.ts'])
  assert.deepEqual(targets('web/config.ts'), ['web/node/lib.ts'])
  assert.deepEqual(targets('web/src/tools/a.ts'), [])
  assert.deepEqual(targets('web/other.ts'), [])
})

test('conflicting project reference aliases are not resolved by array position', t => {
  const app = target => ({ include: ['src'], compilerOptions: { paths: { '@lib': [target] } } })
  const { targets } = fixture(t, {
    'tsconfig.json': { files: [], references: [{ path: './a.json' }, { path: './b.json' }] },
    'a.json': app('a.ts'), 'b.json': app('b.ts'), 'a.ts': '', 'b.ts': '',
    'src/run.ts': 'import "@lib"',
  })
  assert.deepEqual(targets('src/run.ts'), [])
})

test('tsx imports require a local helper binding and the current module URL', t => {
  const { targets } = fixture(t, {
    'bin/start.mjs': [
      'const { tsImport } = await import("tsx/esm/api")',
      'await tsImport("../cli/main.ts", import.meta.url)',
      'await tsImport("../cli/skip.ts", base)',
    ].join('\n'),
    'bin/custom.mjs': 'const { tsImport } = await import("custom"); await tsImport("../cli/skip.ts", import.meta.url)',
    'cli/main.ts': '', 'cli/skip.ts': '',
  })
  assert.deepEqual(targets('bin/start.mjs'), ['cli/main.ts'])
  assert.deepEqual(targets('bin/custom.mjs'), [])
})

test('aliased constructor imports retain the original import site without extra file edges', t => {
  const { graph } = fixture(t, {
    'ui/package.json': { name: 'ui' },
    'client/package.json': { name: 'client' },
    'client/scripts/build.ts': 'import { Component } from "../../ui"\nnew Component()',
    'client/a.ts': 'import { type Props, color } from "../ui"\ncolor()',
    'client/z.ts': 'import { type Props, Component as View } from "../ui"\nnew View()',
    'ui/index.ts': 'export class Component {}\nexport interface Props {}\nexport function color() {}',
  })
  assert.equal(graph.edges.length, 3)
  const edge = graph.edges.find(e => e.from === 'client/z.ts')
  assert.equal(edge.to, 'ui/index.ts')
  assert.deepEqual(edge.evidence, [{ kind: 'import', line: 1 }])
})

test('tsx loader aliases resolve only after a real value binding in the same scope', t => {
  const { targets } = fixture(t, {
    'boot/direct.mjs': 'import {tsImport} from "tsx/esm/api"; await tsImport("../logic/a.ts", import.meta.url)',
    'boot/rename.mts': [
      'import {tsImport as open} from "tsx/esm/api"',
      'await open("../logic/a.ts", import.meta.url)',
      'function unrelated(open) { open("../logic/b.ts", import.meta.url) }',
      'await tsImport("../logic/b.ts", import.meta.url)',
    ].join('\n'),
    'boot/late.mjs': [
      'open("../logic/b.ts", import.meta.url)',
      'const {tsImport: open} = await import("tsx/esm/api")',
      'await open("../logic/a.ts", import.meta.url)',
      'await open("../logic/b.ts", otherBase)',
    ].join('\n'),
    'boot/types.ts': 'import type {tsImport as open} from "tsx/esm/api"; open("../logic/a.ts", import.meta.url)',
    'boot/other.ts': 'import {tsImport as open} from "other"; open("../logic/a.ts", import.meta.url)',
    'logic/a.ts': '', 'logic/b.ts': '',
  })
  for (const file of ['direct.mjs', 'rename.mts', 'late.mjs']) assert.deepEqual(targets('boot/' + file), ['logic/a.ts'])
  for (const file of ['types.ts', 'other.ts']) assert.deepEqual(targets('boot/' + file), [])
})

test('tsx results may be assigned in the binding block without accepting nested or shadowed calls', t => {
  const { targets } = fixture(t, {
    'driver.ts': [
      'import {tsImport as load} from "tsx/esm/api"',
      'const data = await load("./data.ts", import.meta.url)',
      'const nested = async (load) => await load("./other.ts", import.meta.url)',
      'const wrong = await load("./other.ts", location.href)',
    ].join('\n'),
    'data.ts': '', 'other.ts': '',
  })
  assert.deepEqual(targets('driver.ts'), ['data.ts'])
})

test('Python package re-exports respect literal __all__, aliases and lexical scope', t => {
  const { graph } = fixture(t, {
    'shapes/__init__.py': [
      'from .curves import arc as draw',
      'from .config import setup as setup',
      'def load():',
      '    from .optional import draw',
      '__all__ = ("draw",)',
    ].join('\n'),
    'shapes/curves.py': '', 'shapes/config.py': '', 'shapes/optional.py': '',
    'other/__init__.py': 'from .curves import arc as arc',
    'other/curves.py': '',
    'private/__init__.py': 'from .curves import arc\n__all__ = exported_names()',
    'private/curves.py': '',
  })
  assert.deepEqual(Object.fromEntries(graph.edges.map(e => [e.to, e.evidence[0].kind])), {
    'shapes/curves.py': 're_export', 'shapes/config.py': 'import', 'shapes/optional.py': 'import',
    'other/curves.py': 're_export', 'private/curves.py': 'import',
  })
})
