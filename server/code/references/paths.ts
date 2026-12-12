import fs from 'node:fs'
import path from 'node:path'
import type { RepoIndex } from '../repo-index.js'

export interface Target {
  path: string
  target: 'file' | 'package'
}

export function indexedFile(index: RepoIndex, file: string): Target | undefined {
  const meta = index.files.get(file)
  // Test directories are a scan hint. An explicit import may name real code there.
  // Do not register fixture manifests or configs as workspace-wide resolvers.
  if (meta && (!meta.test || meta.language) && meta.size !== null) return { path: file, target: 'file' }
}

export function readIndexed(index: RepoIndex, file: string): string | undefined {
  if (!indexedFile(index, file)) return
  try {
    const full = path.join(index.rootDir, file)
    if (!fs.lstatSync(full).isFile()) return
    return fs.readFileSync(full, 'utf8')
  } catch { return }
}

export function* ancestors(file: string): Generator<string> {
  let dir = path.posix.dirname(file)
  while (true) {
    yield dir
    if (dir === '.') return
    dir = path.posix.dirname(dir)
  }
}

// Duplicate names are ambiguous, regardless of scan order.
export function register<T>(map: Map<string, T | null>, key: string, value: T) {
  if (key) map.set(key, map.has(key) ? null : value)
}
