import type { ApiResponseMap, AnalyzeStreamEvent, ApiError } from '../../shared/api.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FileAnalysisError, prepareFileAnalysis, readAlignedCache, readAnalysisSource } from '../analysis/file-service.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { analyzeSourceAstSync, warmAstForPath } from '../code/ast.js'
import { buildFileSkeleton } from '../code/chunker.js'
import { generateRepoAtlas } from '../analysis/repo-guide.js'
import { readAtlasCache, writeAtlasCache } from '../storage/atlas-cache.js'
import { scanRepoStatic } from '../code/repo-scan.js'
import {
  appendUsageLog,
  hashContent,
  listCachedPaths,
  readRecentRepos,
  readUsageSummary,
  recordCachedPath,
  recordRecentRepo,
} from '../storage/cache.js'
import {
  DEFAULT_PROMPTS,
  PROMPT_PRESETS,
  getAnalysisPromptTag,
  isCustomPromptConfig,
  readPromptConfig,
  writePromptConfig,
} from '../analysis/prompts.js'
import { askAboutBlockWithOllama } from '../analysis/block-question.js'
import { inspectOllamaStatus } from '../llm/ollama-client.js'
import {
  resolveImportTarget,
  resolveSafePath,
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
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    let raw = ''
    let bytes = 0
    req.on('data', (c) => {
      bytes += c.length
      if (bytes > MAX_BODY_BYTES) {
        req.destroy()
        reject(new Error('Request payload too large (>2MB)'))
        return
      }
      raw += c.toString()
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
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
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' })
  fs.createReadStream(filePath).pipe(res)
}

export function createRequestHandler({ initialRootDir, defaultModel, webDistDir }: {initialRootDir: string; defaultModel: string; webDistDir: string}) {
  let rootDir = initialRootDir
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
      if (req.method === 'GET' && url.pathname === '/api/meta') {
        const ollama = await inspectOllamaStatus(defaultModel)
        return sendJson<ApiResponseMap['/api/meta']>(res, 200, {
          rootDir,
          repoName: path.basename(rootDir),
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
        rootDir = nextRoot
        recordRecentRepo(rootDir)
        console.log(`[code-lens] Switched active repo to ${rootDir}`)
        return sendJson<ApiResponseMap['/api/switch-repo']>(res, 200, {
          rootDir,
          repoName: path.basename(rootDir),
          recentRepos: formatRecentRepos(),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/atlas') {
        const provider = url.searchParams.get('provider') || defaultModel
        const info = scanRepoStatic(rootDir)
        const cached = readAtlasCache(info.repoHash, provider)
        const { allFileSet: _omit, readmeExcerpt: _omit2, ...staticData } = info
        return sendJson<ApiResponseMap['/api/atlas']>(res, 200, {
          staticInfo: staticData,
          atlas: cached,
          cached: Boolean(cached),
        })
      }

      if (req.method === 'POST' && url.pathname === '/api/atlas') {
        const repoRoot = rootDir
        const body = await readBody(req)
        const provider = String(body.provider || defaultModel)
        const force = Boolean(body.force)
        const info = scanRepoStatic(repoRoot)
        const { allFileSet: _omit, readmeExcerpt: _omit2, ...staticData } = info

        if (!force) {
          const cached = readAtlasCache(info.repoHash, provider)
          if (cached) {
            return sendJson<ApiResponseMap['/api/atlas']>(res, 200, { staticInfo: staticData, atlas: cached, cached: true })
          }
        }

        console.log(`[code-lens] Generating Repo Atlas via Ollama (${provider})...`)
        const atlas = await generateRepoAtlas({ staticInfo: info, model: provider, signal })
        signal.throwIfAborted()
        writeAtlasCache(info.repoHash, provider, atlas)
        appendUsageLog({
          ts: atlas.generatedAt,
          repo: path.basename(repoRoot),
          path: '(全局架构导览)',
          provider,
          elapsedMs: atlas.elapsedMs,
          usage: atlas.usage,
          prompt: atlas.prompt,
        })
        return sendJson<ApiResponseMap['/api/atlas']>(res, 200, { staticInfo: staticData, atlas, cached: false })
      }

      if (req.method === 'GET' && url.pathname === '/api/prompts') {
        const current = readPromptConfig()
        return sendJson<ApiResponseMap['/api/prompts']>(res, 200, {
          current,
          defaults: DEFAULT_PROMPTS,
          presets: PROMPT_PRESETS,
          isCustom: isCustomPromptConfig(current),
        })
      }

      if (req.method === 'PUT' && url.pathname === '/api/prompts') {
        const body = await readBody(req)
        const current = writePromptConfig(body)
        return sendJson<ApiResponseMap['/api/prompts']>(res, 200, {
          current,
          defaults: DEFAULT_PROMPTS,
          presets: PROMPT_PRESETS,
          isCustom: isCustomPromptConfig(current),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/tree') {
        const provider = url.searchParams.get('provider') || defaultModel
        const cacheProvider = provider + getAnalysisPromptTag(readPromptConfig())
        return sendJson<ApiResponseMap['/api/tree']>(res, 200, {
          tree: scanTree(rootDir),
          cachedPaths: listCachedPaths(rootDir, cacheProvider),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/resolve-import') {
        const from = url.searchParams.get('from') || ''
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
        return sendJson<ApiResponseMap['/api/usage']>(res, 200, await readUsageSummary())
      }

      if (req.method === 'GET' && url.pathname === '/api/file') {
        const repoRoot = rootDir
        const relPath = url.searchParams.get('path') || ''
        const provider = url.searchParams.get('provider') || defaultModel
        const content = readAnalysisSource(repoRoot, relPath)
        await warmAstForPath(relPath)
        const astInfo = analyzeSourceAstSync(content, relPath)
        const fileHash = hashContent(content)
        const cacheProvider = provider + getAnalysisPromptTag(readPromptConfig())
        const cached = readAlignedCache(fileHash, cacheProvider, content, relPath, repoRoot)
        if (cached) recordCachedPath(repoRoot, relPath, cacheProvider, fileHash)
        const isMd = /\.(md|mdx|markdown)$/i.test(relPath)
        const skeleton = !cached && !isMd ? buildFileSkeleton(content, relPath) : undefined
        return sendJson<ApiResponseMap['/api/file']>(res, 200, {
          path: relPath,
          content,
          totalLines: content.split('\n').length,
          hash: fileHash,
          cached: Boolean(cached),
          annotation: cached,
          skeleton,
          foldRanges: astInfo.foldRanges,
          outline: astInfo.outline,
        })
      }

      if (req.method === 'POST' && (url.pathname === '/api/analyze' || url.pathname === '/api/analyze-stream')) {
        const repoRoot = rootDir
        const body = await readBody(req)
        const analysis = await prepareFileAnalysis({ rootDir: repoRoot, defaultModel, body, signal })
        if (url.pathname === '/api/analyze') {
          return sendJson<ApiResponseMap['/api/analyze']>(res, 200, await analysis.run())
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })
        const sendEvent = (payload: AnalyzeStreamEvent) => {
          if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
        }
        try {
          const result = await analysis.run(sendEvent)
          sendEvent({ type: 'done', ...result })
        } catch (err) {
          if (!signal.aborted && err?.name !== 'AbortError') {
            sendEvent({ type: 'error', error: err instanceof Error ? err.message : String(err) })
          }
        } finally {
          if (!res.writableEnded && !res.destroyed) res.end()
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/ask') {
        const repoRoot = rootDir
        const body = await readBody(req)
        const relPath = String(body.path || '')
        const question = String(body.question || '').trim()
        const provider = String(body.provider || defaultModel)
        const startLine = Math.max(1, Number(body.startLine) || 1)
        const endLine = Math.max(startLine, Number(body.endLine) || startLine)
        if (!question) return sendJson<ApiError>(res, 400, { error: '请输入追问内容' })

        const fullPath = resolveSafePath(repoRoot, relPath)
        if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return sendJson<ApiError>(res, 404, { error: 'File not found' })
        }
        const allLines = fs.readFileSync(fullPath, 'utf-8').split('\n')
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
          path: `${relPath} (追问 L${startLine}-L${clampedEnd})`,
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

      if (req.method === 'GET') {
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
      res.off('close', onDisconnect)
      req.off('aborted', onDisconnect)
    }
  }
}
