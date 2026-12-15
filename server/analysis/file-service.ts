import fs from 'node:fs'
import path from 'node:path'
import type { AnalysisEvent, AnalysisMode, FileAnnotation, AnalyzeFileResponse, TreeNode } from '../../shared/api.js'
import { dependencyPaths } from '../code/references/dependencies.js'
import { warmAstForPath } from '../code/ast.js'
import { analyzeFileWithOllama, readerAnnotation } from './file-pipeline.js'
import { isAnnotationAlignedToAtoms } from '../code/chunker.js'
import { appendUsageLog, hashContent, indexedPaths, readCache, recordCachedPath, writeCache, type FileCacheKey, type FileCheckpoint } from '../storage/cache.js'
import { getAnalysisPromptTag, readPromptConfig } from './prompts.js'
import { resolveImportTarget, resolveSafePath } from '../code/tree.js'
import { MAX_SOURCE_BYTES } from '../code/repo-index.js'

export class FileAnalysisError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message) }
}

export type FileAnalysisResult = AnalyzeFileResponse
interface PreparedFileAnalysis {
  run(onProgress?: (event: AnalysisEvent) => void): Promise<FileAnalysisResult>
}

// Read once per request. Capture rootDir and source before any async work so a
// repository switch cannot redirect a running analysis or its checkpoints.
export function readAnalysisSource(rootDir: string, relPath: string): string {
  const fullPath = resolveSafePath(rootDir, relPath)
  const stat = fullPath && fs.statSync(fullPath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    throw new FileAnalysisError(404, 'File not found')
  }
  if (stat.size > MAX_SOURCE_BYTES) {
    throw new FileAnalysisError(413, 'File too large (>512KB) for interactive reader')
  }
  return fs.readFileSync(fullPath, 'utf-8')
}

function cacheVariant(provider: string, prompts = readPromptConfig()) {
  return provider + getAnalysisPromptTag(prompts)
}

function sourceHashes(rootDir: string) {
  const hashes = new Map<string, string | null>()
  return (relPath: string) => {
    if (!hashes.has(relPath)) {
      try {
        hashes.set(relPath, hashContent(readAnalysisSource(rootDir, relPath)))
      } catch {
        hashes.set(relPath, null)
      }
    }
    return hashes.get(relPath)
  }
}

function validCheckpoint(key: FileCacheKey, provider: string, hashFor: ReturnType<typeof sourceHashes>,
  resolve = dependencyPaths(key.rootDir)) {
  const cached = readCache(key)
  if (!cached || cached.provider !== provider || ![2, 3].includes(cached.analysisVersion)) return null
  if (!Number.isInteger(cached.totalCount) || cached.totalCount < 0) return null
  if (!Array.isArray(cached.segments) || !cached.segments.length ||
    cached.segments.some((segment, i, all) => !Number.isInteger(segment?.startLine) || !Number.isInteger(segment.endLine) ||
      segment.startLine < 1 || segment.endLine < segment.startLine || (i > 0 && all[i - 1].endLine + 1 !== segment.startLine))) return null
  const { unresolvedImports = [], dependencyFiles = [] } = cached
  if (!Array.isArray(unresolvedImports) || !Array.isArray(dependencyFiles)) return null
  const resolutions = cached.dependencyResolutions
  if (resolutions === undefined && dependencyFiles.length) return null
  if (resolutions !== undefined) {
    if (!Array.isArray(resolutions)) return null
    try {
      if (resolutions.some(item => typeof item?.from !== 'string' || typeof item.spec !== 'string' ||
        resolve(item.from, item.spec) !== item.target)) return null
    } catch { return null }
  }
  // An optional import can stay missing across checkpoints. When its source
  // becomes available, the old context is no longer current.
  const tracked = new Set(resolutions?.filter(r => r.from === key.relPath).map(r => r.spec))
  if (unresolvedImports.some(spec => typeof spec !== 'string' ||
    (!tracked.has(spec) && resolveImportTarget(key.rootDir, key.relPath, spec)))) return null
  if (dependencyFiles.some(dep => typeof dep?.path !== 'string' || typeof dep.hash !== 'string' ||
    hashFor(dep.path) !== dep.hash)) return null
  return cached
}

// Only check visible, indexed files. Shared dependencies are read once per
// listing. Full syntax alignment remains lazy until a file is opened.
export function listCachedPaths(rootDir: string, provider: string, tree: TreeNode[]) {
  const variant = cacheVariant(provider)
  const candidates = indexedPaths(rootDir, variant)
  const paths: string[] = []
  const hashFor = sourceHashes(rootDir)
  const resolve = dependencyPaths(rootDir)
  function visit(nodes: TreeNode[]) {
    for (const node of nodes) {
      if (!candidates.size) return
      if (node.type === 'dir') {
        visit(node.children || [])
        continue
      }
      const relPath = node.path
      if (!candidates.delete(relPath)) continue
      const fileHash = hashFor(relPath)
      if (fileHash && validCheckpoint({ rootDir, relPath, variant, fileHash }, provider, hashFor, resolve)) paths.push(relPath)
    }
  }
  visit(tree)
  return paths
}

function readAlignedCache(key: FileCacheKey, provider: string, content: string) {
  const cached = validCheckpoint(key, provider, sourceHashes(key.rootDir))
  if (!cached || !isAnnotationAlignedToAtoms(cached.segments, content.split('\n'), key.relPath, cached.totalCount)) return null
  return cached
}

export function readFileCheckpoint(rootDir: string, relPath: string, provider: string, content: string) {
  const fileHash = hashContent(content)
  const key = { rootDir, relPath, fileHash, variant: cacheVariant(provider) }
  const cached = readAlignedCache(key, provider, content)
  if (cached) recordCachedPath(key)
  return cached ? readerAnnotation(cached) : null
}

function cacheSatisfies(annotation: FileAnnotation | null, mode: AnalysisMode, targetStartLine?: number) {
  if (!annotation) return false
  if (mode === 'overview') return Boolean(annotation.summary)
  if (mode === 'section') return annotation.segments.some((segment) => segment.startLine === targetStartLine && !segment.pending)
  return annotation.segments.every((segment) => !segment.pending) &&
    Boolean(annotation.summary) && annotation.overviewKind !== 'quick'
}

function checkpointWriter(key: FileCacheKey, provider: string) {
  const { rootDir, relPath } = key
  let recordedInput = 0
  let recordedCached = 0
  let recordedOutput = 0
  return (annotation: FileCheckpoint) => {
    writeCache(key, annotation)
    const usage = annotation.usage
    if (usage && usage.total > recordedInput + recordedOutput) {
      const input = usage.input - recordedInput
      const output = usage.output - recordedOutput
      appendUsageLog({ ts: annotation.analyzedAt, repo: path.basename(rootDir), path: relPath,
        provider, usage: { input, output, cachedInput: usage.cachedInput - recordedCached,
          total: input + output, estimated: usage.estimated }, prompt: annotation.prompt })
      recordedInput = usage.input
      recordedCached = usage.cachedInput
      recordedOutput = usage.output
    }
  }
}

// Validate requests before sending SSE headers.
export async function prepareFileAnalysis({ rootDir, defaultModel, body, signal }: {
  rootDir: string; defaultModel: string; body: unknown; signal?: AbortSignal
}): Promise<PreparedFileAnalysis> {
  signal?.throwIfAborted()
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new FileAnalysisError(400, '无效的分析请求')
  }
  const input = body as Record<string, unknown>
  const relPath = String(input.path || '')
  const provider = String(input.provider || defaultModel)
  const force = Boolean(input.force)
  const mode = input.mode || 'overview'
  const targetStartLine = Number(input.targetStartLine)
  if ((mode !== 'overview' && mode !== 'section' && mode !== 'full') ||
    (mode === 'section' && (!Number.isInteger(targetStartLine) || targetStartLine < 1))) {
    throw new FileAnalysisError(400, '无效的阅读模式或章节位置')
  }
  const content = readAnalysisSource(rootDir, relPath)
  await warmAstForPath(relPath)
  signal?.throwIfAborted()
  const prompts = readPromptConfig()
  const key = { rootDir, relPath, fileHash: hashContent(content), variant: cacheVariant(provider, prompts) }
  const loadCheckpoint = () => readAlignedCache(key, provider, content)

  return {
    async run(onProgress) {
      signal?.throwIfAborted()
      const seed = force ? null : loadCheckpoint()
      if (seed && cacheSatisfies(seed, mode, targetStartLine)) {
        return { cached: true, annotation: readerAnnotation(seed) }
      }
      const annotation = await analyzeFileWithOllama({
        rootDir, relPath, content, model: provider, prompts, mode, targetStartLine, force,
        signal, onProgress, loadCheckpoint,
        onCheckpoint: checkpointWriter(key, provider),
      })
      signal?.throwIfAborted()
      return { cached: false, annotation: readerAnnotation(annotation) }
    },
  }
}
