import fs from 'node:fs'
import path from 'node:path'
import type { AnalysisEvent, AnalysisMode, FileAnnotation, AnalyzeFileResponse } from '../../shared/api.js'
import { warmAstForPath } from '../code/ast.js'
import { analyzeFileWithOllama } from './file-pipeline.js'
import { isAnnotationAlignedToAtoms } from '../code/chunker.js'
import { appendUsageLog, hashContent, readCache, writeCache } from '../storage/cache.js'
import { getAnalysisPromptTag, readPromptConfig } from './prompts.js'
import { resolveImportTarget, resolveSafePath } from '../code/tree.js'

export const MAX_READABLE_FILE_BYTES = 512 * 1024

export class FileAnalysisError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message) }
}

export type FileAnalysisResult = AnalyzeFileResponse
export interface PreparedFileAnalysis {
  run(onProgress?: (event: AnalysisEvent) => void): Promise<FileAnalysisResult>
}

// Read once per request. Capture rootDir and source before any async work so a
// repository switch cannot redirect a running analysis or its checkpoints.
export function readAnalysisSource(rootDir: string, relPath: string): string {
  const fullPath = resolveSafePath(rootDir, relPath)
  if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new FileAnalysisError(404, 'File not found')
  }
  if (fs.statSync(fullPath).size > MAX_READABLE_FILE_BYTES) {
    throw new FileAnalysisError(413, 'File too large (>512KB) for interactive reader')
  }
  return fs.readFileSync(fullPath, 'utf-8')
}

export function readAlignedCache(fileHash: string, cacheProvider: string, content: string, relPath: string, rootDir: string): FileAnnotation | null {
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

function cacheSatisfies(annotation: FileAnnotation | null, mode: AnalysisMode, targetStartLine?: number) {
  if (!annotation) return false
  if (mode === 'overview') return Boolean(annotation.summary)
  if (mode === 'section') return annotation.segments.some((segment) => segment.startLine === targetStartLine && !segment.pending)
  return annotation.segments.every((segment) => !segment.pending) &&
    Boolean(annotation.summary) && annotation.overviewKind !== 'quick'
}

function checkpointWriter(fileHash: string, cacheProvider: string, repoRoot: string, relPath: string, provider: string) {
  let recordedInput = 0
  let recordedCached = 0
  let recordedOutput = 0
  return (annotation: FileAnnotation) => {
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

// Preparation is shared and completes before either transport starts its
// response. Validation errors therefore retain the same status and JSON body.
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
  const fileHash = hashContent(content)
  const prompts = readPromptConfig()
  const cacheProvider = provider + getAnalysisPromptTag(prompts)
  const loadCheckpoint = () => readAlignedCache(fileHash, cacheProvider, content, relPath, rootDir)
  const seed = loadCheckpoint()

  return {
    async run(onProgress) {
      signal?.throwIfAborted()
      if (!force && seed && cacheSatisfies(seed, mode, targetStartLine)) {
        return { cached: true, annotation: seed }
      }
      const annotation = await analyzeFileWithOllama({
        rootDir, relPath, content, model: provider, prompts, mode, targetStartLine, force,
        seed, signal, onProgress, loadCheckpoint,
        onCheckpoint: checkpointWriter(fileHash, cacheProvider, rootDir, relPath, provider),
      })
      signal?.throwIfAborted()
      return { cached: false, annotation }
    },
  }
}
