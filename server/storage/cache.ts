import type { BatchDelta, FileAnnotation, UsageEntry, UsageResponse } from '../../shared/api.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'

export const CACHE_DIR = path.join(os.homedir(), '.code-lens-cache')
const INDEX_PATH = path.join(CACHE_DIR, '_index.json')
const USAGE_LOG_PATH = path.join(CACHE_DIR, '_usage.jsonl')
const REPOS_PATH = path.join(CACHE_DIR, '_repos.json')

function digest(content: string) {
  return crypto.createHash('sha256').update(content).digest('hex')
}

export function hashContent(content: string) {
  return digest(content).slice(0, 16)
}

export function repositoryKey(rootDir: string) {
  return digest(rootDir)
}

export interface FileCacheKey {
  rootDir: string
  relPath: string
  fileHash: string
  variant: string
}

function cachePath({ rootDir, relPath, fileHash, variant }: FileCacheKey) {
  const id = digest(JSON.stringify([relPath, fileHash, variant]))
  return path.join(CACHE_DIR, `_file-${repositoryKey(rootDir)}-${id}.json`)
}

// Older names were shared by every path with the same content. Only use them
// when the saved annotation confirms its origin.
function legacyNames(hash: string, variant: string) {
  const safe = variant.replace(/[^a-zA-Z0-9._-]/g, '_')
  const names = [`${hash}-${safe}.json`]
  if (safe !== variant && !/[\/\\]/.test(variant)) names.push(`${hash}-${variant}.json`)
  return names
}

type CacheIndex = Record<string, Record<string, string>>

function readIndex(): CacheIndex {
  try {
    const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'))
    return index && typeof index === 'object' && !Array.isArray(index) ? index : {}
  } catch {
    return {}
  }
}

function writeJson(target: string, data: unknown) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const temporary = `${target}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(temporary, target)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

export interface DependencyResolution { from: string; spec: string; target: string | null }
export interface DependencyFile { path: string; hash: string }

export interface FileCheckpoint extends FileAnnotation {
  dependencyFiles: DependencyFile[]
  dependencyResolutions?: DependencyResolution[]
  unresolvedImports: string[]
  analysisVersion: number
  sourceRoot?: string
  sourcePath: string
  analyzedAt: string
  prompt: string
}

export interface CheckpointDelta extends BatchDelta {
  analyzedAt: string
}

// Only a complete line acknowledges a batch. A torn final append leaves the
// previous batches usable. A replacement snapshot always has a new generation.
function replayProgress(file: string, generation: string, base: FileCheckpoint) {
  if (!fs.existsSync(file)) return
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  lines.pop()
  for (const line of lines) {
    let row
    try { row = JSON.parse(line) } catch { break }
    if (row?.generation !== generation) continue
    const { changes, completedCount, usage, elapsedMs, analyzedAt } = row
    if (row.complete !== false || !Array.isArray(changes) || !changes.length ||
      completedCount !== base.completedCount + changes.length || completedCount > base.totalCount ||
      !Number.isFinite(elapsedMs) || typeof analyzedAt !== 'string' ||
      ![usage?.input, usage?.output, usage?.cachedInput, usage?.total].every(Number.isFinite) ||
      usage.total !== usage.input + usage.output || typeof usage.estimated !== 'boolean') break
    const seen = new Set<number>()
    const valid = changes.every(change => {
      const index = change?.index
      const segment = change?.segment
      if (!Number.isInteger(index) || seen.has(index)) return false
      seen.add(index)
      const prev = base.segments[index]
      return prev?.pending && segment && !segment.pending && segment.startLine === prev.startLine &&
        segment.endLine === prev.endLine && typeof segment.title === 'string' && typeof segment.note === 'string' &&
        Array.isArray(segment.keyLines) && segment.keyLines.every(k => k && typeof k.note === 'string' &&
          Number.isInteger(k.startLine) && Number.isInteger(k.endLine) && k.startLine >= segment.startLine &&
          k.endLine <= segment.endLine && k.startLine <= k.endLine) &&
        Array.isArray(segment.pitfalls) && segment.pitfalls.every(p => typeof p === 'string')
    })
    if (!valid) break
    for (const { index, segment } of changes) base.segments[index] = segment
    Object.assign(base, { usage, elapsedMs, analyzedAt, completedCount, complete: false })
  }
}

export function readCache(key: FileCacheKey): FileCheckpoint | null {
  const files = [cachePath(key), ...legacyNames(key.fileHash, key.variant).map(name => path.join(CACHE_DIR, name))]
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (data?.sourceRoot !== key.rootDir || data.sourcePath !== key.relPath) continue
      const { generation, ...checkpoint } = data
      if (typeof generation === 'string' && file === files[0]) replayProgress(file + '.progress', generation, checkpoint)
      return checkpoint
    } catch { /* Unreadable checkpoints are cache misses. */ }
  }
  return null
}

export function writeCache(key: FileCacheKey, data: FileCheckpoint, moreBatches = false) {
  const file = cachePath(key)
  const progress = file + '.progress'
  const generation = moreBatches ? crypto.randomUUID() : undefined
  writeJson(file, { ...data, sourceRoot: key.rootDir, sourcePath: key.relPath, generation })
  if (fs.existsSync(progress)) fs.unlinkSync(progress)
  recordCachedPath(key)
  if (generation) return (delta: CheckpointDelta) => {
    fs.appendFileSync(progress, JSON.stringify({ generation, ...delta }) + '\n', 'utf8')
  }
}

export function recordCachedPath({ rootDir, relPath, variant, fileHash }: FileCacheKey) {
  const index = readIndex()
  const key = JSON.stringify([rootDir, variant])
  const paths = index[key]
  if (paths?.[relPath] === fileHash) return
  index[key] = { ...(paths && typeof paths === 'object' && !Array.isArray(paths) ? paths : {}), [relPath]: fileHash }
  writeJson(INDEX_PATH, index)
}

// The index is a hint only. A previous version of the source may have been
// restored, and other files used to produce the checkpoint may have changed.
export function indexedPaths(rootDir: string, variant: string) {
  const index = readIndex()
  const paths = new Set<string>()
  for (const key of [JSON.stringify([rootDir, variant]), `${rootDir}::${variant}`]) {
    const map = index[key]
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const file of Object.keys(map)) paths.add(file)
    }
  }
  return paths
}

function* usageLogLines() {
  const input = fs.openSync(USAGE_LOG_PATH, 'r')
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024)
    const decoder = new StringDecoder('utf8')
    let rest = ''
    for (;;) {
      const count = fs.readSync(input, buffer)
      if (!count) break
      const lines = (rest + decoder.write(buffer.subarray(0, count))).split('\n')
      rest = lines.pop()!
      for (const line of lines) yield line + '\n'
    }
    rest += decoder.end()
    if (rest) yield rest
  } finally { fs.closeSync(input) }
}

// Remove entire project records, including entries outside the UI's 200-row window.
// Do not yield between reading and replacing the log: the server appends to it
// synchronously, including when a task for a different project finishes.
function clearProjectUsage(rootDir: string) {
  const before = fs.lstatSync(USAGE_LOG_PATH, { throwIfNoEntry: false, bigint: true })
  if (!before) return
  if (!before.isFile()) throw new Error('用量日志路径异常，未清理')
  const key = repositoryKey(rootDir)
  const repo = path.basename(rootDir)
  const temp = USAGE_LOG_PATH + '.' + crypto.randomUUID() + '.tmp'
  const output = fs.openSync(temp, 'wx', 0o600)
  let changed = false
  try {
    try {
      let chunk = ''
      for (const line of usageLogLines()) {
        let entry
        try { entry = JSON.parse(line) } catch { /* Preserve unrecognized lines. */ }
        const matches = entry?.repoKey != null ? entry.repoKey === key : entry?.repo === repo
        if (matches) {
          changed = true
          continue
        }
        chunk += line
        if (chunk.length >= 65536) {
          fs.writeFileSync(output, chunk)
          chunk = ''
        }
      }
      if (chunk) fs.writeFileSync(output, chunk)
    } finally { fs.closeSync(output) }
    if (!changed) return
    const after = fs.lstatSync(USAGE_LOG_PATH, { bigint: true })
    if (before.ino !== after.ino || before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
      throw new Error('用量日志已变化，请重新清理')
    }
    fs.renameSync(temp, USAGE_LOG_PATH)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}

/** Remove only results attributable to this repository, across providers and prompt versions. */
export function clearProjectCache(rootDir: string, getRepoHash: () => string): number {
  if (!fs.existsSync(CACHE_DIR)) return 0
  if (!fs.lstatSync(CACHE_DIR).isDirectory()) throw new Error('缓存目录异常，未清理')
  clearProjectUsage(rootDir)
  const index = readIndex()
  const keys: string[] = []
  const indexed = new Set<string>()
  const shared = new Set<string>()
  for (const [key, paths] of Object.entries(index)) {
    if (key.startsWith('[')) {
      try {
        const scope = JSON.parse(key)
        if (Array.isArray(scope) && scope[0] === rootDir) keys.push(key)
      } catch { /* Preserve unrecognized keys. */ }
      continue
    }
    const separator = key.lastIndexOf('::')
    if (separator < 0 || !paths || typeof paths !== 'object') continue
    const owned = key.slice(0, separator) === rootDir
    if (owned) keys.push(key)
    const variant = key.slice(separator + 2)
    const names = owned ? indexed : shared
    for (const hash of Object.values(paths)) {
      if (typeof hash === 'string' && /^[a-f0-9]{16}$/.test(hash)) {
        for (const name of legacyNames(hash, variant)) names.add(name)
      }
    }
  }

  let removed = 0
  let repoHash: string | undefined
  const filePrefix = `_file-${repositoryKey(rootDir)}-`
  for (const entry of fs.readdirSync(CACHE_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (entry.name.startsWith(filePrefix) && /^[a-f0-9]{64}\.json(?:\.progress)?$/.test(entry.name.slice(filePrefix.length))) {
      fs.unlinkSync(path.join(CACHE_DIR, entry.name))
      if (entry.name.endsWith('.json')) removed++
      continue
    }
    if (!/^(?:_(?:module|reading)-[a-f0-9]{64}|(?:_atlas-[a-f0-9]{14}|[a-f0-9]{16})-.+)\.json$/.test(entry.name)) continue
    const file = path.join(CACHE_DIR, entry.name)
    let owner: unknown
    try {
      owner = JSON.parse(fs.readFileSync(file, 'utf8'))?.sourceRoot
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    // Older guides only have the current snapshot hash. Never guess ownership of other snapshots.
    if (owner) {
      if (owner !== rootDir) continue
    } else if (entry.name.startsWith('_atlas-')) {
      repoHash ??= getRepoHash()
      if (!entry.name.startsWith(`_atlas-${repoHash}-`)) continue
    } else if (!indexed.has(entry.name) || shared.has(entry.name)) continue
    fs.unlinkSync(file)
    removed++
  }
  if (keys.length) {
    for (const key of keys) delete index[key]
    writeJson(INDEX_PATH, index)
  }

  return removed
}

export function appendUsageLog({ rootDir, ...entry }: UsageEntry & { rootDir: string }) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.appendFileSync(USAGE_LOG_PATH, JSON.stringify({ ...entry, repoKey: repositoryKey(rootDir) }) + '\n', 'utf-8')
}

export async function readUsageSummary({ limit = 200, now = new Date(), rootDir }: {
  limit?: number; now?: Date; rootDir?: string
} = {}): Promise<UsageResponse> {
  const summary = { totalTokens: 0, todayTokens: 0, totalCalls: 0, byProvider: Object.create(null), entries: [] as UsageEntry[] }
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const recentLimit = Math.max(0, Math.floor(Number(limit) || 0))
  const input = fs.createReadStream(USAGE_LOG_PATH, { encoding: 'utf-8' })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let entry
      try { entry = JSON.parse(line) } catch { continue }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const rawTokens = Number(entry.usage?.total || 0)
      const tokens = Number.isFinite(rawTokens) ? Math.max(0, rawTokens) : 0
      summary.totalTokens += tokens
      summary.totalCalls++
      const timestamp = new Date(entry.ts).getTime()
      if (timestamp >= today.getTime() && timestamp < tomorrow.getTime()) {
        summary.todayTokens += tokens
      }
      const provider = String(entry.provider || 'unknown')
      summary.byProvider[provider] = (summary.byProvider[provider] || 0) + tokens
      if (recentLimit > 0) {
        summary.entries.push(entry)
        if (summary.entries.length > recentLimit) summary.entries.shift()
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  } finally {
    lines.close()
    input.destroy()
  }
  summary.entries.reverse()
  return rootDir ? { ...summary, currentRepo: { rootDir, key: repositoryKey(rootDir) } } : summary
}

export function readRecentRepos() {
  try {
    if (!fs.existsSync(REPOS_PATH)) return []
    const raw = JSON.parse(fs.readFileSync(REPOS_PATH, 'utf-8'))
    if (!Array.isArray(raw)) return []
    return raw
      .filter((p) => typeof p === 'string' && fs.existsSync(p) && fs.statSync(p).isDirectory())
      .slice(0, 15)
  } catch {
    return []
  }
}

export function recordRecentRepo(dirPath) {
  try {
    const resolved = path.resolve(dirPath)
    const existing = readRecentRepos().filter((p) => p !== resolved)
    const next = [resolved, ...existing].slice(0, 15)
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    fs.writeFileSync(REPOS_PATH, JSON.stringify(next, null, 2), 'utf-8')
    return next
  } catch {
    return [path.resolve(dirPath)]
  }
}
