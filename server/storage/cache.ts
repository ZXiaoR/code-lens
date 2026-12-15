import type { FileAnnotation, UsageEntry, UsageResponse } from '../../shared/api.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const CACHE_DIR = path.join(os.homedir(), '.code-lens-cache')
const INDEX_PATH = path.join(CACHE_DIR, '_index.json')
const USAGE_LOG_PATH = path.join(CACHE_DIR, '_usage.jsonl')
const REPOS_PATH = path.join(CACHE_DIR, '_repos.json')

function digest(content: string) {
  return crypto.createHash('sha256').update(content).digest('hex')
}

export function hashContent(content: string) {
  return digest(content).slice(0, 16)
}

export interface FileCacheKey {
  rootDir: string
  relPath: string
  fileHash: string
  variant: string
}

function cachePath({ rootDir, relPath, fileHash, variant }: FileCacheKey) {
  const id = digest(JSON.stringify([relPath, fileHash, variant]))
  return path.join(CACHE_DIR, `_file-${digest(rootDir)}-${id}.json`)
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

export function readCache(key: FileCacheKey): FileCheckpoint | null {
  const files = [cachePath(key), ...legacyNames(key.fileHash, key.variant).map(name => path.join(CACHE_DIR, name))]
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (data?.sourceRoot === key.rootDir && data.sourcePath === key.relPath) return data
    } catch { /* Unreadable checkpoints are cache misses. */ }
  }
  return null
}

export function writeCache(key: FileCacheKey, data: FileCheckpoint) {
  writeJson(cachePath(key), { ...data, sourceRoot: key.rootDir, sourcePath: key.relPath })
  recordCachedPath(key)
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

/** Remove only results attributable to this repository, across providers and prompt versions. */
export function clearProjectCache(rootDir: string, getRepoHash: () => string): number {
  if (!fs.existsSync(CACHE_DIR)) return 0
  if (!fs.lstatSync(CACHE_DIR).isDirectory()) throw new Error('缓存目录异常，未清理')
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
  const filePrefix = `_file-${digest(rootDir)}-`
  for (const entry of fs.readdirSync(CACHE_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (entry.name.startsWith(filePrefix) && /^[a-f0-9]{64}\.json$/.test(entry.name.slice(filePrefix.length))) {
      fs.unlinkSync(path.join(CACHE_DIR, entry.name))
      removed++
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

export function appendUsageLog(entry) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.appendFileSync(USAGE_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf-8')
}

export async function readUsageSummary({ limit = 200, now = new Date() } = {}): Promise<UsageResponse> {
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
  return summary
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
