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

export function hashContent(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
}

function sanitizeProvider(provider) {
  return String(provider || 'default').replace(/[^a-zA-Z0-9._-]/g, '_')
}

function cachePath(fileHash, provider) {
  return path.join(CACHE_DIR, `${fileHash}-${sanitizeProvider(provider)}.json`)
}

function legacyCachePath(fileHash, provider) {
  if (String(provider).includes('/') || String(provider).includes('\\')) return null
  return path.join(CACHE_DIR, `${fileHash}-${provider}.json`)
}

function readIndex() {
  try {
    if (!fs.existsSync(INDEX_PATH)) return {}
    return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf-8')) || {}
  } catch {
    return {}
  }
}

function writeIndex(idx) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.writeFileSync(INDEX_PATH, JSON.stringify(idx, null, 2), 'utf-8')
}

export function readCache(fileHash: string, provider: string): FileAnnotation | null {
  try {
    const primary = cachePath(fileHash, provider)
    if (fs.existsSync(primary)) {
      return JSON.parse(fs.readFileSync(primary, 'utf-8'))
    }
    const legacy = legacyCachePath(fileHash, provider)
    if (legacy && legacy !== primary && fs.existsSync(legacy)) {
      return JSON.parse(fs.readFileSync(legacy, 'utf-8'))
    }
    return null
  } catch {
    return null
  }
}

export function writeCache(fileHash, provider, data, meta: { rootDir: string; relPath: string } | null = null) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const target = cachePath(fileHash, provider)
  const temporary = `${target}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf-8')
    fs.renameSync(temporary, target)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
  if (meta?.rootDir && meta?.relPath) {
    recordCachedPath(meta.rootDir, meta.relPath, provider, fileHash)
  }
}

export function recordCachedPath(rootDir, relPath, provider, fileHash) {
  const idx = readIndex()
  const key = `${rootDir}::${provider}`
  if (!idx[key] || typeof idx[key] !== 'object') idx[key] = {}
  idx[key][relPath] = fileHash
  writeIndex(idx)
}

export function listCachedPaths(rootDir, provider) {
  const idx = readIndex()
  const map = idx[`${rootDir}::${provider}`]
  if (!map || typeof map !== 'object') return []
  return Object.keys(map)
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
