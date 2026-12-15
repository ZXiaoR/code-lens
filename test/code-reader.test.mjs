import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { beforeEach, afterEach } from 'node:test'
import { analyzeSourceAstSync } from '../server/code/ast.ts'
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
  { startLine: 1, endLine: 6, title: '外层计算', note: '根据输入选择返回值', importance: 'normal', category: 'core', color: '#4f46e5',
    keyLines: [{ line: 'L3', startLine: 3, endLine: 3, note: '调用内部计算' }] },
  { startLine: 7, endLine: 9, title: '内部计算', note: '返回输入的两倍', importance: 'normal', category: 'core', color: '#4f46e5' },
]
function fixture(path = 'main.ts') {
  return { path, content: source, totalLines: 9, cached: false, foldRanges: [[1, 6], [2, 4], [7, 9]],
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

test('the reader shows partial and fallback status and highlights embedded script lines', async () => {
  await render({ file: { ...fixture('part.ts'), parseStatus: 'partial' } })
  assert.match(container.textContent, /部分解析/)
  await render({ file: { ...fixture('notes.unknown'), parseStatus: 'fallback' } })
  assert.match(container.textContent, /文本切分/)
  await render({ file: { ...fixture('demo.vue'), parseStatus: 'parsed',
    embeddedLanguages: [{ language: 'typescript', startLine: 1, endLine: 9 }] } })
  assert.doesNotMatch(container.textContent, /部分解析|文本切分/)
  assert.ok(container.querySelector('.hljs-keyword'))
})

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
        repoName: 'fixture',
        totalCodeFiles: 3,
        stack: ['Node / TS'],
        summary: '用于验证首页阅读顺序的示例项目简介',
        repoHash: 'fixture', facts: { extensions: [{ name: '.ts', count: 3 }] },
      },
    }
    else if (route === '/api/usage') data = {
      todayTokens: cachedPaths.length ? 42 : 0, totalTokens: cachedPaths.length ? 42 : 0, totalCalls: cachedPaths.length ? 3 : 0, byProvider: {},
      entries: cachedPaths.length ? ['(项目架构图)', '(源码主线) a.ts', 'a.ts'].map(path => ({ path, provider: 'mock',
        prompt: '已保存的追问' })) : [],
    }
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
    assert.doesNotMatch(container.textContent, /已扫描 2 个文件的导入语句/)
    assert.match(container.querySelector('.atlas-overview').textContent, /示例项目简介/)
    assert.doesNotMatch(container.querySelector('.atlas-overview').textContent, /候选入口/)
    assert.equal(button('开始阅读'), undefined)
    assert.equal(button('清除项目缓存'), undefined)
    assert.ok(container.querySelector('.tree-file-btn .cached-dot'))
    await event(button('a.ts'), 'click')
    assert.equal(container.querySelector('.cached-dot'), null, 'An opened file can invalidate a stale tree marker')
    await event(container.querySelector('.repo-name-btn'), 'click')
    assert.ok(container.querySelector('.tree-file-btn .cached-dot'))
    await event(container.querySelector('.usage-btn'), 'click')
    assert.deepEqual([...container.querySelectorAll('.usage-file')].map(el => el.textContent), ['a.ts'])
    await event(button('看提示词'), 'click')
    assert.match(container.textContent, /已保存的追问/)
    assert.match(container.querySelector('.usage-btn').textContent, /42 tokens/)
    await event(button('清除项目缓存'), 'click')
    assert.match(container.textContent, /已清除当前项目的 2 项缓存/)
    assert.doesNotMatch(container.textContent, /已保存的追问|看提示词|项目架构图/)
    assert.equal(container.querySelector('.usage-row'), null)
    assert.match(container.querySelector('.usage-btn').textContent, /^0 tokens/)
    await event(button('关闭'), 'click')
    assert.equal(container.querySelector('.tree-file-btn .cached-dot'), null)
    assert.deepEqual(requests.slice(-3), [['/api/cache/clear', 'POST'], ['/api/atlas', 'GET'], ['/api/usage', 'GET']])
    await event(button('b.ts'), 'click')
    assert.equal(container.querySelector('.file-path').textContent, 'b.ts')
    await event(container.querySelector('.repo-name-btn'), 'click')
    assert.match(container.querySelector('.atlas-overview').textContent, /示例项目简介/)
  } finally { globalThis.fetch = previousFetch }
})

test('current annotations and markers follow the selected cache when switching, editing prompts and clearing', async t => {
  const tree = [{ name: 'main.ts', path: 'main.ts', type: 'file' }]
  const defaults = { block: 'base', overview: 'guide', ask: 'question' }
  let current = defaults, cleared = false, fileReads = 0, failClear = true
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost')
    const cached = parsed.searchParams.get('provider') === 'one' && current.block === 'base' && !cleared
    const fileTree = { tree, cachedPaths: cached ? ['main.ts'] : [] }
    switch (parsed.pathname) {
      case '/api/meta': return Response.json({ rootDir: '/repo', repoName: 'test', defaultProvider: 'one',
        availableProviders: ['one', 'two'], ollamaStatus: 'ready', recentRepos: [] })
      case '/api/atlas': return Response.json({ fileTree, staticInfo: { repoHash: 'hash', repoName: 'test', stack: [],
        totalCodeFiles: 1, summary: '', facts: { extensions: [] } } })
      case '/api/tree': return Response.json(fileTree)
      case '/api/prompts':
        if (options.method === 'PUT') current = JSON.parse(options.body)
        return Response.json({ current, defaults, presets: [], isCustom: false })
      case '/api/file':
        fileReads++
        return Response.json(cached ? { ...fixture(), cached } : { ...fixture(), annotation: null,
          skeleton: { totalCount: 2, segments: segments.map(segment => ({ ...segment, pending: true, note: '' })) } })
      case '/api/ask': return Response.json({ answer: '之前的回答', usage: { total: 15 } })
      case '/api/analyze-stream':
        return new Response('data: ' + JSON.stringify({ type: 'done', cached: false, annotation: fixture().annotation }) + '\n\n')
      case '/api/cache/clear':
        if (failClear) return Response.json({ error: '正在分析' }, { status: 409 })
        cleared = true
        return Response.json({ removed: 1 })
      case '/api/usage': return Response.json({ todayTokens: 0, totalTokens: 0, totalCalls: 0, byProvider: {}, entries: [] })
      default: throw new Error('Unexpected request ' + url)
    }
  })
  const check = cached => {
    assert.equal(Boolean(container.querySelector('.cached-dot')), cached)
    assert.equal(Boolean(container.querySelector('.file-summary')), cached)
    assert.equal(container.querySelector('.file-path').textContent, 'main.ts')
  }
  await act(async () => root.render(createElement(App)))
  await flush()
  await event(button('main.ts'), 'click')
  check(true)
  for (const provider of ['two', 'one']) {
    await event(container.querySelector('.model-trigger'), 'click')
    await event([...container.querySelectorAll('.model-option')].find(b => b.textContent === provider), 'click')
    check(provider === 'one')
  }
  for (const [slot, value] of [['区块追问', 'other'], ['右侧边注', 'changed'], ['右侧边注', 'base']]) {
    await event(container.querySelector('.prompt-btn'), 'click')
    await event(button(slot), 'click')
    const editor = container.querySelector('.prompt-editor-box')
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(editor, value)
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await event(container.querySelector('.prompt-foot .btn-run'), 'click')
    if (slot === '区块追问') assert.equal(fileReads, 3)
    check(value !== 'changed')
  }
  await event(button('追问'), 'click')
  await input(container.querySelector('.qa-input'), '之前的问题')
  await act(async () => container.querySelector('.qa-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await input(container.querySelector('.qa-input'), '草稿')
  await event(container.querySelector('.usage-btn'), 'click')
  await event(button('清除项目缓存'), 'click')
  assert.match(container.textContent, /之前的回答/)
  assert.equal(container.querySelector('.qa-input').value, '草稿')
  failClear = false
  await event(button('清除项目缓存'), 'click')
  await event(button('关闭'), 'click')
  check(false)
  await event(button('全文精读'), 'click')
  assert.match(container.textContent, /根据输入选择返回值/)
  assert.doesNotMatch(container.textContent, /之前的问题|之前的回答/)
  assert.equal(container.querySelector('.qa-input'), null)
  await event(button('追问'), 'click')
  assert.equal(container.querySelector('.qa-input').value, '')
})

test('home shows project positioning when language data is unavailable', async () => {
  const { RepoAtlas } = await tsImport('../web/src/components/RepoAtlas.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const data = {
    staticInfo: {
      repoName: 'demo', repoHash: 'demo', totalCodeFiles: 1, stack: ['Python'], summary: '命令行工具',
      facts: { extensions: [] },
    },
  }
  await act(async () => root.render(createElement(RepoAtlas, { data })))
  assert.deepEqual(calls, [])
  assert.equal(container.querySelector('.facts-langs'), null)
  assert.match(container.querySelector('.atlas-overview').textContent, /命令行工具/)
  assert.doesNotMatch(container.textContent, /搜索框旁|「符号」/)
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
  assert.equal(container.querySelector('.has-seg-bar'), null)
  await event(window, 'keydown', { key: 'n' })
  assert.ok(container.querySelector('.marginalia-rail'))
  assert.ok(container.querySelector('.has-seg-bar'))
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
  assert.ok(container.querySelector('.continuous-code-pane > .code-rows-track > .code-line.line-card-scope'))
  const pane = container.querySelector('.continuous-code-pane')
  Object.defineProperties(pane, {
    clientWidth: { value: 600, configurable: true },
    scrollWidth: { value: 1200, configurable: true },
    clientHeight: { value: 400, configurable: true },
    scrollHeight: { value: 1600, configurable: true },
  })
  pane.scrollTop = 10
  pane.scrollLeft = 40
  const pureFirstFrame = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 0, deltaY: 4, timeStamp: 100 })
  pane.dispatchEvent(pureFirstFrame)
  assert.equal(pureFirstFrame.defaultPrevented, true, 'latches gesture from frame 1 even when deltaX is 0')
  assert.equal(pane.scrollTop, 14)
  const diagonalFollowUp = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -5, deltaY: 2, timeStamp: 116 })
  pane.dispatchEvent(diagonalFollowUp)
  assert.equal(diagonalFollowUp.defaultPrevented, true, 'keeps horizontal axis locked through mid-gesture drift')
  assert.equal(pane.scrollTop, 16)
  assert.equal(pane.scrollLeft, 40)
  const nonCancelable = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: false, deltaX: 2, deltaY: 20, timeStamp: 132 })
  pane.dispatchEvent(nonCancelable)
  assert.equal(pane.scrollTop, 16, 'never double-scrolls when browser sends non-cancelable wheel frames')
  const intentionalHorizontal = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 42, deltaY: 6, timeStamp: 400 })
  pane.dispatchEvent(intentionalHorizontal)
  assert.equal(intentionalHorizontal.defaultPrevented, true, 'locks vertical drift during intentional horizontal gesture')
  assert.equal(pane.scrollLeft, 82)
  assert.equal(pane.scrollTop, 16)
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
  await input(container.querySelector('input[placeholder*="查找"]'), 'Helper')
  assert.ok(container.querySelector('[data-line="3"].search-active'))
  await event(button('预览'), 'click')
  assert.ok(container.querySelector('.md-body'))
  await render({ statusKind: 'loading' })
  assert.equal(container.querySelector('.md-body'), null)
  assert.ok(container.querySelector('[data-line="3"].search-active'))
})

test('preview ignores hidden source shortcuts and preserves folds and annotation visibility', async () => {
  await render({ file: fixture('guide.md') })
  await event(button('源码'), 'click')
  await event(window, 'keydown', { key: 'f' })
  assert.equal(container.querySelector('[data-line="3"]'), null)
  await event(button('预览'), 'click')
  await event(window, 'keydown', { key: 'f' })
  await event(window, 'keydown', { key: 'n' })
  await event(button('源码'), 'click')
  assert.equal(container.querySelector('[data-line="3"]'), null)
  assert.ok(container.querySelector('.marginalia-rail'))
  await event(window, 'keydown', { key: 'f' })
  assert.ok(container.querySelector('[data-line="3"]'))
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

test('JS and TS symbol clicks follow the binding at each position, including after escaped text', async () => {
  for (const [path, name] of [['main.ts', 'adjust'], ['run.js', 'combine']]) {
    const content = [
      `import { base as ${name} } from './math'`,
      `class View { ${name}() { return 1 } }`,
      `function shadow(${name}) {`,
      `  return ${name}(3)`,
      '}',
      'function run(obj) {',
      `  return "🌏<&" + obj.${name}(1) + ${name}(2) // ${name}`,
      '}',
    ].join('\n')
    const { outline, context } = analyzeSourceAstSync(content, path)
    await render({ file: { ...fixture(path), content, outline, totalLines: 8, foldRanges: [], annotation: null,
      symbolLinks: context.symbolLinks } })
    const links = [...container.querySelectorAll('.code-text .sym-link')]
    assert.deepEqual(links.map(el => [el.textContent, el.dataset.targetLine, el.dataset.spec]),
      [[name, '3', undefined], ['obj', '6', undefined], [name, undefined, './math']])
    assert.deepEqual([...container.querySelectorAll('.code-text')].map(line => line.textContent), content.split('\n'))
    await event(links[0], 'click')
    assert.equal(scrolled.at(-1).element.dataset.line, '3')
    await event(links[2], 'click')
    assert.deepEqual(calls.at(-1), ['symbol', './math', 'base'])
  }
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

test('highlighted import paths navigate without linking unrelated strings or changing source text', async () => {
  for (const [path, content, expected] of [
    ['entry.ts', "import { tool } from './a&b'\nimport './theme.css'\n// import './skip'\nconst from = './skip'", ['./a&b', './theme.css']],
    ['run.js', 'const x = require("../module"); const y = "./skip"\nconst task = import("@/jobs")', ['../module', '@/jobs']],
    ['app.go', 'import "example/part"\nimport (\n  lib "example/util"\n)\nvar message = "example/skip"', ['example/part', 'example/util']],
    ['hooks.go', 'import _ "example/init"\nimport (\n  . "example/tools"\n)', ['example/init', 'example/tools']],
  ]) {
    await render({ file: { ...fixture(path), content, totalLines: content.split('\n').length,
      annotation: null, outline: [], foldRanges: [] } })
    const links = [...container.querySelectorAll('.code-text .import-link')]
    assert.deepEqual(links.map(link => link.dataset.spec), expected)
    assert.deepEqual([...container.querySelectorAll('.code-text')].map(line => line.textContent), content.split('\n'))
    for (const link of links) {
      await event(link, 'click')
      assert.deepEqual(calls.at(-1), ['import', link.dataset.spec])
    }
  }
})

test('usage links retain question line numbers, support legacy labels and exclude other projects', async t => {
  const { UsageModal } = await tsImport('../web/src/components/UsageModal.tsx', { parentURL: import.meta.url,
    tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const entries = [
    { repo: 'app', repoKey: 'one', path: 'src/view.ts', startLine: 8, endLine: 9 },
    { repo: 'app', path: 'src/old.ts (追问 L12-L13)' },
    { repo: 'app', repoKey: 'two', path: 'src/view.ts' },
    { repo: 'other', path: 'src/old.ts' },
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json({ todayTokens: 0, totalTokens: 0, totalCalls: 4,
    currentRepo: { rootDir: '/one/app', key: 'one' }, entries, byProvider: {} }))
  await act(async () => root.render(createElement(UsageModal, { open: true, rootDir: '/one/app', repoName: 'app',
    onOpenFile: (...args) => calls.push(args), onClose() {} })))
  await flush()
  const links = [...container.querySelectorAll('.usage-file')]
  assert.equal(links.length, 2)
  for (const link of links) await event(link, 'click')
  assert.deepEqual(calls, [['src/view.ts', 8], ['src/old.ts', 12]])
})

test('automatic grouping respects fold boundaries and leaves incoming segments untouched', async () => {
  const file = fixture()
  const [outer, inner] = file.annotation.segments
  file.annotation.segments = [{ ...outer, endLine: 4 }, { ...outer, startLine: 5 }, inner]
  await render({ file })
  assert.deepEqual([...container.querySelectorAll('.stage-badge')].map(el => el.textContent),
    ['outer · 1/2', 'outer · 2/2'])
  assert.ok(file.annotation.segments.every(seg => !seg.parentGroup))
})

test('an interruption before the final overview offers summary-only resume', async () => {
  const file = fixture()
  file.annotation.completedCount = file.annotation.totalCount
  await render({ file })
  assert.equal(button('全文已精读'), undefined)
  await event(button('汇总全文概览'), 'click')
  assert.deepEqual(calls.at(-1), ['full', false])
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


test('reopening a changed file isolates delayed batches, completion and question responses', async t => {
  const repoKey = 'test-repo'
  let fileHash = 'revision-one'
  const jobs = []
  const question = Promise.withResolvers()
  let ask
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    if (pathname === '/api/meta' && searchParams.has('repoKey')) {
      assert.equal(searchParams.get('repoKey'), repoKey)
      return Response.json({ error: '当前项目已切换，请刷新页面后重试' }, { status: 409 })
    }
    if (pathname === '/api/meta') return Response.json({ rootDir: '/repo', repoKey, repoName: 'test', defaultProvider: 'mock',
      availableProviders: ['mock'], ollamaStatus: 'ready', recentRepos: [] })
    if (pathname === '/api/atlas' || pathname === '/api/file') assert.equal(searchParams.get('repoKey'), repoKey)
    if (pathname === '/api/atlas') return Response.json({
      fileTree: { tree: [{ name: 'main.ts', path: 'main.ts', type: 'file' }], cachedPaths: [] },
      staticInfo: { repoHash: 'snapshot', repoName: 'test', stack: [], totalCodeFiles: 1, summary: '', facts: { extensions: [] } },
    })
    if (pathname === '/api/file') {
      const file = fixture()
      file.annotation.summary = fileHash
      return Response.json({ ...file, repoKey, fileHash, content: fileHash === 'revision-one' ? source : source.replace('x * 2', 'x * 3') })
    }
    if (pathname === '/api/ask') {
      ask = { signal: options.signal, body: JSON.parse(options.body) }
      return question.promise
    }
    if (pathname === '/api/analyze-stream') {
      const body = JSON.parse(options.body)
      return new Response(new ReadableStream({ start(stream) { jobs.push({ stream, body, signal: options.signal }) } }))
    }
    return Response.json({})
  })
  const send = async (job, summary) => {
    const annotation = { ...fixture().annotation, summary }
    const events = [{ type: 'batch', annotation, batchIndex: 1, totalBatches: 1 }, { type: 'done', cached: false, annotation }]
    await act(async () => {
      for (const event of events) job.stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'))
      job.stream.close()
    })
    await flush()
  }
  await act(async () => root.render(createElement(App)))
  await flush()
  await event(button('main.ts'), 'click')
  await event(button('追问'), 'click')
  await input(container.querySelector('.qa-input'), '旧源码的问题')
  await act(async () => container.querySelector('.qa-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(ask.body.repoKey, repoKey)
  assert.equal(ask.body.fileHash, fileHash)
  await event(button('继续精读'), 'click')
  assert.equal(jobs[0].body.repoKey, repoKey)
  assert.equal(jobs[0].body.fileHash, fileHash)
  assert.ok(!('content' in jobs[0].body))
  await event(button('main.ts'), 'click')
  assert.equal(jobs[0].signal.aborted, false, 'reopening the same revision keeps the job')
  fileHash = 'revision-two'
  await event(button('main.ts'), 'click')
  assert.equal(jobs[0].signal.aborted, true)
  assert.equal(ask.signal.aborted, true)
  assert.match(container.textContent, /revision-two/)
  await event(button('继续精读'), 'click')
  assert.equal(jobs[1].body.fileHash, fileHash)
  await act(async () => question.resolve(Response.json({ answer: '旧问题的回答', usage: { total: 70 } })))
  await send(jobs[0], '过期批次')
  assert.doesNotMatch(container.textContent, /旧问题的回答|过期批次|revision-one/)
  assert.ok(button('暂停'), 'old completion cannot end the new job')
  assert.equal(container.querySelector('.cached-dot'), null)
  await send(jobs[1], '当前批次')
  assert.match(container.textContent, /当前批次/)
  assert.ok(container.querySelector('.cached-dot'))
  await event(container.querySelector('.model-trigger'), 'click')
  await event(button('刷新模型列表'), 'click')
  assert.match(container.textContent, /当前项目已切换，请刷新页面后重试/)
  assert.match(container.textContent, /当前批次/)
  assert.match(container.querySelector('.usage-btn').textContent, /^15 tokens/)
  await event(button('继续精读'), 'click')
  await act(async () => {
    const events = [
      { type: 'batch', annotation: fixture().annotation, batchIndex: 1, totalBatches: 1 },
      { type: 'usage', usage: { total: 45 } },
      { type: 'error', error: '汇总失败' },
    ]
    for (const event of events) jobs[2].stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'))
    jobs[2].stream.close()
  })
  await flush()
  assert.match(container.querySelector('.usage-btn').textContent, /^60 tokens/)
})

test('usage modal disables project cache clearing while a background file analysis is running', async t => {
  let stream
  t.mock.method(globalThis, 'fetch', async (url) => {
    const route = new URL(String(url), 'http://localhost').pathname
    if (route === '/api/meta') return Response.json({ rootDir: '/repo', repoName: 'test', defaultProvider: 'mock',
      availableProviders: ['mock'], ollamaStatus: 'ready', recentRepos: [] })
    if (route === '/api/atlas') return Response.json({
      fileTree: { tree: [{ name: 'main.ts', path: 'main.ts', type: 'file' }], cachedPaths: [] },
      staticInfo: { repoHash: 'snapshot', repoName: 'test', stack: [], totalCodeFiles: 1, summary: '', facts: { extensions: [] } },
    })
    if (route === '/api/file') return Response.json({ ...fixture('main.ts'), annotation: null })
    if (route === '/api/analyze-stream') {
      return new Response(new ReadableStream({ start(controller) { stream = controller } }))
    }
    if (route === '/api/usage') return Response.json({ todayTokens: 0, totalTokens: 0, totalCalls: 0, byProvider: {}, entries: [] })
    return Response.json({})
  })
  await act(async () => root.render(createElement(App)))
  await flush()
  await event(button('main.ts'), 'click')
  await event(button('文件导览'), 'click')
  await event(container.querySelector('.usage-btn'), 'click')
  assert.equal(button('清除项目缓存').disabled, true)
  await event(button('关闭'), 'click')
  const batch = { type: 'batch', annotation: fixture().annotation, batchIndex: 1, totalBatches: 2 }
  await act(async () => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(batch) + '\n\n')))
  await event(button('暂停'), 'click')
  await act(async () => stream.close())
  assert.ok(container.querySelector('.cached-dot'), 'Pausing after a checkpoint keeps the marker')
  assert.ok(container.querySelector('.file-summary'))
  await event(container.querySelector('.usage-btn'), 'click')
  assert.equal(button('清除项目缓存').disabled, false)
})

test('home shows project positioning and language distribution without additional requests', async () => {
  const previous = globalThis.fetch
  const requests = []
  const { RepoAtlas } = await tsImport('../web/src/components/RepoAtlas.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)) })
  const facts = {
    extensions: [
      { name: '.ts', count: 2325 },
      { name: '.mjs', count: 45 },
      { name: '.rs', count: 18 },
      { name: '.js', count: 6 },
      { name: '.sh', count: 3 },
    ],
  }
  globalThis.fetch = async url => {
    const parsed = new URL(String(url), 'http://localhost')
    requests.push(parsed.pathname)
    return Response.json({})
  }
  try {
    const data = {
      staticInfo: {
        facts, repoHash: 'abc', repoName: 'repo', totalCodeFiles: 2397, stack: ['Node / TS'],
        summary: '项目简介文字',
      },
    }
    await act(async () => root.render(createElement(RepoAtlas, { data })))
    await flush()
    assert.match(container.querySelector('.atlas-head').textContent, /2397 个源码文件/)
    assert.match(container.querySelector('.atlas-overview').textContent, /项目简介文字/)
    assert.doesNotMatch(container.querySelector('.atlas-overview').textContent, /候选入口/)
    const langText = container.querySelector('.facts-langs').textContent
    assert.match(langText, /\.ts97%.*(?:\.mjs2%).*其他1%/)
    assert.doesNotMatch(langText, /0%|\.js/)
    assert.equal(button('仓库事实'), undefined)
    assert.equal(button('项目导览'), undefined)
    assert.equal(button('清除项目缓存'), undefined)
    assert.deepEqual(requests, [])
  } finally { globalThis.fetch = previous }
})

test('sidebar searches files and definitions together and opens the exact source line', async () => {
  const { FileTree } = await tsImport('../web/src/components/FileTree.tsx', {
    parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../web/tsconfig.json', import.meta.url)),
  })
  const previous = globalThis.fetch
  const requests = []
  globalThis.fetch = async url => {
    const params = new URL(url, 'http://localhost').searchParams
    requests.push(params)
    return Response.json(params.get('q') === 'read' ? { total: 1, limit: 8, items: [
      { section: 'symbols', file: 'lib/other.ts', name: 'readText', kind: 'fn', line: 17 },
    ] } : { total: 0, limit: 8, items: [] })
  }
  const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 340)))
  const renderTree = repoHash => act(async () => root.render(createElement(FileTree, {
    repoHash, tree: ['index.ts', 'read.ts'].map(name => ({ name, path: name, type: 'file' })),
    cachedPaths: new Set(), analyzingPaths: new Set(), expandedDirs: new Set(),
    onSelectFile: (...args) => calls.push(args),
  })))
  try {
    await renderTree('snapshot')
    const search = container.querySelector('.search-box input')
    assert.equal(button('符号'), undefined)
    assert.equal(search.placeholder, '搜索文件、函数、类或类型')
    await input(search, 'rea')
    await input(search, ' read ')
    assert.ok(button('read.ts'))
    assert.equal(button('index.ts'), undefined)
    assert.equal(requests.length, 0)
    await settle()
    assert.equal(requests.length, 1)
    assert.deepEqual(Object.fromEntries(requests[0]), { repoHash: 'snapshot', section: 'symbols', q: 'read', page: '0' })
    await event(button('read.ts'), 'click')
    assert.deepEqual(calls.pop(), ['read.ts'])
    await event(button('readText'), 'click')
    assert.deepEqual(calls.pop(), ['lib/other.ts', 17])
    await input(search, 'index')
    assert.equal(button('readText'), undefined)
    await settle()
    assert.ok(button('index.ts'))
    assert.doesNotMatch(container.textContent, /没有匹配/)
    await input(search, 'absent')
    await settle()
    assert.match(container.textContent, /没有匹配/)
    await input(search, '')
    assert.ok(button('index.ts') && button('read.ts'))
    assert.equal(container.querySelector('.facts-results'), null)
    await renderTree(undefined)
    assert.equal(search.placeholder, '搜索文件')
    await input(search, 'read')
    await settle()
    assert.ok(button('read.ts'))
    assert.equal(requests.length, 3)
  } finally { globalThis.fetch = previous }
})

test('reopening the same source honors invalidated annotations and a stale stream removes its cache marker', async t => {
  let stream
  const file = { ...fixture(), repoKey: 'repo', fileHash: 'unchanged', annotation: null,
    skeleton: { segments: segments.map(s => ({ ...s, pending: true })), totalCount: 2 } }
  t.mock.method(globalThis, 'fetch', async url => {
    const route = new URL(String(url), 'http://localhost').pathname
    if (route === '/api/meta') return Response.json({ rootDir: '/repo', repoKey: 'repo', repoName: 'test', defaultProvider: 'mock',
      availableProviders: ['mock'], ollamaStatus: 'ready', recentRepos: [] })
    if (route === '/api/atlas') return Response.json({
      fileTree: { tree: [{ name: file.path, path: file.path, type: 'file' }], cachedPaths: [] },
      staticInfo: { repoHash: 'snapshot', repoName: 'test', stack: [], totalCodeFiles: 1, summary: '', facts: { extensions: [] } },
    })
    if (route === '/api/file') return Response.json(file)
    if (route === '/api/analyze-stream') {
      return new Response(new ReadableStream({ start(controller) { stream = controller } }))
    }
    return Response.json({})
  })
  const frame = async event => {
    await act(async () => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n')))
    await flush()
  }
  await act(async () => root.render(createElement(App)))
  await flush()
  await event(button('main.ts'), 'click')
  await event(button('全文精读'), 'click')
  const annotation = { ...fixture().annotation, summary: '过期注解' }
  await frame({ type: 'batch', annotation, batchIndex: 1, totalBatches: 2 })
  assert.match(container.textContent, /过期注解/)
  assert.ok(container.querySelector('.analyzing-dot'))
  await event(button('main.ts'), 'click')
  assert.doesNotMatch(container.textContent, /过期注解/)
  await frame({ type: 'error', error: '依赖文件已变化', stale: true })
  assert.equal(container.querySelector('.cached-dot'), null)
  assert.match(container.textContent, /依赖文件已变化/)
  await event(button('全文精读'), 'click')
  await frame({ type: 'batch', annotation, batchIndex: 1, totalBatches: 2 })
  await frame({ type: 'error', error: '分析提示词已变化', stale: true })
  assert.doesNotMatch(container.textContent, /过期注解/)
  assert.equal(container.querySelector('.cached-dot'), null)
})
