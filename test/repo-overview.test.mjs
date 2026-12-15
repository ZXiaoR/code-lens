import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildRepoIndex } from '../server/code/repo-index.ts'
import { resolveManifestEntry } from '../server/code/repo-entries.ts'
import { scanRepoStatic } from '../server/code/repo-scan.ts'

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-entries-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
  return buildRepoIndex(root)
}

function scan(t, files) {
  return scanRepoStatic(fixture(t, files)).home
}

test('scanRepoStatic skips governance notices, unwraps HTML taglines and falls back to subpackage descriptions', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-static-overview-'))
  try {
    fs.writeFileSync(
      path.join(tmpRepo, 'README.md'),
      [
        '# Pi Monorepo',
        '',
        '[![CI](https://example.com/badge.svg)](https://example.com)',
        '<p align="center"><img src="logo.png" /></p>',
        '',
        'New issues and PRs from new contributors are auto-closed by default. Maintainers review auto-closed issues daily. See CONTRIBUTING.md.',
        '',
        '> [!IMPORTANT]',
        '> Please read CONTRIBUTING.md before opening pull requests.',
        '',
        '<p align="center">Pi 是一套面向终端与本地工程协作的多包 Agent 运行时系统，负责会话管理、工具编排与模型适配。</p>',
      ].join('\n'),
    )
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), JSON.stringify({ name: 'pi-root', private: true }))

    const writePkg = (relDir, pkgJson, files) => {
      const absDir = path.join(tmpRepo, relDir)
      fs.mkdirSync(absDir, { recursive: true })
      fs.writeFileSync(path.join(absDir, 'package.json'), JSON.stringify(pkgJson))
      for (const [relFile, code] of Object.entries(files)) {
        const full = path.join(absDir, relFile)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, code)
      }
    }

    writePkg(
      'packages/coding-agent',
      {
        name: '@pi/coding-agent',
        description: '终端交互 CLI 与会话入口编排',
        main: './dist/main.js',
        dependencies: { '@pi/agent': 'workspace:*', '@pi/ai': 'workspace:*' },
      },
      {
        'src/main.ts': "export function main() { return 'ok' }\n",
        'src/types.ts': 'export interface SessionOpts { id: string }\n',
      },
    )
    writePkg(
      'packages/coding-agent/install-lock',
      { name: 'install-lock-helper', description: '嵌套锁目录不应成为顶层子包' },
      { 'index.ts': 'export const lock = true\n' },
    )
    writePkg(
      'packages/agent',
      {
        name: '@pi/agent',
        description: 'Agent 执行循环与工具调度核心',
        dependencies: { '@pi/ai': 'workspace:*' },
      },
      { 'src/index.ts': 'export function runLoop() { return 1 }\n' },
    )
    writePkg(
      'packages/ai',
      { name: '@pi/ai', description: '统一大模型协议与多提供商运行时适配' },
      {
        'src/types.ts': 'export type ModelId = string\n',
        'src/runtime.ts': "import type { ModelId } from './types.js'\nexport function callAi(m: ModelId) { return m }\n",
      },
    )

    const info = scanRepoStatic(tmpRepo).home
    assert.match(info.summary, /面向终端与本地工程协作的多包 Agent 运行时系统/)
    assert.doesNotMatch(info.summary, /auto-closed|CONTRIBUTING\.md|badge\.svg|<img/)

    fs.writeFileSync(
      path.join(tmpRepo, 'README.md'),
      '# pi\n\nNew issues and PRs from new contributors are auto-closed by default. See CONTRIBUTING.md.\n\n## Installation\n\nnpm install pi\n',
    )
    const fallbackInfo = scanRepoStatic(tmpRepo).home
    assert.doesNotMatch(fallbackInfo.summary, /auto-closed|CONTRIBUTING|npm install/)
    assert.match(fallbackInfo.summary, /coding-agent.*终端交互 CLI 与会话入口编排/)
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true })
  }
})

test('Python distribution scripts survive a packaging manifest and select existing local modules only', t => {
  const info = scan(t, {
    'runtime/package.json': '{"name":"build-only"}',
    'runtime/pyproject.toml': '[project]\nname = "runtime-sdk"\ndescription = "Runtime distribution"\n[project.scripts]\ntool = "pkg:main"\nmissing = "ghost:main"\n[next]\nskip = "extra:main"',
    'runtime/src/pkg/__init__.py': 'def main(): pass',
    'runtime/src/extra.py': '',
    'library/pyproject.toml': '[project]\nname = "library"',
    'library/src/lib.py': '',
  })
  assert.match(info.summary, /runtime-sdk（Runtime distribution）/)
})

test('only declared script targets in a test directory enter the symbol index', t => {
  const info = scanRepoStatic(fixture(t, {
    'pyproject.toml': '[project.gui-scripts]\nshow = "tests.viewer:start"\n[next]\nskip = "tests.extra:main"',
    'tests/viewer.py': 'def start(): pass',
    'tests/extra.py': 'def unused(): pass',
  }))
  assert.deepEqual(info.factPage().items.map(item => item.name), ['start'])
})

test('product introductions survive release-related wording and manifest prose bypasses README cleanup', t => {
  const description = 'To detect unreleased changes since the last release, this tool compares signed tags.'
  for (const text of ['# Tag monitor\n\n' + description, '# Check your releases\n\n' + description]) {
    assert.equal(scan(t, { 'README.md': text, 'src/run.ts': '' }).summary, description)
  }
  const tagline = 'Changelog generator for release teams'
  assert.equal(scan(t, { 'README.md': '# Changelog Manager\n\n' + tagline, 'go.ts': '' }).summary, tagline)
  for (const text of [description, '开发工具', tagline]) {
    assert.equal(scan(t, { 'package.json': JSON.stringify({ description: text }), 'launch.ts': '' }).summary, text)
  }
  const info = scan(t, { 'README.md': '# Viewer\n\n## Rotate keys\nRun the maintenance job below.\n\n```sh\nrotate\n```',
    'package.json': '{"description":"An image viewer"}', 'launch.ts': '' })
  assert.equal(info.summary, 'An image viewer')
})

test('manifest lookup cannot rewrite a package prefix or guess between source candidates, and output mapping preserves source directories', t => {
  const info = fixture(t, {
    'lib/alpha/package.json': '{"bin":{"render":"./go.js","skip":"./dist/tool.js","escape":"../outside.js"}}',
    'lib/alpha/go.ts': '', 'lib/alpha/src/tool.ts': '', 'lib/alpha/src/tool.tsx': '',
    'src/alpha/package.json': '{}', 'src/alpha/go.ts': '', 'lib/outside.ts': '',
  })
  assert.equal(resolveManifestEntry(info, 'lib/alpha', './go.js', true), 'lib/alpha/go.ts')
  assert.equal(resolveManifestEntry(info, 'lib/alpha', './dist/tool.js', true), undefined)
  assert.equal(resolveManifestEntry(info, 'lib/alpha', '../outside.js', true), undefined)
  const nested = fixture(t, { 'package.json': '{"bin":{"other":"dist/child/run.js"}}',
    'src/child/package.json': '{}', 'src/child/run.ts': '' })
  assert.equal(resolveManifestEntry(nested, '.', 'dist/child/run.js', true), undefined)

  for (const dir of ['bundle', 'esm', 'cjs', 'bin', 'cli']) {
    const files = { 'package.json': JSON.stringify({ bin: { sync: './dist/' + dir + '/sync.js' } }), 'src/sync.ts': '' }
    assert.equal(resolveManifestEntry(fixture(t, files), '.', './dist/' + dir + '/sync.js', true), 'src/sync.ts')
    const nestedSrc = 'src/' + dir + '/sync.ts'
    assert.equal(resolveManifestEntry(fixture(t, { ...files, [nestedSrc]: '' }), '.', './dist/' + dir + '/sync.js', true), nestedSrc)
  }
})
