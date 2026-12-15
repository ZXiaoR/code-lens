import type { ApiResponseMap, AnalyzeStreamEvent, BatchDeltaEvent, ApiError } from '../../shared/api.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FileAnalysisError, listCachedPaths, prepareFileAnalysis, readFileCheckpoint, readSourceSnapshot } from '../analysis/file-service.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { analyzeSourceAstSync, warmAstForPath } from '../code/ast.js'
import { buildFileSkeleton } from '../code/chunker.js'
import { createRepoSnapshots } from '../analysis/repo-snapshot.js'
import {
  appendUsageLog,
  clearProjectCache,
  readRecentRepos,
  readUsageSummary,
  recordRecentRepo,
  repositoryKey,
} from '../storage/cache.js'
import {
  DEFAULT_PROMPTS,
  PROMPT_PRESETS,
  isCustomPromptConfig,
  readPromptConfig,
  writePromptConfig,
} from '../analysis/prompts.js'
import { askAboutBlockWithOllama } from '../analysis/block-question.js'
import { inspectOllamaStatus } from '../llm/ollama-client.js'
import {
  resolveImportTarget,
  resolveSymbolTarget,
  scanTree,
} from '../code/tree.js'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

const MAX_BODY_BYTES = 2 * 1024 * 1024

function sendJson<T = unknown>(res: ServerResponse, status: number, obj: T) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

function streamEvents(res: ServerResponse) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  return (payload: AnalyzeStreamEvent | BatchDeltaEvent) => {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }
}

function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    req.on('data', (c: Buffer) => {
      bytes += c.length
      if (bytes > MAX_BODY_BYTES) {
        req.destroy()
        reject(new Error('Request payload too large (>2MB)'))
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {})
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function expandHome(inputPath) {
  const trimmed = String(inputPath || '').trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/')) return path.join(os.homedir(), trimmed.slice(2))
  return trimmed
}

function formatRecentRepos() {
  return readRecentRepos().map((p) => ({ path: p, name: path.basename(p) }))
}

function serveStatic(res, webDistDir, pathname) {
  const clean = pathname === '/' ? '/index.html' : pathname
  const target = path.resolve(webDistDir, `.${clean}`)
  if (target !== webDistDir && !target.startsWith(webDistDir + path.sep)) {
    res.writeHead(403)
    res.end('Forbidden')
    return
  }
  const filePath =
    fs.existsSync(target) && fs.statSync(target).isFile()
      ? target
      : path.join(webDistDir, 'index.html')

  if (!fs.existsSync(filePath)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Frontend not built yet. Run `npm run build` in the code-lens directory.')
    return
  }
  const ext = path.extname(filePath).toLowerCase()
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    ...(ext === '.html' ? { 'Cache-Control': 'no-cache' } : {}),
  })
  fs.createReadStream(filePath).pipe(res)
}

export function createRequestHandler({ initialRootDir, defaultModel, webDistDir }: {initialRootDir: string; defaultModel: string; webDistDir: string}) {
  let rootDir = initialRootDir
  const snapshots = createRepoSnapshots()
  const cacheWriters = new Map<IncomingMessage, string>()
  recordRecentRepo(rootDir)

  return async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const controller = new AbortController()
    const onDisconnect = () => { if (!res.writableEnded) controller.abort() }
    res.on('close', onDisconnect)
    req.on('aborted', onDisconnect)
    if (res.destroyed || req.aborted) controller.abort()
    const signal = controller.signal

    try {
      const expectedRepo = url.searchParams.get('repoKey')
      if (req.method === 'GET' && url.pathname.startsWith('/api/') && expectedRepo !== null && expectedRepo !== repositoryKey(rootDir)) {
        return sendJson<ApiError>(res, 409, { error: '当前项目已切换，请刷新页面后重试' })
      }
      if (req.method === 'POST' && url.pathname === '/api/cache/clear') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
          return sendJson<ApiError>(res, 415, { error: '请使用 JSON 请求清理缓存' })
        }
        const body = await readBody(req)
        if (body?.rootDir !== rootDir) {
          return sendJson<ApiError>(res, 409, { error: '当前项目已切换，请刷新后重试' })
        }
        if ([...cacheWriters.values()].includes(rootDir)) {
          return sendJson<ApiError>(res, 409, { error: '当前项目正在生成内容，请稍后再清理缓存' })
        }
        const removed = clearProjectCache(rootDir, () => snapshots.load(rootDir).snapshot.info.home.repoHash)
        snapshots.clear()
        return sendJson<ApiResponseMap['/api/cache/clear']>(res, 200, { removed })
      }
      if (req.method === 'GET' && url.pathname === '/api/meta') {
        const repoRoot = rootDir
        const ollama = await inspectOllamaStatus(defaultModel)
        return sendJson<ApiResponseMap['/api/meta']>(res, 200, {
          rootDir: repoRoot,
          repoKey: repositoryKey(repoRoot),
          repoName: path.basename(repoRoot),
          defaultProvider: ollama.selectedModel,
          availableProviders: ollama.models,
          ollamaStatus: ollama.status,
          recommendedModel: defaultModel,
          recentRepos: formatRecentRepos(),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/browse-dirs') {
        const rawDir = url.searchParams.get('dir') || path.dirname(rootDir)
        const resolved = path.resolve(expandHome(rawDir))
        const targetDir =
          fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
            ? resolved
            : os.homedir()
        const parentDir = path.dirname(targetDir)
        let subdirs: { name: string; path: string }[] = []
        try {
          subdirs = fs
            .readdirSync(targetDir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
            .map((e) => ({ name: e.name, path: path.join(targetDir, e.name) }))
            .sort((a, b) => a.name.localeCompare(b.name))
        } catch {}
        return sendJson<ApiResponseMap['/api/browse-dirs']>(res, 200, {
          currentDir: targetDir,
          parentDir: parentDir !== targetDir ? parentDir : null,
          subdirs,
        })
      }

      if (req.method === 'POST' && url.pathname === '/api/switch-repo') {
        const body = await readBody(req)
        const rawPath = expandHome(body.path || '')
        if (!rawPath) return sendJson<ApiError>(res, 400, { error: '请输入目标项目目录路径' })
        const nextRoot = path.resolve(rawPath)
        if (!fs.existsSync(nextRoot) || !fs.statSync(nextRoot).isDirectory()) {
          return sendJson<ApiError>(res, 404, { error: `目录不存在: ${nextRoot}` })
        }
        if (nextRoot !== rootDir) snapshots.clear()
        rootDir = nextRoot
        recordRecentRepo(rootDir)
        console.log(`[code-lens] Switched active repo to ${rootDir}`)
        return sendJson<ApiResponseMap['/api/switch-repo']>(res, 200, {
          rootDir,
          repoKey: repositoryKey(rootDir),
          repoName: path.basename(rootDir),
          recentRepos: formatRecentRepos(),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/facts') {
        const section = url.searchParams.get('section')
        const page = Number(url.searchParams.get('page') || 0)
        if (section !== 'symbols' || url.searchParams.has('pair')
          || !Number.isSafeInteger(page) || page < 0) {
          return sendJson<ApiError>(res, 400, { error: '无效的查询类型或页码' })
        }
        const repo = await snapshots.prepare(rootDir, true)
        if (!repo) return sendJson<ApiError>(res, 409, { error: '项目已变化，请刷新首页后重试' })
        const snapshot = snapshots.search(repo)
        if (url.searchParams.get('repoHash') !== snapshot.info.home.repoHash) {
          return sendJson<ApiError>(res, 409, { error: '项目已变化，请刷新首页后重试' })
        }
        return sendJson<ApiResponseMap['/api/facts']>(res, 200,
          snapshot.info.factPage(url.searchParams.get('q') || '', page))
      }

      if (req.method === 'GET' && url.pathname === '/api/atlas') {
        const repoRoot = rootDir
        const provider = url.searchParams.get('provider') || defaultModel
        const repo = await snapshots.prepare(repoRoot)
        if (!repo) return sendJson<ApiError>(res, 409, { error: '项目已变化，请刷新首页后重试' })
        const { snapshot, tree } = snapshots.load(repo)
        const fileTree = url.searchParams.get('includeTree') === '1'
          ? { tree, cachedPaths: listCachedPaths(repoRoot, provider, tree) }
          : undefined
        return sendJson<ApiResponseMap['/api/atlas']>(res, 200, { staticInfo: snapshot.info.home, fileTree })
      }

      if (url.pathname === '/api/prompts' && (req.method === 'GET' || req.method === 'PUT')) {
        const current = req.method === 'PUT' ? writePromptConfig(await readBody(req)) : readPromptConfig()
        return sendJson<ApiResponseMap['/api/prompts']>(res, 200, {
          current,
          defaults: DEFAULT_PROMPTS,
          presets: PROMPT_PRESETS,
          isCustom: isCustomPromptConfig(current),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/tree') {
        const provider = url.searchParams.get('provider') || defaultModel
        const tree = scanTree(rootDir)
        return sendJson<ApiResponseMap['/api/tree']>(res, 200, {
          tree,
          cachedPaths: listCachedPaths(rootDir, provider, tree),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/resolve-import') {
        const from = url.searchParams.get('from') || ''
        if (url.searchParams.has('fileHash')) {
          readSourceSnapshot(rootDir, from, { repoKey: expectedRepo, fileHash: url.searchParams.get('fileHash') })
        }
        const spec = url.searchParams.get('spec') || ''
        const symbol = url.searchParams.get('symbol') || ''
        if (symbol) {
          const resolved = resolveSymbolTarget(rootDir, from, spec, symbol)
          if (!resolved) return sendJson<ApiError>(res, 404, { error: 'Target file not found' })
          return sendJson<ApiResponseMap['/api/resolve-import']>(res, 200, resolved)
        }
        const resolved = resolveImportTarget(rootDir, from, spec)
        if (!resolved) return sendJson<ApiError>(res, 404, { error: 'Target file not found' })
        return sendJson<ApiResponseMap['/api/resolve-import']>(res, 200, { path: resolved })
      }

      if (req.method === 'GET' && url.pathname === '/api/usage') {
        return sendJson<ApiResponseMap['/api/usage']>(res, 200, await readUsageSummary({ rootDir }))
      }

      if (req.method === 'GET' && url.pathname === '/api/file') {
        const repoRoot = rootDir
        const relPath = url.searchParams.get('path') || ''
        const provider = url.searchParams.get('provider') || defaultModel
        const { content, fileHash, repoKey } = readSourceSnapshot(repoRoot, relPath)
        const lines = content.split('\n')
        await warmAstForPath(relPath)
        const astInfo = analyzeSourceAstSync(content, relPath)
        const cached = readFileCheckpoint(repoRoot, relPath, provider, content, lines)
        const isMd = /\.(md|mdx|markdown)$/i.test(relPath)
        const skeleton = !cached && !isMd ? buildFileSkeleton(content, relPath, lines) : undefined
        return sendJson<ApiResponseMap['/api/file']>(res, 200, {
          path: relPath,
          repoKey, fileHash,
          content,
          totalLines: lines.length,
          cached: Boolean(cached),
          annotation: cached,
          skeleton,
          embeddedLanguages: astInfo.embeddedLanguages,
          parseStatus: !astInfo.hasAst ? 'fallback' : astInfo.hasErrors ? 'partial' : 'parsed',
          foldRanges: astInfo.foldRanges,
          outline: astInfo.outline,
          symbolLinks: astInfo.context?.symbolLinks,
        })
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze-stream') {
        cacheWriters.set(req, rootDir)
        const repoRoot = rootDir
        const body = await readBody(req)
        const analysis = await prepareFileAnalysis({ rootDir: repoRoot, defaultModel, body, signal })
        const sendEvent = streamEvents(res)
        try {
          const result = await analysis.run(sendEvent, body.batchDeltas === true ? sendEvent : undefined)
          sendEvent({ type: 'done', ...result })
        } catch (err) {
          if (!signal.aborted && err?.name !== 'AbortError') {
            sendEvent({ type: 'error', error: err instanceof Error ? err.message : String(err),
              stale: err instanceof FileAnalysisError && err.statusCode === 409 || undefined })
          }
        } finally {
          if (!res.writableEnded && !res.destroyed) res.end()
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/ask') {
        const repoRoot = rootDir
        cacheWriters.set(req, repoRoot)
        const body = await readBody(req)
        const relPath = String(body.path || '')
        const question = String(body.question || '').trim()
        const provider = String(body.provider || defaultModel)
        const startLine = Math.max(1, Number(body.startLine) || 1)
        const endLine = Math.max(startLine, Number(body.endLine) || startLine)
        if (!question) return sendJson<ApiError>(res, 400, { error: '请输入追问内容' })

        const { content } = readSourceSnapshot(repoRoot, relPath, body)
        const allLines = content.split('\n')
        const clampedEnd = Math.min(allLines.length, endLine)
        const code = allLines.slice(startLine - 1, clampedEnd).join('\n')

        const promptCfg = readPromptConfig()
        const result = await askAboutBlockWithOllama({
          relPath,
          fileSummary: String(body.fileSummary || ''),
          fileFlow: String(body.fileFlow || ''),
          blockTitle: String(body.blockTitle || ''),
          startLine,
          endLine: clampedEnd,
          code,
          question,
          model: provider,
          askPrompt: promptCfg.ask,
          signal,
        })

        appendUsageLog({
          ts: new Date().toISOString(),
          repo: path.basename(repoRoot),
          rootDir: repoRoot, path: relPath, startLine, endLine: clampedEnd,
          provider,
          elapsedMs: result.elapsedMs,
          usage: result.usage,
          prompt: result.prompt,
        })

        return sendJson<ApiResponseMap['/api/ask']>(res, 200, {
          answer: result.answer,
          elapsedMs: result.elapsedMs,
          usage: result.usage,
        })
      }

      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        return serveStatic(res, webDistDir, url.pathname)
      }

      sendJson<ApiError>(res, 404, { error: 'Not found' })
    } catch (err) {
      if (signal.aborted || err?.name === 'AbortError') return
      console.error('[code-lens] Error:', err)
      if (!res.headersSent) {
        sendJson<ApiError>(res, err instanceof FileAnalysisError ? err.statusCode : 500, { error: err?.message || String(err) })
      }
    } finally {
      cacheWriters.delete(req)
      res.off('close', onDisconnect)
      req.off('aborted', onDisconnect)
    }
  }
}
