import type { TreeNode } from '../../shared/api.js'
import fs from 'node:fs'
import path from 'node:path'
import { parseConfigJson } from './config-json.js'

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', '.turbo',
  'target', '__pycache__', '.venv', 'venv', 'coverage', '.cache',
])
const IGNORE_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'go.sum',
])
const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
  '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.mp3', '.mov', '.exe', '.dll', '.so', '.dylib',
])

export function resolveSafePath(rootDir, relPath) {
  const full = path.resolve(rootDir, relPath)
  const relative = path.relative(rootDir, full)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  // Keep file reads consistent with the directory index, including parents.
  let current = rootDir
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    try {
      const stat = fs.lstatSync(current, { throwIfNoEntry: false })
      if (!stat) break
      if (stat.isSymbolicLink()) return null
    } catch { return null }
  }
  return full
}

// Names such as vendor and out can also be ordinary application modules.
// Prune at the package boundary only when the toolchain leaves evidence.
function generatedDirectory(dir: string, relBase: string, name: string, siblings?: fs.Dirent[]): boolean {
  const entries = () => siblings ??= fs.readdirSync(dir, { withFileTypes: true })
  const hasFile = (...names: string[]) => entries().some(e => e.isFile() && names.includes(e.name))
  const marker = (file: string) => {
    try { return fs.lstatSync(file).isFile() } catch { return false }
  }
  if (name === 'vendor') {
    if (hasFile('go.mod', 'go.work', 'composer.json', 'composer.lock') || marker(path.join(dir, name, 'modules.txt'))) return true
    // Embedded web assets sometimes ship without a package manager. Keep mixed trees.
    try {
      const assets = fs.readdirSync(path.join(dir, name), { withFileTypes: true })
      return assets.length > 0 && assets.every(e => e.isFile() && /\.min\.(?:[cm]?js|css)$/i.test(e.name))
    } catch { return false }
  }
  if (name === 'Pods') return hasFile('Podfile', 'Podfile.lock') || marker(path.join(dir, name, 'Manifest.lock'))
  if (name === 'bundle' && path.posix.basename(relBase) === 'vendor') {
    return marker(path.join(dir, '..', 'Gemfile'))
  }
  if (name !== 'out') return false
  return entries().some(entry => {
    if (!entry.isFile() || !/^(?:tsconfig|jsconfig)(?:\..+)?\.json$/i.test(entry.name)) return false
    try {
      const config = path.join(dir, entry.name)
      const stat = fs.lstatSync(config)
      if (!stat.isFile() || stat.size > 160 * 1024) return false
      const output = parseConfigJson(fs.readFileSync(config, 'utf8'))?.compilerOptions?.outDir
      return typeof output === 'string' && path.resolve(dir, output) === path.join(dir, name)
    } catch { return false }
  })
}

// Check only the ancestors of a candidate when resolving a configured alias.
// Ordinary directories need no enumeration. Only toolchain boundaries need siblings.
export function visibleFile(rootDir: string, file: string) {
  const full = resolveSafePath(rootDir, file)
  if (!full || path.isAbsolute(file)) return
  const parts = file.split('/')
  if (parts.some(part => part.startsWith('.') && part !== '.github')) return
  const name = parts.pop()!
  if (IGNORE_FILES.has(name) || BINARY_EXTS.has(path.extname(name).toLowerCase())) return
  try {
    if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) return
    let dir = rootDir, rel = ''
    for (const part of parts) {
      if (IGNORE_DIRS.has(part) || generatedDirectory(dir, rel, part)) return
      dir = path.join(dir, part)
      rel = path.posix.join(rel, part)
    }
    return full
  } catch { return }
}

export function scanTree(rootDir: string, dir = rootDir, relBase = ''): TreeNode[] {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }

  const dirs: TreeNode[] = []
  const files: TreeNode[] = []
  for (const ent of entries) {
    if (ent.name.startsWith('.') && ent.name !== '.github') continue
    const relPath = relBase ? `${relBase}/${ent.name}` : ent.name
    const fullPath = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if (IGNORE_DIRS.has(ent.name) || generatedDirectory(dir, relBase, ent.name, entries)) continue
      const children = scanTree(rootDir, fullPath, relPath)
      if (children.length > 0) {
        dirs.push({ name: ent.name, path: relPath, type: 'dir', children })
      }
    } else if (ent.isFile()) {
      if (IGNORE_FILES.has(ent.name)) continue
      const ext = path.extname(ent.name).toLowerCase()
      if (BINARY_EXTS.has(ext)) continue
      files.push({ name: ent.name, path: relPath, type: 'file' })
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name))
  files.sort((a, b) => a.name.localeCompare(b.name))
  return [...dirs, ...files]
}
