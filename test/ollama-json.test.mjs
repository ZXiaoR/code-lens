import assert from 'node:assert/strict'
import test from 'node:test'
import { ModelOutputError } from '../server/llm/ollama-client.ts'
import { requestOllamaJson } from '../server/llm/ollama-json.ts'
import { analyzeFileWithOllama } from '../server/analysis/file-pipeline.ts'

const options = {
  baseUrl: 'http://ollama.test', model: 'test', prompt: '输出 JSON', userContent: '代码',
  numPredict: 1000, stage: '测试文件：概览',
  validate: (value) => typeof value.summary === 'string',
}
const response = (content, extra = {}) => new Response(JSON.stringify({
  message: { content }, done_reason: 'stop', prompt_eval_count: 10, eval_count: 20, ...extra,
}), { headers: { 'Content-Type': 'application/json' } })

test('malformed JSON retries with a larger budget and counts both attempts', async (t) => {
  const calls = []
  const usage = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body))
    return response(calls.length === 1 ? '{"summary": ["a" "b"]}' : '{"summary":"恢复"}')
  })
  const result = await requestOllamaJson({ ...options, onUsage: (...args) => usage.push(args) })
  assert.equal(result.parsed.summary, '恢复')
  assert.deepEqual(calls.map((c) => c.options.num_predict), [1000, 2000])
  assert.equal(usage.length, 2)
  assert.match(calls[1].messages[0].content, /上次输出未通过校验/)
})

test('length termination retries even when the partial result is valid JSON', async (t) => {
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => {
    count++
    return response('{"summary":"摘要"}', { done_reason: count === 1 ? 'length' : 'stop' })
  })
  await requestOllamaJson(options)
  assert.equal(count, 2)
})

test('invalid shape fails with stage and model after bounded retries', async (t) => {
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => { count++; return response('{}') })
  await assert.rejects(requestOllamaJson(options), (err) => {
    assert.ok(err instanceof ModelOutputError)
    assert.match(err.message, /测试文件：概览.*字段结构.*模型 test/)
    return true
  })
  assert.equal(count, 2)
})

test('HTTP failures and cancellation never retry inference', async (t) => {
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => { count++; return new Response('missing model', { status: 404 }) })
  await assert.rejects(requestOllamaJson(options), /ollama pull test/)
  assert.equal(count, 1)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(requestOllamaJson({ ...options, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(count, 1)
})

test('cancellation between malformed output and retry stops immediately', async (t) => {
  const controller = new AbortController()
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => { count++; return response('broken') })
  await assert.rejects(requestOllamaJson({
    ...options, signal: controller.signal, onUsage: () => controller.abort(),
  }), { name: 'AbortError' })
  assert.equal(count, 1)
})

test('file analysis reads source first, splits failed groups, and summarizes only after all blocks', async (t) => {
  const requests = []
  const events = []
  let overviewCalls = 0
  let failedBatch = null
  const completed = new Set()
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    const user = body.messages[1].content
    const ids = user.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
    if (!ids) {
      overviewCalls++
      assert.equal(completed.size, 14)
      assert.match(user, /已完成精读的证据/)
      assert.match(user, /说明 14/)
      return response('{"summary":"文件摘要","flow":"输入 → 处理"}')
    }
    assert.equal(overviewCalls, 0)
    assert.equal(body.think, false)
    assert.equal(body.format.type, 'object')
    assert.match(user, /return items.map/)
    if (ids.length > 1 && ids[0] > 1) {
      failedBatch = ids
      return response('{"blocks": [')
    }
    for (const id of ids) {
      assert.ok(!completed.has(id), 'completed blocks must not be regenerated')
      completed.add(id)
    }
    return response(JSON.stringify({ blocks: ids.map((id) => ({
      id, title: `标题 ${id}`, role: `说明 ${id}`, importance: 'normal', category: 'core',
      why: '', keyLines: [], pitfalls: [],
    })) }))
  })
  const content = Array.from({ length: 14 }, (_, i) =>
    `export function work${i}(items) {\n  return items.map(item => item.value * 2)\n}`,
  ).join('\n\n')
  const result = await analyzeFileWithOllama({
    relPath: 'recovery.js', content, model: 'test', onProgress: (event) => events.push(event),
  })
  assert.ok(failedBatch?.length > 1)
  assert.equal(overviewCalls, 1)
  assert.equal(result.summary, '文件摘要')
  assert.equal(result.segments.length, 14)
  assert.ok(result.segments.every((segment) => segment.note.startsWith('说明')))
  assert.ok(events.findIndex((event) => event.type === 'summarizing') > events.findLastIndex((event) => event.type === 'batch'))
  assert.equal(result.usage.total, requests.length * 30)
  assert.equal(result.analysisVersion, 5)
})

test('large evidence sets are summarized hierarchically without dropping chapters', async (t) => {
  const completedIds = new Set()
  let summaryCalls = 0
  const evidenceSources = new Set()
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const user = JSON.parse(init.body).messages[1].content
    const ids = user.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
    if (ids) {
      ids.forEach((id) => completedIds.add(id))
      return response(JSON.stringify({ blocks: ids.map((id) => ({
        id, title: `章节 ${id}`, role: '根据输入改变状态。'.repeat(300), why: '',
        importance: 'core', category: 'core', keyLines: [], pitfalls: [],
      })) }))
    }
    assert.equal(completedIds.size, 6)
    summaryCalls++
    for (const match of user.matchAll(/evidence\.js:L\d+-L\d+/g)) evidenceSources.add(match[0])
    return response(JSON.stringify({ summary: `汇总 ${summaryCalls}：处理输入并改变状态`, flow: '输入 → 判断 → 更新状态' }))
  })
  const content = Array.from({ length: 6 }, (_, i) => `function phase${i}(items) {\n for (const item of items) {\n  if (item.active) console.log(item)\n }\n}`).join('\n\n')
  const result = await analyzeFileWithOllama({ relPath: 'evidence.js', content, model: 'test' })
  assert.equal(result.segments.length, 6)
  assert.equal(evidenceSources.size, 6)
  assert.ok(summaryCalls > 1)
})

test('single-block analysis injects exact keyLines range feedback on retry and safely strips stubborn dependency keyLines without crashing', async (t) => {
  const promptsSeen = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    promptsSeen.push(body.messages[0].content)
    const user = body.messages[1].content
    const ids = user.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
    if (!ids) {
      return response('{"summary":"主入口概览","flow":"解析参数 → 判断交互模式"}')
    }
    // Simulate qwen3:14b stubbornly citing helper definition L1 alongside valid in-block L5, L6
    return response(JSON.stringify({
      blocks: [{
        id: ids[0],
        importance: 'core',
        category: 'branch',
        title: '判定终端交互模式',
        role: '同时要求标准输入输出为 TTY 且不属于纯运行时元数据命令时才开启交互模式。',
        why: '',
        keyLines: [
          { line: 'L1', note: '辅助函数定义（越界引用）' },
          { line: 'L5, L6', note: '交互模式综合判定条件' },
        ],
        pitfalls: [],
      }],
    }))
  })

  const content = [
    'function isPlainMeta(p) { return Boolean(p.meta) }',
    '',
    'export function decideMode(parsed) {',
    '  const tty = process.stdin.isTTY && process.stdout.isTTY',
    '  const interactive = tty && !isPlainMeta(parsed)',
    '  return interactive ? "interactive" : "headless"',
    '}',
  ].join('\n')

  const result = await analyzeFileWithOllama({
    relPath: 'main.ts',
    content,
    model: 'qwen3:14b',
    mode: 'section',
    targetStartLine: 3,
  })

  // Retry prompt on attempt 2 must explicitly tell the model which keyLines line was out of range!
  assert.equal(promptsSeen.length, 2)
  assert.match(promptsSeen[1], /keyLines 行号 "L1" 不在目标范围 L3-L7 内/)

  // Final recovery preserves the valid explanation & in-range L5/L6 while stripping out-of-range L1!
  const targetSeg = result.segments.find((s) => s.startLine === 3)
  assert.equal(targetSeg?.title, '判定终端交互模式')
  assert.deepEqual(targetSeg?.keyLines?.map((k) => k.line), ['L5', 'L6'])
})
