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
const { createElement, act, StrictMode } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')
const { CodeReader } = await tsImport('../web/src/components/CodeReader.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
const { App } = await tsImport('../web/src/App.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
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

test('home opens with static information and file navigation even without Ollama', async () => {
  const previousFetch = globalThis.fetch
  const requests = []
  let cachedPaths = ['a.ts']
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost'), route = parsed.pathname
    requests.push([route, options.method || 'GET'])
    let data
    if (route === '/api/meta') data = { rootDir: '/repo', repoName: 'fixture', defaultProvider: 'mock', availableProviders: [], ollamaStatus: 'offline', recommendedModel: 'mock', recentRepos: [] }
    else if (route === '/api/cache/clear') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { rootDir: '/repo' })
      cachedPaths = []
      data = { removed: 2 }
    }
    else if (route === '/api/atlas') data = {
      fileTree: parsed.searchParams.get('includeTree') === '1' ? {
        tree: ['a.ts', 'b.ts', 'c.ts'].map(name => ({ name, path: name, type: 'file' })), cachedPaths,
      } : undefined,
      staticInfo: {
        importScan: { scanned: 2, tests: 1, unsupported: 0, oversized: 0, unreadable: 0 },
        repoName: 'fixture',
        totalCodeFiles: 3,
        stack: ['Node / TS'],
        summary: '用于验证首页阅读顺序的示例项目简介',
        architectureFlow: '入口层 → 核心层',
        staticDiagram: {
          layers: [
            { name: '入口层', nodes: [{ id: 'n1', label: 'cli', sublabel: 'a.ts', focal: true, moduleId: 'cli' }] },
            { name: '核心层', nodes: [{ id: 'n2', label: 'core', sublabel: 'b.ts', focal: false, moduleId: 'core' }] },
          ],
          edges: [{ from: 'n1', to: 'n2', label: '', dashed: false }],
        },
        coreModules: [
          { name: 'cli', path: 'cli', role: '命令行交互入口', codeCount: 1, deps: ['core'], keyFiles: ['a.ts'] },
          { name: 'core', path: 'core', role: '核心计算服务', codeCount: 2, deps: [], keyFiles: ['b.ts'] },
        ],
        entrypoints: [{ path: 'a.ts', outboundCount: 1, hint: '命令 demo' }],
        topHubs: [{ path: 'b.ts', inboundCount: 2 }],
        moduleEdges: [{ from: 'cli', to: 'core', count: 1, kinds: ['import'],
          examples: [{ from: 'a.ts', to: 'b.ts', line: 3, kind: 'import', target: 'file' }] }],
      },
      atlas: null,
      cached: false,
    }
    else if (route === '/api/usage') data = { todayTokens: 0 }
    else if (route === '/api/prompts') data = { isCustom: false }
    else if (route === '/api/file') {
      data = fixture(parsed.searchParams.get('path'))
    } else throw new Error('Unexpected request ' + route)
    return new Response(JSON.stringify(data))
  }
  try {
    await act(async () => root.render(createElement(App)))
    await flush(); await flush()
    assert.deepEqual(requests.filter(([route]) => route === '/api/atlas'), [['/api/atlas', 'GET']])
    assert.equal(requests.some(([route]) => route === '/api/tree'), false)
    assert.match(container.textContent, /已扫描 2 个文件的导入语句，跳过 1 个测试文件/)
    assert.match(container.querySelector('.atlas-overview').textContent, /示例项目简介.*候选入口.*命令 demo.*a.ts/)
    assert.doesNotMatch(container.querySelector('.arch-guide').textContent, /已核对静态调用/)
    assert.ok(container.querySelector('.arch-card'))
    assert.ok(container.querySelector('.module-grid'))
    assert.equal(button('开始阅读'), undefined)
    assert.equal(button('生成全局导览').disabled, true, 'Ollama is optional for viewing static facts')
    assert.ok(container.querySelector('.atlas-overview .cached-dot'))
    await event(button('清除项目缓存'), 'click')
    assert.match(container.textContent, /已清除当前项目的 2 项缓存/)
    assert.equal(container.querySelector('.atlas-overview .cached-dot'), null)
    assert.deepEqual(requests.slice(-2), [['/api/cache/clear', 'POST'], ['/api/atlas', 'GET']])
    const cliNode = container.querySelector('[aria-label="查看cli的模块职责"]')
    const coreNode = container.querySelector('[aria-label="查看core的模块职责"]')
    const fill = el => el.querySelector('rect').getAttribute('fill')
    assert.equal(fill(cliNode), fill(coreNode), 'ignore even a legacy focal flag')
    await event(cliNode, 'mouseover')
    assert.notEqual(fill(cliNode), fill(coreNode))
    assert.ok(container.querySelector('[marker-end="url(#arch-arrow-accent)"]'))
    await event(cliNode, 'mouseout', { relatedTarget: document.body })
    assert.equal(fill(cliNode), fill(coreNode))
    await act(async () => coreNode.focus())
    assert.notEqual(fill(cliNode), fill(coreNode))
    await event(coreNode, 'keydown', { key: 'Enter' })
    const selectedCard = container.querySelector('.module-card.is-selected')
    assert.match(selectedCard.textContent, /核心计算服务/)
    assert.equal(document.activeElement, selectedCard)
    assert.equal(coreNode.getAttribute('aria-current'), 'true')
    await event(cliNode, 'mouseover')
    await event(cliNode, 'mouseout', { relatedTarget: document.body })
    assert.equal(fill(coreNode), '#eef2ff')
    await event(button('清除选中'), 'click')
    assert.equal(fill(cliNode), fill(coreNode))
    assert.equal(container.querySelector('.module-card.is-selected'), null)
    await event([...selectedCard.querySelectorAll('button')].find(b => b.textContent.includes('b.ts')), 'click')
    assert.equal(container.querySelector('.file-path').textContent, 'b.ts')
    await event(container.querySelector('.repo-name-btn'), 'click')
    await event(container.querySelector('.module-references summary'), 'click')
    await event(button('a.ts:3'), 'click')
    assert.equal(container.querySelector('.file-path').textContent, 'a.ts')
    assert.ok(container.querySelector('[data-line="3"].line-highlight'))
  } finally { globalThis.fetch = previousFetch }
})

test('candidate entries and optional model action work with a single module', async () => {
  const { RepoAtlas } = await tsImport('../web/src/components/RepoAtlas.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const data = {
    staticInfo: {
      repoName: 'demo', repoHash: 'demo', totalCodeFiles: 1, stack: [], summary: '命令行工具',
      entrypoints: [{ path: 'cli/main.ts', outboundCount: 0 }], moduleEdges: [],
      coreModules: [{ name: 'cli', path: 'cli', codeCount: 1, deps: [], keyFiles: ['cli/main.ts'] }],
    },
    atlas: null, cached: false,
  }
  await act(async () => root.render(createElement(RepoAtlas, {
    data, cachedPaths: new Set(), canUseModel: true, generating: false, error: '', onCancel() {},
    onGenerate: force => calls.push(['generate', force]), onSelectFile: path => calls.push(['open', path]),
  })))
  assert.deepEqual(calls, [])
  assert.equal(container.querySelector('.arch-card'), null)
  await event(container.querySelector('.atlas-overview .file-pill'), 'click')
  await event(button('生成全局导览'), 'click')
  assert.deepEqual(calls, [['open', 'cli/main.ts'], ['generate', false]])
})

test('numeric evidence jumps unfold code and highlight its note', async () => {
  await event(window, 'keydown', { key: 'f' })
  assert.equal(container.querySelector('[data-line="3"]'), null)
  await event(window, 'keydown', { key: 'n' })
  await render({ jumpTarget: { line: 3, seq: 10 } })
  assert.ok(container.querySelector('[data-line="3"].line-highlight'))
  assert.ok(container.querySelector('.rail-card-item.is-hovered'))
  assert.ok(scrolled.some(item => item.element.dataset.line === '3'))
})

test('reading and refreshing a section focus its own start and leave unrelated folds alone', async () => {
  const file = fixture()
  file.skeleton = { totalCount: 2, segments: file.annotation.segments.map(seg => ({ ...seg, pending: true })) }
  file.annotation = null
  await render({ file })
  await event(window, 'keydown', { key: 'f' })
  await event(container.querySelectorAll('.section-read-btn')[1], 'click')
  assert.deepEqual(calls, [['section', 7, false]])
  assert.equal(scrolled.at(-1)?.element.dataset.line, '7')
  assert.ok(container.querySelector('[data-line="7"].line-highlight'))
  assert.ok(container.querySelector('[data-line="8"].line-card-scope'))
  assert.equal(container.querySelector('[data-line="3"]'), null)

  await render({ file: fixture() })
  await event(container.querySelector('.card-refresh-btn'), 'click')
  assert.deepEqual(calls.at(-1), ['section', 1, true])
  assert.equal(scrolled.at(-1)?.element.dataset.line, '1')
  assert.ok(container.querySelector('[data-line="1"].line-highlight'))
  assert.ok(container.querySelector('[data-line="3"]'))
})

test('streamed annotations never replay a previous file jump, but a new request to the same line works', async () => {
  const jumpTarget = { line: 3, seq: 10 }
  const file = fixture()
  await render({ file, jumpTarget })
  await event(container.querySelectorAll('.card-refresh-btn')[1], 'click')
  scrolled.length = 0
  await render({ file: { ...file, annotation: structuredClone(file.annotation) }, analyzingStartLine: 7 })
  await render({ file: fixture(), analyzingStartLine: undefined })
  assert.equal(scrolled.length, 0, 'updates must not scroll either pane')
  assert.ok(container.querySelector('[data-line="7"].line-highlight'))
  await render({ jumpTarget: { ...jumpTarget, seq: 11 } })
  assert.equal(scrolled.find(item => item.element.dataset.line)?.element.dataset.line, '3')
  assert.ok(container.querySelector('[data-line="3"].line-highlight'))
})

test('opening a reader directly on a symbol keeps its initial highlight in development StrictMode', async () => {
  await act(async () => root.render(createElement(StrictMode, null,
    createElement(CodeReader, { ...props, jumpTarget: { symbol: 'inner', seq: 1 } }))))
  await flush()
  assert.ok(container.querySelector('[data-line="7"].line-highlight'))
})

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


test('model overview shares diagram identities with responsibility cards and exposes module contracts', async () => {
  const { RepoAtlas } = await tsImport('../web/src/components/RepoAtlas.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const data = {
    staticInfo: { repoName: 'demo', repoHash: 'demo', totalCodeFiles: 1, stack: [], modules: [], entrypoints: [], topHubs: [], moduleEdges: [], subPackages: [],
      staticDiagram: { layers: [{ name: '引用深度 0', nodes: [{ id: 'api', label: 'api-server', moduleId: 'src/api.ts', sublabel: 'src/api.ts' }] }], edges: [] } },
    cached: false,
    moduleGuides: [{ path: 'src/api.ts', provider: 'mock', elapsedMs: 350, role: '已缓存的模块详情', input: '', output: '', implementations: [], relations: [] }],
    atlas: { tagline: '帮助用户处理请求并返回结果', architectureFlow: '', provider: 'mock',
      collaborations: [{ from: 'src/api.ts', to: 'db', reason: '读取已保存的结果',
        example: { from: 'src/api.ts', line: 2, kind: 'import', target: 'file', to: 'db/index.ts' } }],
      modules: [{ id: 'src/api.ts', evidence: { file: 'src/api.ts', line: 8 }, path: 'src/api.ts', paths: ['src/api.ts', 'src/handler.ts'], name: '请求处理', role: '校验并响应请求', input: '请求参数', output: '处理结果', entryReason: '先看请求校验和分发', keyFiles: ['src/api.ts'] }],
      diagram: { layers: [{ name: '请求服务', nodes: [{ id: 'api', label: '请求处理', moduleId: 'src/api.ts', sublabel: 'src/api.ts' }] }], edges: [] },
    },
  }
  await act(async () => root.render(createElement(RepoAtlas, { data, cachedPaths: new Set(), canUseModel: false, generating: false, error: '', onCancel() {}, onGenerate() {}, onSelectFile: (...args) => calls.push(args) })))
  assert.match(container.querySelector('.module-contract').textContent, /请求参数.*处理结果/)
  await event(button('查看模块导览'), 'click')
  assert.match(container.querySelector('.module-guide-body').textContent, /已缓存的模块详情/)
  assert.equal(button('重新生成模块导览').disabled, true)
  assert.match(container.querySelector('.module-entry-reason').textContent, /请求校验和分发/)
  assert.match(container.querySelector('.atlas-collaborations').textContent, /读取已保存的结果/)
  await event(container.querySelector('.atlas-collaborations button'), 'click')
  await event(container.querySelector('.module-entry-reason button'), 'click')
  assert.deepEqual(calls.slice(-2), [['src/api.ts', 2], ['src/api.ts', 8]])
  const paths = container.querySelector('.module-paths')
  assert.match(paths.textContent, /包含 2 个路径/)
  await event(paths.querySelector('summary'), 'click')
  assert.equal(paths.open, true)
  assert.deepEqual([...paths.querySelectorAll('code')].map(el => el.textContent), ['src/api.ts', 'src/handler.ts'])
  assert.equal(container.querySelector('.module-card .module-name').textContent, '请求处理')
  assert.equal(container.querySelector('[aria-label="查看请求处理的模块职责"]'), null)
  await event(container.querySelector('[aria-label="查看api-server的模块职责"]'), 'click')
  assert.equal(document.activeElement, container.querySelector('.module-card.is-selected'))
})

test('large architecture opens on directories, searches across groups and pages through every direct link and card', async () => {
  const options = { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) }
  const { RepoAtlas } = await tsImport('../web/src/components/RepoAtlas.tsx', options)
  const { directReferences } = await tsImport('../web/src/components/ArchitectureExplorer.tsx', options)
  const nodes = Array.from({ length: 30 }, (_, i) => ({
    id: 's' + i, label: 'unit' + i, moduleId: (i ? 'sources/' : 'tools/') + 'unit' + i,
  }))
  const edges = nodes.slice(1).map(n => ({ from: n.id, to: 's0', label: '引用 × 1' }))
  edges.push({ from: 's0', to: 's7', label: '类型引用 × 1', dashed: true })
  const diagram = { layers: [{ name: 'test', nodes }], edges }
  const all = []
  for (let page = 0; page < 5; page++) {
    const view = directReferences(diagram, 'tools/unit0', page)
    assert.equal(view.pages, 5)
    assert.ok(view.diagram.layers.flatMap(l => l.nodes).length <= 7)
    assert.equal(view.diagram.edges.filter(e => e.from === 's7' || e.to === 's7').length, page === 0 ? 2 : 0)
    all.push(...view.diagram.edges)
  }
  assert.equal(all.length, edges.length)
  assert.deepEqual(new Set(all), new Set(edges))
  const groups = ['tools', 'sources'].map(path => ({
    path, members: nodes.map(n => n.moduleId).filter(id => id.startsWith(path + '/')),
  }))
  const data = { atlas: { tagline: '示例', modules: [], groupRoles: [{ path: 'tools', role: '工具分组说明' }] }, staticInfo: {
    repoName: 'demo', repoHash: 'hash', totalCodeFiles: 30, stack: [], summary: 'Example', entrypoints: [],
    coreModules: nodes.map(n => ({ path: n.moduleId, name: n.label, keyFiles: [], deps: [], codeCount: 1 })),
    staticDiagram: diagram, moduleEdges: [],
    architectureOverview: { groups, directories: { layers: [{ name: 'overview',
      nodes: groups.map(g => ({ id: g.path, moduleId: g.path, label: g.path })) }], edges: [] } },
  } }
  await act(async () => root.render(createElement(RepoAtlas, { data, cachedPaths: new Set() })))
  assert.equal(container.querySelectorAll('.arch-module-link').length, 2)
  assert.equal(container.querySelectorAll('.module-card').length, 12)
  assert.match(container.querySelector('.atlas-group-roles').textContent, /1 \/ 2.*工具分组说明/)
  assert.match(container.querySelector('.atlas-section-head').textContent, /静态分析/)
  assert.doesNotMatch(container.querySelector('.module-grid').textContent, /工具分组说明/)
  await event(container.querySelector('[aria-label="查看tools下的模块"]'), 'click')
  assert.equal(container.querySelectorAll('.arch-module-link').length, 7)
  await event(button('下一页'), 'click')
  assert.match(container.querySelector('.arch-explorer').textContent, /2 \/ 5/)
  const search = container.querySelector('.arch-explorer input')
  await input(search, 'unit29')
  await event(search, 'keydown', { key: 'Enter' })
  assert.equal(container.querySelectorAll('.arch-module-link').length, 2)
  await event(container.querySelector('[aria-label="查看unit29的模块职责"]'), 'click')
  assert.match(container.querySelector('.module-card.is-selected').textContent, /unit29/)
  assert.match(container.querySelector('.arch-pager').textContent, /3 \/ 3/)
  await event(button('返回总览'), 'click')
  assert.ok(container.querySelector('[aria-label="查看tools下的模块"]'))
  assert.equal(container.querySelector('.module-card.is-selected'), null)
})

test('directory navigation preserves the hierarchy in dense levels, search and direct-file leaves', async () => {
  const { ArchitectureExplorer } = await tsImport('../web/src/components/ArchitectureExplorer.tsx',
    { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const { architectureOverview, buildModuleDiagram } = await import('../server/code/repo-diagram.ts')
  const paths = ['start', 'lib', 'lib/branch', 'lib/branch/leaf', ...Array.from({ length: 25 }, (_, i) => 'lib/u' + i)]
  const modules = paths.map(path => ({ path, name: path, codeCount: 1 }))
  const references = paths.slice(4).map(to => ({ from: 'lib/branch/leaf', to, count: 1, kinds: ['import'] }))
  const overview = architectureOverview(modules, references)
  const diagram = buildModuleDiagram(modules, references)
  const node = label => container.querySelector('[aria-label="查看' + label + '下的模块"]')
  const picker = () => container.querySelector('[aria-label="切换同级分组"]')
  const crumbs = () => [...container.querySelectorAll('.arch-crumbs button')].map(b => b.textContent)
  await act(async () => root.render(createElement(ArchitectureExplorer, {
    repoName: 'example', diagram, overview, groupRoles: [{ path: 'lib', role: '分组解读示例' }],
    selectedModule: '', onSelectModule: id => calls.push(id),
  })))
  await event(node('lib'), 'keydown', { key: 'Enter' })
  assert.deepEqual(crumbs(), ['返回总览', 'lib'])
  assert.match(container.querySelector('.arch-group-role').textContent, /分组解读示例/)
  assert.equal(picker().options.length, 27)
  await act(async () => {
    picker().value = 'lib/branch'
    picker().dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelectorAll('.arch-module-link').length, 7)
  await event(button('下一页'), 'click')
  await event(button('展开目录'), 'click')
  assert.deepEqual(crumbs(), ['返回总览', 'lib', 'branch'])
  assert.equal(container.querySelector('.arch-group-role'), null)
  assert.ok(node('leaf'))
  assert.ok(node('直属文件'))
  await event(node('直属文件'), 'click')
  assert.equal(container.querySelector('[aria-label="查看模块直接引用"]').value, 'lib/branch')
  assert.equal(container.querySelectorAll('.arch-module-link').length, 1)
  await event(container.querySelector('[aria-label="查看lib/branch的模块职责"]'), 'click')
  assert.equal(calls.at(-1), 'lib/branch')
  await event(button('lib'), 'click')
  assert.equal(picker().value, 'lib/branch')
  assert.match(container.querySelector('.arch-explorer').textContent, /2 \/ 5/)
  await event(button('返回总览'), 'click')
  const search = container.querySelector('.arch-explorer input')
  await input(search, 'branch/leaf')
  await event(search, 'keydown', { key: 'Enter' })
  assert.deepEqual(crumbs(), ['返回总览', 'lib', 'branch'])
  assert.match(container.querySelector('.arch-explorer').textContent, /25 个相邻模块/)
  await event(button('branch'), 'click')
  assert.ok(node('leaf'))
})

test('module guides generate from static cards, survive a failed refresh and allow cancellation and evidence jumps', async t => {
  const requests = []
  const guide = {
    path: 'engine', provider: 'mock', role: '独立模块职责', input: '输入', output: '输出', usage: { total: 31 }, elapsedMs: 450,
    implementations: [{ file: 'main.ts', line: 3, reason: '需要核对的实现' }],
    relations: [{ direction: 'incoming', example: { from: 'caller.ts', line: 2, to: 'main.ts', kind: 'type_import', target: 'file' }, reason: '类型边界' },
      { direction: 'outgoing', example: { from: 'main.ts', line: 1, to: 'helpers.ts', kind: 'import', target: 'file' },
        reason: '从目标文件导入 normalize。', purpose: '规范化输入' }],
  }
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const route = new URL(String(url), 'http://localhost').pathname
    if (route === '/api/meta') return Response.json({ rootDir: '/repo', repoName: 'test', defaultProvider: 'mock',
      availableProviders: ['mock'], ollamaStatus: 'ready', recentRepos: [] })
    if (route === '/api/atlas') {
      assert.notEqual(options.method, 'POST')
      return Response.json({
        fileTree: { tree: [], cachedPaths: [] }, cached: false, atlas: null,
        staticInfo: { repoHash: 'snapshot', repoName: 'test', stack: [], totalCodeFiles: 1, entrypoints: [], moduleEdges: [],
          coreModules: [{ name: 'engine', path: 'engine', codeCount: 1, keyFiles: ['main.ts'], role: '静态职责', deps: [] }] },
      })
    }
    if (route === '/api/module-guide') {
      requests.push({ ...JSON.parse(options.body), signal: options.signal })
      if (requests.length === 1) return Response.json({ guide, cached: false })
      if (requests.length === 2) return Response.json({ error: '重试失败' }, { status: 500 })
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
    }
    if (route === '/api/file') return Response.json(fixture('main.ts'))
    return Response.json({})
  })
  await act(async () => root.render(createElement(App)))
  await flush()
  await event(button('深入分析此模块'), 'click')
  assert.equal(requests[0].path, 'engine')
  assert.equal(requests[0].repoHash, 'snapshot')
  assert.equal(requests[0].force, false)
  assert.match(container.querySelector('.module-guide-body').textContent, /独立模块职责.*需要核对的实现.*谁引用它.*类型引用/)
  assert.match(container.querySelector('.module-guide-body').textContent, /它引用谁.*模型推测用途 · 规范化输入.*从目标文件导入 normalize/)
  await event(button('收起模块导览'), 'click')
  await event(button('查看模块导览'), 'click')
  assert.equal(requests.length, 1)
  await event(button('重新生成模块导览'), 'click')
  assert.equal(requests[1].force, true)
  assert.match(container.querySelector('.module-guide').textContent, /重试失败.*独立模块职责/)
  await event(button('重新生成模块导览'), 'click')
  assert.ok(button('清除项目缓存').disabled)
  await event(button('停止模块分析'), 'click')
  assert.ok(requests[2].signal.aborted)
  assert.equal(button('清除项目缓存').disabled, false)
  await event(button('main.ts:3'), 'click')
  assert.ok(container.querySelector('[data-line="3"].line-highlight'))
})
