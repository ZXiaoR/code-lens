import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { beforeEach, afterEach } from 'node:test'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { fileURLToPath } from 'node:url'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'DOMParser']) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const frames = new Map(); let frameId = 0
const raf = callback => { frames.set(++frameId, callback); return frameId }
globalThis.requestAnimationFrame = window.requestAnimationFrame = raf
globalThis.cancelAnimationFrame = window.cancelAnimationFrame = id => frames.delete(id)
globalThis.localStorage = window.localStorage
globalThis.CSS = { escape: value => value.replace(/[^\w-]/g, '\\$&') }
const scrolled = []
HTMLElement.prototype.scrollIntoView = function (options) { scrolled.push({ element: this, options }) }
HTMLElement.prototype.getBoundingClientRect = function () {
  const left = this.matches('.marginalia-rail') ? 650 : this.closest('.marginalia-rail') ? 670 : 0
  const top = this.dataset.line ? Number(this.dataset.line) * 20 : this.matches('.editor-split, .marginalia-rail') ? 0 : 60
  const width = this.matches('.editor-split') ? 1000 : 300
  const height = this.matches('.editor-split, .marginalia-rail') ? 700 : 20
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }
}
const requireWeb = createRequire(new URL('../web/package.json', import.meta.url))
const { createElement, act } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')
const { CodeReader } = await tsImport('../web/src/components/CodeReader.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
const source = ['export function outer(x: number) {', '  if (x > 0) {', '    return inner(x)', '  }', '  return 0', '}',
  'export function inner(x: number) {', '  return x * 2', '}'].join('\n')
const segments = [
  { startLine: 1, endLine: 6, title: '外层计算', note: '根据输入选择返回值', importance: 'normal', category: 'core', color: '#4f46e5', tint: '#eef',
    keyLines: [{ line: 'L3', startLine: 3, endLine: 3, note: '调用内部计算' }] },
  { startLine: 7, endLine: 9, title: '内部计算', note: '返回输入的两倍', importance: 'normal', category: 'core', color: '#4f46e5', tint: '#eef' },
]
function fixture(path = 'main.ts') {
  return { path, content: source, totalLines: 9, hash: 'test', cached: false, foldRanges: [[1, 6], [2, 4], [7, 9]],
    outline: [{ name: 'outer', line: 1, kind: 'fn' }, { name: 'inner', line: 7, kind: 'fn' }],
    annotation: { summary: '计算输入', flow: '输入 → 判断 → 返回', provider: 'test', segments: structuredClone(segments),
      overviewKind: 'quick', completedCount: 1, totalCount: 2, complete: false, usage: { input: 10, output: 5, total: 15, cachedInput: 0, estimated: false },
      guideEvidence: [{ startLine: 7, endLine: 9, symbol: 'inner' }] } }
}
let root, container, props, calls
async function flush() {
  await act(async () => {
    const callbacks = [...frames.values()]; frames.clear()
    callbacks.forEach(callback => callback(0))
    await new Promise(resolve => setImmediate(resolve))
  })
}
async function render(next = {}) {
  props = { ...props, ...next }
  await act(async () => root.render(createElement(CodeReader, props)))
  await flush()
}
async function event(element, type, options = {}) {
  assert.ok(element, 'Missing event target for ' + type)
  await act(async () => element.dispatchEvent(type.startsWith('key') ? new KeyboardEvent(type, { bubbles: true, cancelable: true, ...options })
    : new MouseEvent(type, { bubbles: true, cancelable: true, ...options })))
  await flush()
}
const button = text => [...container.querySelectorAll('button')].find(el => el.textContent.includes(text))
async function input(element, value) {
  assert.ok(element)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}
beforeEach(async () => {
  document.body.innerHTML = '<div id="test-root"></div>'
  container = document.querySelector('#test-root'); root = createRoot(container)
  localStorage.clear(); scrolled.length = 0; calls = []
  props = { file: fixture(), provider: 'test', ollamaReady: true, recommendedModel: 'qwen3:14b', isBusy: false,
    statusKind: '', statusText: '', canAnalyzeSection: true, canGoBack: true,
    onRunGuide: force => calls.push(['guide', force]), onRunFull: force => calls.push(['full', force]),
    onAnalyzeSection: (...args) => calls.push(['section', ...args]), onCancel: () => calls.push(['cancel']),
    onGoBack: () => calls.push(['back']), onClickImport: spec => calls.push(['import', spec]),
    onClickSymbol: (...args) => calls.push(['symbol', ...args]), onAddTokens: tokens => calls.push(['tokens', tokens]) }
  await render()
})
afterEach(async () => { await act(async () => root.unmount()); frames.clear() })

test('reader preserves header actions, refresh menu, busy controls and evidence jumps', async () => {
  assert.equal(container.querySelector('.file-path').textContent, 'main.ts')
  await event(button('返回'), 'click')
  await event(button('继续精读'), 'click')
  await event(container.querySelector('[aria-label="刷新缓存"]'), 'click')
  await event(button('刷新文件导览'), 'click')
  assert.deepEqual(calls, [['back'], ['full', false], ['guide', true]])
  await event(container.querySelector('[aria-label="刷新缓存"]'), 'click')
  await event(document.body, 'mousedown')
  assert.equal(container.querySelector('.refresh-popover'), null)
  await event(button('inner · L7'), 'click')
  assert.ok(container.querySelector('[data-line="7"]').classList.contains('line-highlight'))
  await render({ isBusy: true, canCancel: true })
  assert.equal(container.querySelector('[aria-label="刷新缓存"]'), null)
  await event(button('暂停'), 'click')
  assert.deepEqual(calls.at(-1), ['cancel'])
})

test('folding, keyboard shortcuts, symbol jumps and file changes preserve reader state rules', async () => {
  await event(window, 'keydown', { key: 'f' })
  assert.equal(container.querySelector('[data-line="3"]'), null)
  assert.equal(container.querySelector('[data-line="8"]'), null)
  await render({ jumpTarget: { symbol: 'inner', seq: 1 } })
  assert.ok(container.querySelector('[data-line="8"]'))
  assert.ok(container.querySelector('[data-line="7"]').classList.contains('line-highlight'))
  await event(window, 'keydown', { key: 'n' })
  assert.equal(container.querySelector('.marginalia-rail'), null)
  await event(window, 'keydown', { key: 'n' })
  assert.ok(container.querySelector('.marginalia-rail'))
  await render({ file: fixture('other.ts'), jumpTarget: null })
  assert.ok(container.querySelector('[data-line="3"]'))
  assert.equal(container.querySelector('.line-highlight'), null)
  await event(window, 'keydown', { key: '/' })
  const search = container.querySelector('input[placeholder*="查找"]')
  await event(search, 'keydown', { key: 'f' })
  assert.ok(container.querySelector('[data-line="3"]'), 'Typing in search must not fold code')
  await input(search, 'inner')
  assert.ok(container.querySelector('.search-active'))
  await event(container.querySelector('[aria-label="关闭搜索"]'), 'click')
  assert.equal(container.querySelector('input[placeholder*="查找"]'), null)
})

test('card and key-line links retain geometry, scroll synchronization, colors and resize persistence', async () => {
  const card = container.querySelector('.rail-card-item')
  await event(card, 'mouseover')
  assert.ok(container.querySelector('.guide-svg.is-card'))
  await event(container.querySelector('.key-lines li'), 'mouseover')
  assert.ok(container.querySelector('.guide-svg.is-preview'))
  await event(container.querySelector('.key-lines button'), 'click')
  assert.ok(container.querySelector('[data-line="3"]').classList.contains('line-highlight'))
  await event(container.querySelector('.key-lines li'), 'mouseout', { relatedTarget: document.body })
  assert.ok(container.querySelector('.guide-svg.is-pinned'))
  await event(container.querySelector('[data-line="5"] .code-text'), 'click')
  assert.ok(scrolled.at(-1).element.classList.contains('rail-card-item'))
  await event(container.querySelector('.continuous-code-pane'), 'scroll')
  await event(container.querySelector('.marginalia-rail'), 'scroll')
  assert.ok(container.querySelector('.guide-svg'))
  const colors = [...container.querySelectorAll('.rail-card-item')].map(el => el.style.getPropertyValue('--card-accent'))
  assert.notEqual(colors[0], colors[1])
  await event(container.querySelector('.split-resize-handle'), 'mousedown', { clientX: 650 })
  await event(window, 'mousemove', { clientX: 550 })
  await event(window, 'mouseup')
  assert.equal(localStorage.getItem('code-lens:noteWidth'), '470')
  assert.equal(container.querySelector('.file-card').style.getPropertyValue('--note-width'), '470px')
})

test('markdown preview, source search, links and loading mode stay unchanged', async () => {
  const file = { ...fixture('README.md'), content: '# Title\n\n[Helper](./helper.ts)\n\n[External](https://example.com)', annotation: null, skeleton: undefined,
    outline: [], foldRanges: [], totalLines: 5 }
  await render({ file })
  assert.ok(container.querySelector('.md-body h1'))
  await event([...container.querySelectorAll('.md-body a')].find(a => a.textContent === 'Helper'), 'click')
  assert.deepEqual(calls.at(-1), ['import', './helper.ts'])
  await event(window, 'keydown', { key: '/' })
  assert.equal(container.querySelector('.md-body'), null)
  assert.ok(container.querySelector('input[placeholder*="查找"]'))
  await event(button('预览'), 'click')
  assert.ok(container.querySelector('.md-body'))
  await render({ statusKind: 'loading' })
  assert.equal(container.querySelector('.md-body'), null)
})

test('questions retain answers and token accounting, and cancellation stops pending requests', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ answer: '输入乘以二', elapsedMs: 10,
    usage: { total: 15, input: 10, output: 5, cachedInput: 0, estimated: false } })))
  await event(button('追问'), 'click')
  await input(container.querySelector('.qa-input'), '返回什么？')
  await act(async () => container.querySelector('.qa-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await flush()
  assert.match(container.textContent, /输入乘以二/)
  assert.deepEqual(calls.at(-1), ['tokens', 15])
  let signal
  t.mock.method(globalThis, 'fetch', (_, options) => new Promise((_, reject) => {
    signal = options.signal
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
  }))
  await input(container.querySelector('.qa-input'), '继续解释')
  await act(async () => container.querySelector('.qa-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(signal.aborted, false)
  await event(button('停止生成'), 'click')
  assert.equal(signal.aborted, true)
  assert.doesNotMatch(container.textContent, /Aborted/)
  assert.match(container.textContent, /输入乘以二/)
  await render({ file: fixture('next.ts') })
  assert.doesNotMatch(container.textContent, /输入乘以二/)
})

test('imported symbol links and pending section actions keep their original callbacks', async () => {
  const file = { ...fixture(), content: "import { twice } from './helper'\nexport function outer() {\n  return twice(2)\n}",
    totalLines: 4, annotation: null, outline: [{ name: 'outer', line: 2, kind: 'fn' }], foldRanges: [[2, 4]],
    skeleton: { totalCount: 1, segments: [{ ...segments[0], startLine: 1, endLine: 4, pending: true }] } }
  await render({ file })
  await event(container.querySelector('[data-line="3"] .sym-link'), 'click')
  assert.deepEqual(calls.at(-1), ['symbol', './helper', 'twice'])
  await event(container.querySelector('.section-read-btn'), 'click')
  assert.deepEqual(calls.at(-1), ['section', 1, false])
  await render({ canAnalyzeSection: false })
  assert.equal(container.querySelector('.section-read-btn').disabled, true)
  await render({ ollamaReady: false })
  assert.equal(button('文件导览').disabled, true)
  assert.equal(button('全文精读').disabled, true)
})

test('annotation updates on the same file retain folds and open refresh state; empty state stays usable', async () => {
  await event(window, 'keydown', { key: 'f' })
  await event(container.querySelector('[aria-label="刷新缓存"]'), 'click')
  const updated = fixture()
  updated.annotation.summary = '更新后的导览'
  await render({ file: updated })
  assert.equal(container.querySelector('[data-line="3"]'), null)
  assert.ok(container.querySelector('.refresh-popover'))
  assert.match(container.textContent, /更新后的导览/)
  await render({ file: null })
  assert.match(container.textContent, /从左侧任选一个源码文件/)
  await render({ file: fixture() })
  assert.ok(container.querySelector('[data-line="3"]'))
  assert.equal(container.querySelector('.refresh-popover'), null)
})

test('model and file switches cancel questions; late responses cannot overwrite a newer question', async t => {
  const pending = []
  t.mock.method(globalThis, 'fetch', (_, options) => new Promise(resolve => pending.push({ resolve, signal: options.signal })))
  const submit = async text => {
    if (!container.querySelector('.qa-input')) await event(button('追问'), 'click')
    await input(container.querySelector('.qa-input'), text)
    await act(async () => container.querySelector('.qa-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  }
  const finish = async (index, answer) => {
    await act(async () => pending[index].resolve(new Response(JSON.stringify({ answer, elapsedMs: 1, usage: { total: 15 } }))))
    await flush()
  }
  await submit('旧问题')
  await render({ provider: 'other-model' })
  assert.equal(pending[0].signal.aborted, true)
  await submit('新问题')
  await finish(0, '过期的答案')
  assert.doesNotMatch(container.textContent, /过期的答案/)
  assert.ok(button('停止生成'), 'An old finally block must not clear the newer request')
  await finish(1, '新模型的答案')
  assert.match(container.textContent, /新模型的答案/)
  assert.deepEqual(calls.filter(call => call[0] === 'tokens'), [['tokens', 15]])
  await submit('切文件时取消')
  await render({ file: fixture('other.ts') })
  assert.equal(pending[2].signal.aborted, true)
  await submit('卸载时取消')
  await act(async () => root.unmount())
  assert.equal(pending[3].signal.aborted, true)
})

test('note width keeps its limits and restores the stored value when the reader remounts', async () => {
  await event(container.querySelector('.split-resize-handle'), 'mousedown', { clientX: 650 })
  await event(window, 'mousemove', { clientX: 5000 })
  assert.equal(localStorage.getItem('code-lens:noteWidth'), '240')
  await event(window, 'mousemove', { clientX: -5000 })
  await event(window, 'mouseup')
  assert.equal(localStorage.getItem('code-lens:noteWidth'), '680')
  await act(async () => root.unmount())
  root = createRoot(container)
  await render()
  assert.equal(container.querySelector('.file-card').style.getPropertyValue('--note-width'), '680px')
})
