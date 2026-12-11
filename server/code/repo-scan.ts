import type { RepoStaticInfo } from '../../shared/api.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveImportTarget, scanTree } from './tree.js'

const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.go', '.py', '.rs', '.java', '.kt', '.vue', '.svelte',
])

const ENTRY_NAME_RE = /^(index|main|app|server|cli|bootstrap|entry|mod|lib)\.[^.]+$/i

function flattenFiles(nodes, out: string[] = []) {
  for (const n of nodes) {
    if (n.type === 'file') out.push(n.path)
    else if (n.children) flattenFiles(n.children, out)
  }
  return out
}

function extractImportSpecs(content) {
  const specs: any[] = []
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    let m
    while ((m = re.exec(content)) !== null) {
      const spec = m[1]
      if (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('~/')) {
        specs.push(spec)
      }
    }
  }
  return specs
}

function topModuleOf(relPath) {
  const parts = relPath.split('/')
  if ((parts[0] === 'packages' || parts[0] === 'apps' || parts[0] === 'services') && parts.length > 2) {
    return `${parts[0]}/${parts[1]}`
  }
  return parts.length > 1 ? parts[0] : '(root)'
}

function scanSubPackages(rootDir, allFiles) {
  const pkgJsonFiles = allFiles.filter(
    (f) => f.endsWith('/package.json') && f.split('/').length <= 3,
  )
  const rawPkgs: any[] = []
  const nameToDir = new Map()

  for (const rel of pkgJsonFiles) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(rootDir, rel), 'utf-8'))
      const dir = path.dirname(rel)
      const pkgName = String(data.name || dir)
      const desc = String(data.description || '').slice(0, 100)
      const deps = {
        ...(data.dependencies || {}),
        ...(data.peerDependencies || {}),
      }
      rawPkgs.push({ dir, pkgName, desc, depNames: Object.keys(deps) })
      nameToDir.set(pkgName, dir)
    } catch {}
  }

  // Also detect nested go.mod / Cargo.toml sub-services
  for (const rel of allFiles) {
    if ((rel.endsWith('/go.mod') || rel.endsWith('/Cargo.toml')) && rel.split('/').length <= 3) {
      const dir = path.dirname(rel)
      if (!rawPkgs.some((p) => p.dir === dir)) {
        rawPkgs.push({
          dir,
          pkgName: dir,
          desc: rel.endsWith('go.mod') ? 'Go 模块' : 'Rust Crate',
          depNames: [],
        })
      }
    }
  }

  return rawPkgs.slice(0, 18).map((p) => ({
    dir: p.dir,
    pkgName: p.pkgName,
    description: p.desc,
    internalDeps: p.depNames
      .map((d) => nameToDir.get(d))
      .filter((targetDir) => targetDir && targetDir !== p.dir),
  }))
}

export function scanRepoStatic(rootDir): RepoStaticInfo & { readmeExcerpt: string; allFileSet: Set<string> } {
  const tree = scanTree(rootDir)
  const allFiles = flattenFiles(tree)
  const codeFiles = allFiles.filter((f) => CODE_EXTS.has(path.extname(f).toLowerCase()))
  // Track the entire visible tree, including files beyond the import-scan limit.
  const fingerprint = crypto.createHash('sha256').update(`atlas-v3\n${rootDir}\n`)
  for (const relPath of allFiles) {
    try {
      const stat = fs.statSync(path.join(rootDir, relPath), { bigint: true })
      fingerprint.update(JSON.stringify([
        relPath, String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs),
      ]))
    } catch {
      fingerprint.update(JSON.stringify([relPath, 'unreadable']))
    }
  }

  // Top-level directory summary
  const dirMap = new Map()
  const extCounts = new Map()
  for (const f of allFiles) {
    const top = topModuleOf(f)
    if (!dirMap.has(top)) dirMap.set(top, { name: top, fileCount: 0, codeFiles: [] })
    const entry = dirMap.get(top)
    entry.fileCount++
    const ext = path.extname(f).toLowerCase()
    if (CODE_EXTS.has(ext)) {
      entry.codeFiles.push(f)
      extCounts.set(ext, (extCounts.get(ext) || 0) + 1)
    }
  }

  const modules = Array.from(dirMap.values())
    .sort((a, b) => b.codeFiles.length - a.codeFiles.length || b.fileCount - a.fileCount)
    .slice(0, 12)
    .map((m) => ({
      name: m.name,
      fileCount: m.fileCount,
      codeCount: m.codeFiles.length,
      sampleFiles: m.codeFiles.slice(0, 6),
    }))

  // Static import graph (bounded to 300 code files for <80ms speed)
  const inbound = new Map()
  const outbound = new Map()
  const edgeCounts = new Map()

  for (const relPath of codeFiles.slice(0, 300)) {
    const full = path.join(rootDir, relPath)
    let content = ''
    try {
      const stat = fs.statSync(full)
      if (stat.size > 160 * 1024) continue
      content = fs.readFileSync(full, 'utf-8')
    } catch {
      continue
    }
    // Hash the actual scanned source as well, even if timestamps are preserved.
    fingerprint.update(JSON.stringify([relPath, content]))
    const specs = extractImportSpecs(content)
    const fromMod = topModuleOf(relPath)
    let outCount = 0
    for (const spec of specs) {
      const target = resolveImportTarget(rootDir, relPath, spec)
      if (!target || target === relPath) continue
      outCount++
      inbound.set(target, (inbound.get(target) || 0) + 1)
      const toMod = topModuleOf(target)
      if (fromMod !== toMod && fromMod !== '(root)' && toMod !== '(root)') {
        const key = `${fromMod}->${toMod}`
        edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1)
      }
    }
    if (outCount > 0) outbound.set(relPath, outCount)
  }

  const subPackages = scanSubPackages(rootDir, allFiles)
  for (const sp of subPackages) {
    for (const targetDir of sp.internalDeps) {
      const key = `${sp.dir}->${targetDir}`
      edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1)
    }
  }

  const topHubs = Array.from(inbound.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([filePath, count]) => ({ path: filePath, inboundCount: count }))

  const entrypoints = codeFiles
    .filter((f) => {
      const base = path.basename(f)
      const norm = f.replace(/\\/g, '/')
      if (/\.(test|spec)\.[^.]+$/i.test(base)) return false
      return (
        ENTRY_NAME_RE.test(base) ||
        norm.startsWith('bin/') ||
        /\/cmd\/[^/]+\/main\.go$/i.test(norm)
      )
    })
    .map((f) => ({
      path: f,
      depth: f.split('/').length,
      outboundCount: outbound.get(f) || 0,
      inboundCount: inbound.get(f) || 0,
    }))
    .sort((a, b) => {
      // Prefer shallow entrypoints with low inbound and higher outbound
      const scoreA = a.outboundCount * 2 - a.depth * 3 - a.inboundCount
      const scoreB = b.outboundCount * 2 - b.depth * 3 - b.inboundCount
      return scoreB - scoreA
    })
    .slice(0, 8)
    .map(({ path: p, outboundCount }) => ({ path: p, outboundCount }))

  const moduleEdges = Array.from(edgeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, count]) => {
      const [from, to] = k.split('->')
      return { from, to, count }
    })

  // Tech stack hints
  const stack: any[] = []
  if (fs.existsSync(path.join(rootDir, 'package.json'))) stack.push('Node / TS')
  if (fs.existsSync(path.join(rootDir, 'go.mod')) || extCounts.has('.go')) stack.push('Go')
  if (fs.existsSync(path.join(rootDir, 'pyproject.toml')) || extCounts.has('.py')) stack.push('Python')
  if (fs.existsSync(path.join(rootDir, 'Cargo.toml')) || extCounts.has('.rs')) stack.push('Rust')
  if (extCounts.has('.tsx')) stack.push('React')
  if (extCounts.has('.vue')) stack.push('Vue')

  // README excerpt (for LLM context only)
  let readmeExcerpt = ''
  for (const name of ['README.md', 'readme.md', 'README.MD']) {
    const p = path.join(rootDir, name)
    if (fs.existsSync(p)) {
      try {
        readmeExcerpt = fs.readFileSync(p, 'utf-8').slice(0, 1800)
      } catch {}
      break
    }
  }

  const repoHash = fingerprint
    .update(JSON.stringify({ readmeExcerpt, stack, modules, subPackages, entrypoints, topHubs, moduleEdges }))
    .digest('hex').slice(0, 14)

  return {
    repoName: path.basename(rootDir),
    repoHash,
    totalFiles: allFiles.length,
    totalCodeFiles: codeFiles.length,
    stack,
    modules,
    subPackages,
    entrypoints,
    topHubs,
    moduleEdges,
    readmeExcerpt,
    allFileSet: new Set(allFiles),
  }
}
