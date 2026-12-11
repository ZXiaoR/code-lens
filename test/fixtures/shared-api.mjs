import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { createRequestHandler } from '../../server/http/router.ts'
import * as client from '../../web/src/api/client.ts'

const root = path.join(process.env.HOME, 'repo')
fs.mkdirSync(root)
fs.writeFileSync(path.join(root, 'main.ts'), "import { twice } from './helper.js'\nexport function calculate(x: number) { return twice(x) }\n")
fs.writeFileSync(path.join(root, 'helper.ts'), 'export function twice(x: number) { return x * 2 }\n')
let base, modelCalls = 0
const nativeFetch = globalThis.fetch
// Keep the frontend request builder, HTTP server, SSE decoder and disk cache
// real. Only Ollama is mocked; relative browser URLs are resolved for Node.
globalThis.fetch = async (url, options) => {
  if (String(url).endsWith('/api/tags')) return new Response('{"models":[{"name":"test"}]}')
  if (!String(url).endsWith('/api/chat')) return nativeFetch(String(url).startsWith('/') ? base + url : url, options)
  modelCalls++
  const body = JSON.parse(options.body), prompt = body.messages[0].content
  const ids = body.messages[1].content.match(/仅输出区块 id 为 \[([\d, ]+)\]/)?.[1].split(',').map(Number)
  const parsed = prompt.includes('资深架构师') ? {
    tagline: '本地工具', architectureFlow: '入口 → 处理', modules: [{ name: '工具', role: '处理输入', keyFiles: ['main.ts'] }],
    readingPath: [{ title: '阅读入口', path: 'main.ts', focus: '输入输出' }],
  } : ids ? { blocks: ids.map(id => ({ id, title: '计算', role: '返回输入的两倍', importance: 'normal', category: 'core',
    why: '', keyLines: [], pitfalls: [] })) } : { summary: '计算结果', flow: '输入 → 两倍' }
  return new Response(JSON.stringify({ message: { content: body.format ? JSON.stringify(parsed) : '返回输入的两倍' },
    done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }))
}
const server = http.createServer(createRequestHandler({ initialRootDir: root, defaultModel: 'test', webDistDir: root }))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
base = 'http://127.0.0.1:' + server.address().port
try {
  const meta = await client.fetchMeta()
  assert.equal(meta.ollamaStatus, 'ready')
  assert.equal(meta.rootDir, root)
  assert.deepEqual(meta.availableProviders, ['test'])
  assert.equal((await client.browseDirs(root)).currentDir, root)
  assert.ok((await client.fetchTree('test')).tree.some(node => node.path === 'main.ts'))
  const file = await client.fetchFile('main.ts', 'test')
  assert.equal(file.cached, false)
  assert.ok(file.skeleton.segments.length)
  assert.equal(await client.resolveImport('main.ts', './helper.js'), 'helper.ts')
  assert.equal((await client.resolveSymbol('main.ts', './helper.js', 'twice')).path, 'helper.ts')
  const prompts = await client.fetchPrompts()
  assert.ok(prompts.presets.length)
  assert.deepEqual((await client.savePrompts(prompts.current)).current, prompts.current)

  const events = []
  await client.analyzeFileStream('main.ts', 'test', false, { mode: 'full', onEvent: event => events.push(event) })
  for (const kind of ['init', 'batch', 'summarizing', 'overview', 'done']) {
    assert.ok(events.some(event => event.type === kind), 'Missing SSE event: ' + kind)
  }
  const done = events.at(-1)
  assert.equal(done.annotation.complete, true)
  assert.equal(done.annotation.usage.cachedInput, 0)
  assert.ok(done.annotation.dependencyFiles.some(file => file.path === 'helper.ts'))
  const beforeCache = modelCalls
  const ordinary = await client.analyzeFile('main.ts', 'test')
  assert.equal(ordinary.cached, true)
  assert.deepEqual(ordinary.annotation, done.annotation)
  assert.equal(modelCalls, beforeCache)
  assert.deepEqual((await client.fetchFile('main.ts', 'test')).annotation, done.annotation)

  const ask = await client.askAboutBlock({ path: 'main.ts', provider: 'test', startLine: 2, endLine: 2, question: '返回什么？' })
  assert.equal(ask.answer, '返回输入的两倍')
  assert.equal(ask.usage.total, 15)
  const atlas = await client.generateAtlas('test', true)
  assert.equal(atlas.atlas.tagline, '本地工具')
  assert.ok(Array.isArray(atlas.staticInfo.subPackages))
  assert.equal('allFileSet' in atlas.staticInfo, false)
  assert.equal((await client.fetchAtlas('test')).cached, true)
  const usage = await client.fetchUsage()
  assert.equal(usage.totalTokens, modelCalls * 15)
  assert.ok(usage.entries.every(entry => entry.usage.total === entry.usage.input + entry.usage.output))

  const errorEvents = []
  await assert.rejects(client.analyzeFileStream('missing.ts', 'test', false, { onEvent: event => errorEvents.push(event) }), /File not found/)
  assert.deepEqual(errorEvents, [])
  const other = path.join(process.env.HOME, 'other'); fs.mkdirSync(other)
  const switched = await client.switchRepo(other)
  assert.equal(switched.rootDir, other)
  assert.ok(switched.recentRepos.some(repo => repo.path === root))
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
