import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { analyzeSourceAstSync, warmAstForPath } from './ast.mjs'
import { buildFileSkeleton } from './chunker.mjs'
import {
  generateRepoAtlas,
  readAtlasCache,
  scanRepoStatic,
  writeAtlasCache,
} from './atlas.mjs'
import {
  appendUsageLog,
  hashContent,
  listCachedPaths,
  readCache,
  readRecentRepos,
  readUsageSummary,
  recordCachedPath,
  recordRecentRepo,
  writeCache,
} from './cache.mjs'
import {
  DEFAULT_PROMPTS,
  PROMPT_PRESETS,
  getAnalysisPromptTag,
  isCustomPromptConfig,
  readPromptConfig,
  writePromptConfig,
} from './prompts.mjs'
import {
  analyzeFileWithOllama,
  askAboutBlockWithOllama,
  inspectOllamaStatus,
  isAnnotationAlignedToAtoms,
} from './providers.mjs'
import {
  resolveImportTarget,
  resolveSafePath,
  resolveSymbolTarget,
  scanTree,
} from './tree.mjs'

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
const MAX_READABLE_FILE_BYTES = 512 * 1024

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

function readBody(req) {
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

function readAlignedCache(fileHash, cacheProvider, content, relPath, rootDir) {
  const cached = readCache(fileHash, cacheProvider)
  if (!cached || !Array.isArray(cached.segments)) return null
  if (![2, 3].includes(cached.analysisVersion)) return null
  if (cached.sourceRoot && (cached.sourceRoot !== rootDir || cached.sourcePath !== relPath)) return null
  // Reuse partial work while an import remains missing; invalidate when its
  // source becomes available, so a missing optional module never loses progress.
  if (cached.unresolvedImports?.some((spec) => resolveImportTarget(rootDir, relPath, spec))) return null
  for (const dep of cached.dependencyFiles || []) {
    try {
      const full = resolveSafePath(rootDir, dep.path)
      if (!full || hashContent(fs.readFileSync(full, 'utf8')) !== dep.hash) return null
    } catch { return null }
  }
  if (!isAnnotationAlignedToAtoms(cached.segments, content.split('\n'), relPath)) {
    return null
  }
  return cached
}

function cacheSatisfies(annotation, mode, targetStartLine) {
  if (!annotation) return false
  if (mode === 'overview') return Boolean(annotation.summary)
  if (mode === 'section') return annotation.segments.some((segment) => segment.startLine === targetStartLine && !segment.pending)
  return annotation.segments.every((segment) => !segment.pending) &&
    Boolean(annotation.summary) && annotation.overviewKind !== 'quick'
}

function checkpointWriter(fileHash, cacheProvider, repoRoot, relPath, provider) {
  let recordedInput = 0
  let recordedCached = 0
  let recordedOutput = 0
  return (annotation) => {
    writeCache(fileHash, cacheProvider, annotation, { rootDir: repoRoot, relPath })
    const usage = annotation.usage
    if (usage && usage.total > recordedInput + recordedOutput) {
      const input = usage.input - recordedInput
      const output = usage.output - recordedOutput
      appendUsageLog({ ts: annotation.analyzedAt, repo: path.basename(repoRoot), path: relPath,
        provider, usage: { input, output, cachedInput: usage.cachedInput - recordedCached,
          total: input + output, estimated: usage.estimated }, prompt: annotation.prompt })
      recordedInput = usage.input
      recordedCached = usage.cachedInput
      recordedOutput = usage.output
    }
  }
}

export function createRequestHandler({ initialRootDir, defaultModel, webDistDir }) {
  let rootDir = initialRootDir
  recordRecentRepo(rootDir)
  const inflight = new Map()

  return async function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')

    try {
      if (req.method === 'GET' && url.pathname === '/api/meta') {
        const ollama = await inspectOllamaStatus(defaultModel)
        return sendJson(res, 200, {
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
        let subdirs = []
        try {
          subdirs = fs
            .readdirSync(targetDir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
            .map((e) => ({ name: e.name, path: path.join(targetDir, e.name) }))
            .sort((a, b) => a.name.localeCompare(b.name))
        } catch {}
        return sendJson(res, 200, {
          currentDir: targetDir,
          parentDir: parentDir !== targetDir ? parentDir : null,
          subdirs,
        })
      }

      if (req.method === 'POST' && url.pathname === '/api/switch-repo') {
        const body = await readBody(req)
        const rawPath = expandHome(body.path || '')
        if (!rawPath) return sendJson(res, 400, { error: '请输入目标项目目录路径' })
        const nextRoot = path.resolve(rawPath)
        if (!fs.existsSync(nextRoot) || !fs.statSync(nextRoot).isDirectory()) {
          return sendJson(res, 404, { error: `目录不存在: ${nextRoot}` })
        }
        rootDir = nextRoot
        recordRecentRepo(rootDir)
        console.log(`[code-lens] Switched active repo to ${rootDir}`)
        return sendJson(res, 200, {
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
        return sendJson(res, 200, {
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
            return sendJson(res, 200, { staticInfo: staticData, atlas: cached, cached: true })
          }
        }

        console.log(`[code-lens] Generating Repo Atlas via Ollama (${provider})...`)
        const atlas = await generateRepoAtlas({ staticInfo: info, model: provider })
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
        return sendJson(res, 200, { staticInfo: staticData, atlas, cached: false })
      }

      if (req.method === 'GET' && url.pathname === '/api/prompts') {
        const current = readPromptConfig()
        return sendJson(res, 200, {
          current,
          defaults: DEFAULT_PROMPTS,
          presets: PROMPT_PRESETS,
          isCustom: isCustomPromptConfig(current),
        })
      }

      if (req.method === 'PUT' && url.pathname === '/api/prompts') {
        const body = await readBody(req)
        const current = writePromptConfig(body)
        return sendJson(res, 200, {
          current,
          defaults: DEFAULT_PROMPTS,
          presets: PROMPT_PRESETS,
          isCustom: isCustomPromptConfig(current),
        })
      }

      if (req.method === 'GET' && url.pathname === '/api/tree') {
        const provider = url.searchParams.get('provider') || defaultModel
        const cacheProvider = provider + getAnalysisPromptTag(readPromptConfig())
        return sendJson(res, 200, {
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
          if (!resolved) return sendJson(res, 404, { error: 'Target file not found' })
          return sendJson(res, 200, resolved)
        }
        const resolved = resolveImportTarget(rootDir, from, spec)
        if (!resolved) return sendJson(res, 404, { error: 'Target file not found' })
        return sendJson(res, 200, { path: resolved })
      }

      if (req.method === 'GET' && url.pathname === '/api/usage') {
        return sendJson(res, 200, await readUsageSummary())
      }

      if (req.method === 'GET' && url.pathname === '/api/file') {
        const relPath = url.searchParams.get('path') || ''
        const provider = url.searchParams.get('provider') || defaultModel
        const fullPath = resolveSafePath(rootDir, relPath)
        if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return sendJson(res, 404, { error: 'File not found' })
        }
        if (fs.statSync(fullPath).size > MAX_READABLE_FILE_BYTES) {
          return sendJson(res, 413, { error: 'File too large (>512KB) for interactive reader' })
        }
        const content = fs.readFileSync(fullPath, 'utf-8')
        await warmAstForPath(relPath)
        const astInfo = analyzeSourceAstSync(content, relPath)
        const fileHash = hashContent(content)
        const cacheProvider = provider + getAnalysisPromptTag(readPromptConfig())
        const cached = readAlignedCache(fileHash, cacheProvider, content, relPath, rootDir)
        if (cached) recordCachedPath(rootDir, relPath, cacheProvider, fileHash)
        const isMd = /\.(md|mdx|markdown)$/i.test(relPath)
        const skeleton = !cached && !isMd ? buildFileSkeleton(content, relPath) : undefined
        return sendJson(res, 200, {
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

      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        const repoRoot = rootDir
        const body = await readBody(req)
        const relPath = String(body.path || '')
        const provider = String(body.provider || defaultModel)
        const force = Boolean(body.force)
        const mode = body.mode || 'overview'
        const targetStartLine = Number(body.targetStartLine)
        if (!['overview', 'section', 'full'].includes(mode) ||
          (mode === 'section' && (!Number.isInteger(targetStartLine) || targetStartLine < 1))) {
          return sendJson(res, 400, { error: '无效的阅读模式或章节位置' })
        }
        const fullPath = resolveSafePath(repoRoot, relPath)
        if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return sendJson(res, 404, { error: 'File not found' })
        }
        if (fs.statSync(fullPath).size > MAX_READABLE_FILE_BYTES) {
          return sendJson(res, 413, { error: 'File too large (>512KB) for interactive reader' })
        }
        const content = fs.readFileSync(fullPath, 'utf-8')
        await warmAstForPath(relPath)
        const fileHash = hashContent(content)
        const promptCfg = readPromptConfig()
        const cacheProvider = provider + getAnalysisPromptTag(promptCfg)

        const seed = readAlignedCache(fileHash, cacheProvider, content, relPath, repoRoot)
        if (!force && cacheSatisfies(seed, mode, targetStartLine)) {
          return sendJson(res, 200, { cached: true, annotation: seed })
        }
        const persist = checkpointWriter(fileHash, cacheProvider, repoRoot, relPath, provider)

        const key = `${repoRoot}:${relPath}:${fileHash}:${cacheProvider}:${mode}:${targetStartLine}:${force}`
        let promise = inflight.get(key)
        if (!promise) {
          console.log(`[code-lens] Analyzing ${relPath} via Ollama (${provider})...`)
          promise = analyzeFileWithOllama({ rootDir: repoRoot, relPath, content, model: provider, prompts: promptCfg,
            mode, targetStartLine, force, seed, onCheckpoint: persist,
            loadCheckpoint: () => readAlignedCache(fileHash, cacheProvider, content, relPath, repoRoot),
          })
            .finally(() => inflight.delete(key))
          inflight.set(key, promise)
        }

        const annotation = await promise
        return sendJson(res, 200, { cached: false, annotation })
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze-stream') {
        const repoRoot = rootDir
        const body = await readBody(req)
        const relPath = String(body.path || '')
        const provider = String(body.provider || defaultModel)
        const force = Boolean(body.force)
        const mode = body.mode || 'overview'
        const targetStartLine = Number(body.targetStartLine)
        if (!['overview', 'section', 'full'].includes(mode) ||
          (mode === 'section' && (!Number.isInteger(targetStartLine) || targetStartLine < 1))) {
          return sendJson(res, 400, { error: '无效的阅读模式或章节位置' })
        }
        const fullPath = resolveSafePath(repoRoot, relPath)
        if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return sendJson(res, 404, { error: 'File not found' })
        }
        if (fs.statSync(fullPath).size > MAX_READABLE_FILE_BYTES) {
          return sendJson(res, 413, { error: 'File too large (>512KB) for interactive reader' })
        }
        const content = fs.readFileSync(fullPath, 'utf-8')
        await warmAstForPath(relPath)
        const fileHash = hashContent(content)

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })

        const sendEvent = (payload) => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`)
          }
        }

        const promptCfg = readPromptConfig()
        const cacheProvider = provider + getAnalysisPromptTag(promptCfg)

        const seed = readAlignedCache(fileHash, cacheProvider, content, relPath, repoRoot)
        if (!force && cacheSatisfies(seed, mode, targetStartLine)) {
          sendEvent({ type: 'done', cached: true, annotation: seed })
          return res.end()
        }
        const persist = checkpointWriter(fileHash, cacheProvider, repoRoot, relPath, provider)

        const ac = new AbortController()
        const onDisconnect = () => {
          if (!res.writableEnded) ac.abort()
        }
        res.on('close', onDisconnect)
        if (res.destroyed) ac.abort()

        console.log(`[code-lens] Streaming analysis for ${relPath} via Ollama (${provider})...`)
        try {
          const result = await analyzeFileWithOllama({
            rootDir: repoRoot,
            relPath,
            content,
            model: provider,
            prompts: promptCfg,
            mode, targetStartLine, force, seed,
            loadCheckpoint: () => readAlignedCache(fileHash, cacheProvider, content, relPath, repoRoot),
            onCheckpoint: persist,
            signal: ac.signal,
            onProgress: (evt) => sendEvent(evt),
          })
          ac.signal.throwIfAborted()
          sendEvent({ type: 'done', cached: false, annotation: result })
        } catch (err) {
          if (err?.name !== 'AbortError') {
            sendEvent({
              type: 'error',
              error: err instanceof Error ? err.message : String(err),
            })
          }
        } finally {
          res.off('close', onDisconnect)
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
        if (!question) return sendJson(res, 400, { error: '请输入追问内容' })

        const fullPath = resolveSafePath(repoRoot, relPath)
        if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return sendJson(res, 404, { error: 'File not found' })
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

        return sendJson(res, 200, {
          answer: result.answer,
          elapsedMs: result.elapsedMs,
          usage: result.usage,
        })
      }

      if (req.method === 'GET') {
        return serveStatic(res, webDistDir, url.pathname)
      }

      sendJson(res, 404, { error: 'Not found' })
    } catch (err) {
      console.error('[code-lens] Error:', err)
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || String(err) })
      }
    }
  }
}
