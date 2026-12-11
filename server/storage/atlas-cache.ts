import type { RepoAtlasData } from '../../shared/api.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const CACHE_DIR = path.join(os.homedir(), '.code-lens-cache')

function atlasCachePath(repoHash, model) {
  const safeModel = model.replace(/[^a-zA-Z0-9._-]/g, '_')
  return path.join(CACHE_DIR, `_atlas-${repoHash}-${safeModel}.json`)
}

export function readAtlasCache(repoHash, model): RepoAtlasData | null {
  try {
    const p = atlasCachePath(repoHash, model)
    if (!fs.existsSync(p)) return null
    return JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

export function writeAtlasCache(repoHash, model, data) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.writeFileSync(atlasCachePath(repoHash, model), JSON.stringify(data, null, 2), 'utf-8')
}
