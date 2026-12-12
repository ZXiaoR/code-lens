import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { TreeNode } from '../../shared/api.js'
import { scanTree } from './tree.js'

const LANGUAGES = new Map([
  ['.ts', 'typescript'], ['.tsx', 'typescript'], ['.mts', 'typescript'], ['.cts', 'typescript'],
  ['.js', 'javascript'], ['.jsx', 'javascript'], ['.mjs', 'javascript'], ['.cjs', 'javascript'],
  ['.go', 'go'], ['.py', 'python'], ['.rs', 'rust'], ['.java', 'java'], ['.kt', 'kotlin'],
  ['.vue', 'vue'], ['.svelte', 'svelte'],
])
const MANIFESTS = new Set(['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'])
const TEST_DIR = /(?:^|\/)(?:tests?|[\w.-]+[-_]tests|__tests__|fixtures?|e2e)(?:\/|$)/i

export function isTestFile(file: string): boolean {
  return TEST_DIR.test(file) || /(?:\.(?:test|spec)\.[^.]+|_test\.(?:go|py)|(?:^|\/)test_[^/]+\.py)$/i.test(file)
}

export function sourceLanguage(file: string): string | undefined {
  return LANGUAGES.get(path.posix.extname(file).toLowerCase())
}

interface IndexedFile {
  language?: string
  size: number | null
  revision?: string
  test: boolean
  packageDir: string | null
}

interface DirectoryStats {
  fileCount: number
  sourceCount: number
  testCount: number
}

export interface RepoIndex {
  rootDir: string
  tree: TreeNode[]
  files: Map<string, IndexedFile>
  directories: Map<string, DirectoryStats>
  manifests: string[]
  configs: string[]
  sources: string[]
  fingerprint: string
}

/** One request-scoped snapshot. Only the file tree and derived summaries go to the client. */
export function buildRepoIndex(rootDir: string): RepoIndex {
  const tree = scanTree(rootDir)
  const files = new Map<string, IndexedFile>()
  const directories = new Map<string, DirectoryStats>()
  const manifests: string[] = []
  const configs: string[] = []
  const sources: string[] = []
  const hash = crypto.createHash('sha256').update(rootDir).update('\0')

  function visit(dir: string, nodes: TreeNode[], parentPackage: string | null): DirectoryStats {
    const stats = { fileCount: 0, sourceCount: 0, testCount: 0 }
    directories.set(dir, stats)
    const packageDir = nodes.some(n => n.type === 'file' && MANIFESTS.has(n.name)) ? dir : parentPackage
    for (const node of nodes) {
      if (node.type === 'dir') {
        const child = visit(node.path, node.children || [], packageDir)
        stats.fileCount += child.fileCount
        stats.sourceCount += child.sourceCount
        stats.testCount += child.testCount
        continue
      }
      const rel = node.path
      const language = sourceLanguage(rel)
      const test = isTestFile(rel)
      let size: number | null = null
      let revision: string | undefined
      try {
        const stat = fs.lstatSync(path.join(rootDir, rel), { bigint: true })
        if (stat.isFile()) {
          size = Number(stat.size)
          revision = stat.mtimeNs + ':' + stat.ctimeNs
          hash.update(JSON.stringify([rel, size, String(stat.mtimeNs), String(stat.ctimeNs)]))
        }
      } catch { /* A file may have disappeared since readdir. */ }
      if (size === null) hash.update(JSON.stringify([rel, 'unreadable']))
      files.set(rel, { language, size, test, packageDir, revision })
      stats.fileCount++
      if (MANIFESTS.has(node.name)) manifests.push(rel)
      if (/^(?:tsconfig|jsconfig)(?:\..+)?\.json$/i.test(node.name) || node.name === 'go.work' || node.name === 'pnpm-workspace.yaml') {
        configs.push(rel)
      }
      if (language) {
        stats.sourceCount++
        if (test) stats.testCount++
        else sources.push(rel)
      }
    }
    return stats
  }

  visit('.', tree, null)
  return { rootDir, tree, files, directories, manifests, configs, sources, fingerprint: hash.digest('hex') }
}
