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
    const { tagline, architectureFlow, partial, collaborations, modules, groupRoles, provider, elapsedMs, usage, generatedAt, prompt } =
      JSON.parse(fs.readFileSync(p, 'utf-8'))
    if (partial || provider !== model || typeof tagline !== 'string' || typeof architectureFlow !== 'string'
      || !Array.isArray(collaborations) || !Array.isArray(modules)) return null
    // Return only public fields, including when reusing an older cache file.
    return { tagline, architectureFlow, collaborations, modules, ...(groupRoles !== undefined && { groupRoles }),
      provider, elapsedMs, usage, generatedAt, prompt }
  } catch {
    return null
  }
}

export function writeAtlasCache(repoHash: string, model: string, data: RepoAtlasData, sourceRoot: string) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.writeFileSync(atlasCachePath(repoHash, model), JSON.stringify({ ...data, sourceRoot }, null, 2), 'utf-8')
}
