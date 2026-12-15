import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeSourceAstSync, detectGrammarForPath, warmAstForPath, computeIndentFoldRanges } from '../server/code/ast.ts'
import { buildFileSkeleton, chunkSourceIntoBlocks, createDelimiterScanner,
  extractAtomicUnits, formatNumberedBlock, isAnnotationAlignedToAtoms } from '../server/code/chunker.ts'
import { sourceCases } from './fixtures/source-cases.mjs'

function assertCoverage(items, lines, label) {
  assert.ok(items.length > 0, label)
  assert.equal(items[0].startLine, 1, label)
  assert.equal(items.at(-1).endLine, lines.length, label)
  items.forEach((item, index) => {
    assert.ok(item.endLine >= item.startLine, label)
    if (index) assert.equal(item.startLine, items[index - 1].endLine + 1, label)
  })
}

test('source facts, atom coverage, sections and reader skeletons stay consistent across 15 language and fallback cases', async () => {
  for (const { path, content } of sourceCases) {
    await warmAstForPath(path)
    const lines = content.split('\n')
    const ast = analyzeSourceAstSync(content, path)
    const factsBefore = JSON.stringify(ast)
    const atoms = extractAtomicUnits(lines, path)
    const blocks = chunkSourceIntoBlocks(lines, path)
    assert.equal(ast.hasAst, !path.endsWith('.unknown'), path)
    assertCoverage(atoms, lines, path)
    assertCoverage(blocks, lines, path)
    assert.equal(JSON.stringify(ast), factsBefore, 'Chunking must not mutate cached AST facts: ' + path)
    ast.foldRanges.forEach(([start, end]) => assert.ok(start >= 1 && end > start && end <= lines.length, path))
    for (const block of blocks) {
      assert.equal(block.code, lines.slice(block.startLine - 1, block.endLine).join('\n'), path)
      assert.match(formatNumberedBlock(block), new RegExp(`L${block.startLine}\\|`))
    }
    const skeleton = buildFileSkeleton(content, path)
    assert.equal(skeleton.totalCount, skeleton.segments.filter(segment => segment.pending).length, path)
    assert.equal(isAnnotationAlignedToAtoms(skeleton.segments, lines, path, skeleton.totalCount), true, path)
    const invalid = structuredClone(skeleton.segments); invalid[0].startLine++
    assert.equal(isAnnotationAlignedToAtoms(invalid, lines, path, skeleton.totalCount), false, path)
  }
})

test('AST and lexical fallback both keep class overloads attached and complete long-function phases', () => {
  for (const path of ['class.ts', 'class.unknown']) {
    const content = sourceCases.find(item => item.path === path).content
    const lines = content.split('\n'), atoms = extractAtomicUnits(lines, path)
    assert.equal(atoms.length, 8)
    for (let index = 0; index < 8; index++) {
      const code = lines.slice(atoms[index].startLine - 1, atoms[index].endLine).join('\n')
      assert.match(code, new RegExp(`work${index}\\(input: string\\): number;`))
      assert.match(code, new RegExp(`work${index}\\(input: number\\): number;`))
      assert.match(code, /input: string \| number/)
      assert.equal(atoms[index].scope.symbol, 'Agent')
    }
    const blocks = chunkSourceIntoBlocks(lines, path)
    assert.deepEqual(blocks.map(block => block.parentGroup.partIndex), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.ok(blocks.every(block => block.parentGroup.partCount === 8))
  }
  for (const path of ['large.ts', 'large.unknown']) {
    const content = sourceCases.find(item => item.path === path).content
    const lines = content.split('\n'), atoms = extractAtomicUnits(lines, path)
    assert.ok(atoms.length > 1)
    assertCoverage(atoms, lines, path)
    assert.ok(atoms.every(atom => atom.scope.symbol === 'process'))
    assert.ok(atoms.slice(1).every(atom => !/^\s*}\s*$/.test(lines[atom.startLine - 1])), 'Never strand a closing brace')
  }
})

test('grammar detection, concurrent warm-up and unknown-extension folding preserve their separate behavior', async () => {
  assert.equal(detectGrammarForPath('FILE.TSX'), 'tsx')
  assert.equal(detectGrammarForPath('service.go'), 'go')
  assert.equal(detectGrammarForPath('unknown.extension'), null)
  await Promise.all(Array.from({ length: 5 }, () => warmAstForPath('Example.java')))
  const { content } = sourceCases.find(item => item.path === 'Example.java')
  const result = analyzeSourceAstSync(content, 'Example.java')
  assert.equal(result.hasAst, true)
  assert.ok(result.outline.some(symbol => symbol.name === 'Example'))
  const fallback = sourceCases.find(item => item.path === 'indent.unknown')
  assert.deepEqual(analyzeSourceAstSync(fallback.content, fallback.path).foldRanges, computeIndentFoldRanges(fallback.content.split('\n')))
})

test('AST cache reuses serializable facts, separates grammars and safely evicts old parses', () => {
  const source = 'export function cacheFixture(value: number) { return value + 793 }'
  const first = analyzeSourceAstSync(source, 'cache.ts')
  assert.equal(analyzeSourceAstSync(source, 'renamed.ts'), first)
  assert.notEqual(analyzeSourceAstSync(source, 'cache.js'), first)
  const serialized = JSON.parse(JSON.stringify(first))
  for (let i = 0; i < 50; i++) analyzeSourceAstSync(`export function evict${i}() { return ${i} }`, 'other.ts')
  const parsedAgain = analyzeSourceAstSync(source, 'cache.ts')
  assert.notEqual(parsedAgain, first)
  assert.deepEqual(JSON.parse(JSON.stringify(parsedAgain)), serialized)
})

test('delimiter scanners keep multiline, template and regex state local to each source', () => {
  const first = createDelimiterScanner(), second = createDelimiterScanner()
  assert.deepEqual(first('/* } ('), { braceDelta: 0, parenDelta: 0, startedInMultiline: false })
  assert.deepEqual(second('if (value) {'), { braceDelta: 1, parenDelta: 0, startedInMultiline: false })
  assert.deepEqual(first('*/ const text = `hello {'), { braceDelta: 0, parenDelta: 0, startedInMultiline: true })
  assert.deepEqual(second('}'), { braceDelta: -1, parenDelta: 0, startedInMultiline: false })
  assert.deepEqual(first('}`'), { braceDelta: 0, parenDelta: 0, startedInMultiline: true })
  assert.deepEqual(second('const ok = /[{}()]/.test(text)'), { braceDelta: 0, parenDelta: 0, startedInMultiline: false })
})

test('Bash and Ruby heredocs retain syntax trees, folds and function blocks', async () => {
  const { extractFileSymbols } = await import('../web/src/lib/symbolJump.ts')
  const shellScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'print_usage() {',
    '  cat <<EOF',
    'Usage: run.sh [build|check]',
    'EOF',
    '}',
    '',
    'run_task() {',
    '  case "${1:-}" in',
    '    build) echo "building" ;;',
    '    *) print_usage ;;',
    '  esac',
    '}',
    '',
    'run_task "$@"',
  ].join('\n')
  const rubyHeredoc = [
    'BANNER = <<~TEXT',
    '  hello',
    'TEXT',
    'def greet(name)',
    '  puts "#{BANNER}: #{name}"',
    'end',
  ].join('\n')

  for (const [relPath, content] of [['scripts/deploy.sh', shellScript], ['scripts/tool.rb', rubyHeredoc]]) {
    await warmAstForPath(relPath)
    const lines = content.split('\n')
    const ast = analyzeSourceAstSync(content, relPath)
    assert.equal(ast.hasAst, true, relPath)
    assert.ok(ast.foldRanges.length > 0, relPath)
    const blocks = chunkSourceIntoBlocks(lines, relPath)
    assertCoverage(blocks, lines, relPath)
    const skeleton = buildFileSkeleton(content, relPath)
    assert.equal(isAnnotationAlignedToAtoms(skeleton.segments, lines, relPath, skeleton.totalCount), true, relPath)
  }

  const shellBlocks = chunkSourceIntoBlocks(shellScript.split('\n'), 'scripts/deploy.sh')
  assert.ok(shellBlocks.some(b => b.symbol === 'print_usage'))
  assert.ok(shellBlocks.some(b => b.symbol === 'run_task'))
  const symbols = extractFileSymbols(shellScript, [])
  assert.deepEqual(symbols.outline.map(s => s.name), ['print_usage', 'run_task'])
})
