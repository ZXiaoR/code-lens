import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeSourceAstSync, warmAstForPath } from '../server/code/ast.ts'
import { extractImports } from '../server/code/references/extract.ts'
import { buildFileSkeleton, chunkSourceIntoBlocks, extractAtomicUnits, isAnnotationAlignedToAtoms } from '../server/code/chunker.ts'

async function read(file, source) {
  await warmAstForPath(file)
  const lines = source.split('\n')
  const ast = analyzeSourceAstSync(source, file)
  const atoms = extractAtomicUnits(lines, file)
  const blocks = chunkSourceIntoBlocks(lines, file)
  const { segments, totalCount } = buildFileSkeleton(source, file)
  for (const spans of [atoms, blocks, segments]) {
    let next = 1
    for (const span of spans) {
      assert.equal(span.startLine, next, file)
      assert.ok(span.endLine >= next, file)
      next = span.endLine + 1
    }
    assert.equal(next, lines.length + 1, file)
  }
  assert.equal(blocks.map(b => b.code).join('\n'), source, file)
  assert.equal(isAnnotationAlignedToAtoms(segments, lines, file, totalCount), true, file)
  assert.equal(totalCount, segments.filter(s => s.pending).length)
  return { ast, atoms, blocks, segments, totalCount }
}

test('only proven imports can suppress reading, including same-line declarations and trailing comments', async () => {
  for (const [file, prefix, call] of [
    ['module.ts', "import { ping } from './port';", 'ping(7)'],
    ['module.js', "import { send } from './net';", 'send(4)'],
    ['module.py', 'import os;', 'print(os.getcwd())'],
  ]) {
    const mixed = await read(file, prefix + ' ' + call)
    assert.equal(mixed.totalCount, 1, file)
    const separate = await read(file, prefix + '\n' + call)
    assert.equal(separate.blocks[0].kind, 'import')
    assert.equal(separate.totalCount, 1)
  }
  const unicode = await read('names.ts', 'function calc总数() {}')
  assert.equal(unicode.ast.outline[0].name, 'calc总数')
  assert.equal(unicode.blocks[0].symbol, 'calc总数')
  const pair = await read('pair.ts', 'function alpha() {} function beta() {}')
  assert.deepEqual(pair.blocks[0].memberSymbols, ['alpha', 'beta'])
  const trailing = await read('trailing.js', 'function first() {\n return 3\n} // end\n/** second */\nfunction second() {}')
  assert.equal(trailing.blocks[0].endLine, 3)
  assert.equal(trailing.blocks[1].startLine, 4)
})

test('unknown text and short executable statements stay available for section reading', async () => {
  for (const [file, code] of [
    ['a.sql','DELETE FROM items WHERE id = 3;\nUPDATE records SET active = 1;'],
    ['Dockerfile','FROM node:22\nCOPY . /srv\nRUN npm ci\n'],
    ['ui.css','.main { color: red }'], ['build.rb', 'puts "hi"'], ['x.py','counter += 1'],
    ['data.xml','<root>abc</root>'], ['data.json', '{"version":1}'],
    ['x.other','use something; start()'], ['x.txt','arbitrary text'], ['x.ts','let state = other.value'],
  ]) {
    const result = await read(file,code)
    assert.ok(result.totalCount > 0, file)
    assert.ok(!result.segments.some(s => s.title.startsWith('静态常量')), file)
  }
  assert.equal((await read('a.ts','// a note')).totalCount, 0)
  assert.equal((await read('a.ts','const limit = 10')).totalCount, 0)
})

const declarations = {
  ts: 'export function NAME(n: number) { return n + 1 }',
  js: 'export const NAME = n => n + 1',
  tsx: 'function NAME() { return <span/> }',
  py: 'def NAME(n):\n    return n + 1',
  go: 'func NAME(n int) int { return n + 1 }',
  rs: 'pub fn NAME(n: i32) -> i32 { n + 1 }',
  java: 'int NAME(int n) { return n + 1; }',
  c: 'int NAME(int n) { return n + 1; }',
  cpp: 'int NAME(int n) { return n + 1; }',
  cs: 'int NAME(int n) { return n + 1; }',
  rb: 'def NAME(n)\n  n + 1\nend',
  php: 'function NAME($n) { return $n + 1; }',
  kt: 'fun NAME(n: Int): Int { return n + 1 }',
  swift: 'func NAME(_ n: Int) -> Int { return n + 1 }',
  scala: 'def NAME(n: Int): Int = n + 1',
  dart: 'int NAME(int n) { return n + 1; }',
  lua: 'function NAME(n)\n  return n + 1\nend',
  zig: 'pub fn NAME(n: i32) i32 { return n + 1; }',
  ex: 'def NAME(n), do: n + 1',
  ml: 'let NAME n = n + 1',
  sol: 'function NAME(uint n) public pure returns (uint) { return n + 1; }',
  sh: 'NAME() {\n  echo ok\n}',
}
const wrappers = {
  cpp: 'namespace sample {\nBODY\n}', cs: 'namespace Outer {\nclass Box {\nBODY\n}\n}',
  java: 'class Small {\nBODY\n}', scala: 'object MathUtils {\nBODY\n}',
  go: 'package sample\nBODY', php: '<?php\nBODY', sol: 'contract MathUtils {\nBODY\n}',
  ex: 'defmodule Sample do\nBODY\nend',
}

test('language adapters recover named declarations and outline positions across programming grammars', async () => {
  for (const [ext, template] of Object.entries(declarations)) {
    const file = 'calc.' + ext
    const make = names => (wrappers[ext] || 'BODY').replace('BODY', names.map(n => template.replace('NAME', n)).join('\n\n'))
    const shape = []
    for (const names of [['alpha', 'bravo'], ['shifted', 'measure']]) {
      const code = make(names)
      const { ast, blocks } = await read(file, code)
      assert.ok(ast.hasAst && !ast.hasErrors, file)
      const outline = []
      extractImports(file, code, outline)
      for (const name of names) {
        const line = code.split('\n').findIndex(s => s.includes(name)) + 1
        assert.ok(ast.outline.some(item => item.name === name && item.line === line && item.kind === 'fn'), file + ' ' + name)
        assert.ok(outline.some(item => item.name === name && item.line === line && item.kind === 'fn'), 'repo: ' + file + ' ' + name)
        assert.ok(blocks.some(b => b.symbol === name && b.startLine <= line && b.endLine >= line), file + ' ' + name)
      }
      shape.push(blocks.map(b => [b.kind, b.startLine, b.endLine]))
    }
    assert.deepEqual(shape[0], shape[1], file)
  }
})

test('structured formats use keys, elements, rules and statements as distinct sections', async () => {
  for (const [file, source] of [
    ['config.json', '{\n  "colors": {"red": 1},\n  "fonts": ["sans"]\n}'],
    ['config.yaml', 'first:\n  enabled: true\nsecond:\n  count: 2'],
    ['config.toml', '[first]\nenabled = true\n[second]\ncount = 2'],
    ['ui.css', '.list { color: red; }\n.detail { color: green; }'],
    ['ui.scss', '$size: 2px;\n.list { width: $size; }'],
    ['read.sql', "SELECT 'a;b';\nSELECT 2;"],
    ['config.xml', '<root>\n  <first>Text</first>\n  <second>Other</second>\n</root>'],
    ['Dockerfile', 'FROM node:22\nCMD ["node","app.js"]'],
  ]) {
    const { ast, totalCount } = await read(file, source)
    assert.ok(ast.hasAst && !ast.hasErrors, file)
    assert.equal(totalCount, 2, file)
  }
})

test('component scripts and styles retain original lines, comments cannot inject declarations', async () => {
  for (const file of ['Card.vue', 'Page.svelte', 'page.html']) {
    const tag = file.endsWith('html') ? '<script type="module">' : '<script lang="ts">'
    const type = file.endsWith('html') ? '' : ': number'
    const template = file.endsWith('vue') ? '<template><div>Hello</div></template>' : '<div>Hello</div>'
    const source = [
      '<!-- <script>function phantom() {}</script> -->', template, tag,
      'function initial(count' + type + ') {', '  return count + 1', '}',
      'function renderView() {', '  return initial(3)', '}', '</script>',
      '<style>', '.first { color: red; }', '.second { color: blue; }', '</style>',
    ].join('\r\n')
    const { ast, blocks } = await read(file, source)
    assert.ok(ast.hasAst && !ast.hasErrors, file)
    assert.deepEqual(ast.embeddedLanguages, [
      { startLine: 4, endLine: 9, language: file.endsWith('html') ? 'javascript' : 'typescript' },
      { startLine: 12, endLine: 13, language: 'css' },
    ], file)
    assert.deepEqual(ast.outline.map(s => [s.name, s.line]), [['initial', 4], ['renderView', 7]], file)
    assert.ok(ast.context.references.some(r => r.name === 'initial' && r.line === 8), file)
    assert.ok(ast.foldRanges.some(([a, b]) => a === 4 && b === 6), file)
    for (const name of ['initial', 'renderView', '.first', '.second']) {
      assert.ok(blocks.some(b => b.symbol === name), file + ' ' + name)
    }
  }
})

test('large functions, nested loops and single-method classes split without blank lines or partial statements', async () => {
  const { planAnalysisBatches, prepareAnalysisContext } = await import('../server/analysis/context.ts')
  const body = Array.from({ length: 1800 }, (_, i) => '  console.log("input at index number ' + i + '");').join('\n')
  for (const source of ['function main() {\n' + body + '\n}',
    'class Demo {\n  work() {\n    while (running) {\n' + body + '\n    }\n  }\n}']) {
    const { blocks } = await read('worker.ts', source)
    assert.ok(blocks.length > 1)
    for (const [i, block] of blocks.entries()) {
      assert.equal(block.parentGroup.partIndex, i + 1)
      assert.equal(block.parentGroup.partCount, blocks.length)
      assert.ok(block.code.length <= 6000)
      if (i) assert.match(block.code, /^  console\.log/)
    }
    const bundle = await prepareAnalysisContext({ content: source, relPath: 'worker.ts', blocks })
    const batches = planAnalysisBatches(bundle, blocks, '精读')
    assert.deepEqual(batches.flatMap(b => b.batch.map(item => item.id)), blocks.map(b => b.id))
    assert.equal(isAnnotationAlignedToAtoms([{ startLine: 1, endLine: source.split('\n').length }],
      source.split('\n'), 'worker.ts', 1), false)
  }
  const literal = 'function format() {\n  return `' + 'unbroken\n'.repeat(200) + '`\n}'
  assert.equal((await read('format.js', literal)).blocks.length, 1)
})

test('large collections and wide lines keep complete items within the reading budget', async () => {
  const data = Array.from({ length: 800 }, (_, i) => ({ value: i }))
  for (const [file, source] of [
    ['items.json', JSON.stringify(data, null, 2)],
    ['catalog.html', '<ul>\n' + data.map(item => '<li>' + item.value + '</li>').join('\n') + '\n</ul>'],
    ['runner.py', 'def run():\n' + data.map(item => '    print(' + item.value + ')').join('\n')],
    ['items.yaml', data.map(item => '- value: ' + item.value).join('\n')],
    ['wide.ts', Array.from({ length: 32 }, (_, i) => 'const v' + i + ' = "' + 'a'.repeat(700) + '"').join('\n')],
  ]) {
    const { blocks } = await read(file, source)
    assert.ok(blocks.length > 1 && blocks.length < 100, file)
    for (const block of blocks) assert.ok(block.code.length <= 6000 && block.endLine - block.startLine < 96, file)
  }
})

test('partial parses and text fallback never claim syntax certainty or silently skip executable lines', async () => {
  const partial = await read('unfinished.ts', 'import { work } from "./next"\nfunction go( {\n work(4)')
  assert.ok(partial.ast.hasAst && partial.ast.hasErrors)
  assert.ok(partial.segments.every(s => s.pending))
  const unknown = await read('guide.unknown', 'import module; execute()')
  assert.equal(unknown.ast.hasAst, false)
  assert.equal(unknown.totalCount, 1)
  assert.equal(isAnnotationAlignedToAtoms([{ startLine: 1, endLine: 1 }], ['start()'], 'entry.js', 0), false)
})
