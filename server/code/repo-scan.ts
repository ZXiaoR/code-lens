import type { RepoStaticInfo, RepoStaticModule } from '../../shared/api.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { buildReferenceGraph, type FileReference } from './references/graph.js'
import { readIndexed } from './references/paths.js'
import { buildRepoIndex, type RepoIndex } from './repo-index.js'
import { identifyModules, moduleOwner, projectModuleReferences } from './repo-modules.js'
import { classifyEntries, pythonScripts, resolveManifestEntry } from './repo-entries.js'
import { architectureOverview, buildModuleDiagram } from './repo-diagram.js'
import { collectRepoContext, evidenceCandidates, selectReadmeContext } from './repo-context.js'

const AUXILIARY_SOURCE = /(?:^|\/)(?:examples?|demos?|benchmarks?|bench|evals?|docs?)(?:\/|$)|(?:^|\/)(?:vitest|jest|vite|webpack|rollup|eslint)\.(?:config|base)\.[^/]+$/i

interface ScannedSubPackage {
  dir: string
  pkgName: string
  description: string
  internalDeps: string[]
}

function collectPackageEntryStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') {
    out.push(node)
  } else if (Array.isArray(node)) {
    for (const item of node) collectPackageEntryStrings(item, out)
  } else if (node && typeof node === 'object') {
    for (const [k, val] of Object.entries(node)) {
      if (k === 'types' || k === 'typings') continue
      collectPackageEntryStrings(val, out)
    }
  }
  return out
}

function parseTomlPackageField(rawToml: string, sectionName: string, key: string): string {
  const secRe = new RegExp(`\\[${sectionName}\\]([\\s\\S]*?)(?:\\n\\[|$)`)
  const secMatch = rawToml.match(secRe)
  const scope = secMatch ? secMatch[1] : rawToml
  const keyRe = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"'\\n]+)["']`, 'm')
  return scope.match(keyRe)?.[1]?.trim() || ''
}

function scanPackages(index: RepoIndex, allFileSet: Set<string>) {
  const executables = new Map<string, string>()
  const declared = new Set<string>()
  const { rootDir } = index
  const manifests = index.manifests.filter(file => file.includes('/') && !index.files.get(file)?.test)
  const pkgJsonFiles = index.manifests.filter(file => path.posix.basename(file) === 'package.json' && !index.files.get(file)?.test)
  const packageDirs = new Set<string>()
  const rawPkgs: {
    dir: string
    pkgName: string
    desc: string
    hasNodeEntry?: boolean
    depNames: string[]
  }[] = []
  const nameToDir = new Map<string, string | null>()

  for (const rel of pkgJsonFiles) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(rootDir, rel), 'utf-8'))
      const dir = path.dirname(rel)
      const pkgName = String(data.name || dir)
      const desc = String(data.description || '').trim().slice(0, 140)
      const deps = {
        ...(data.dependencies || {}),
        ...(data.peerDependencies || {}),
      }
      const bins = typeof data.bin === 'string' ? { [path.posix.basename(data.name || '')]: data.bin } : data.bin
      for (const [command, raw] of Object.entries(bins || {})) {
        if (typeof raw !== 'string') continue
        const resolved = resolveManifestEntry(index, dir, raw, true)
        if (resolved) executables.set(resolved, command)
      }
      for (const raw of collectPackageEntryStrings([data.main, data.module, data.exports])) {
        const resolved = resolveManifestEntry(index, dir, raw)
        if (resolved) declared.add(resolved)
      }
      if (dir === '.') continue
      rawPkgs.push({ dir, pkgName, desc, hasNodeEntry: Boolean(data.bin || data.main || data.exports || data.module), depNames: Object.keys(deps) })
      packageDirs.add(dir)
      if (typeof data.name === 'string') nameToDir.set(pkgName, nameToDir.has(pkgName) ? null : dir)
    } catch {}
  }

  for (const rel of index.manifests) {
    if (index.files.get(rel)?.test || path.posix.basename(rel) !== 'pyproject.toml') continue
    const dir = path.posix.dirname(rel)
    try {
      const raw = fs.readFileSync(path.join(rootDir, rel), 'utf8')
      const scripts = pythonScripts(index, dir, raw)
      for (const [script, command] of scripts) executables.set(script, command)
      if (dir === '.') continue
      const pkgName = parseTomlPackageField(raw, 'project', 'name')
      const desc = parseTomlPackageField(raw, 'project', 'description').slice(0, 140)
      const pkg = rawPkgs.find(p => p.dir === dir)
      if (!pkg) {
        rawPkgs.push({ dir, pkgName: pkgName || dir, desc, depNames: [] })
        packageDirs.add(dir)
      } else if (scripts.size && !pkg.hasNodeEntry) {
        // A Python distribution may include a dependency-only package.json.
        pkg.pkgName = pkgName || pkg.pkgName
        pkg.desc = desc || pkg.desc
      }
    } catch {}
  }

  for (const rel of manifests) {
    if (rel.endsWith('/go.mod') || rel.endsWith('/Cargo.toml')) {
      const dir = path.posix.dirname(rel)
      if (packageDirs.has(dir)) continue
      packageDirs.add(dir)
      let pkgName = dir
      let desc = rel.endsWith('go.mod') ? 'Go 子模块' : ''
      if (rel.endsWith('/Cargo.toml')) {
        desc = 'Rust Crate'
        try {
          const rawToml = fs.readFileSync(path.join(rootDir, rel), 'utf-8')
          pkgName = parseTomlPackageField(rawToml, 'package', 'name') || dir
          desc = parseTomlPackageField(rawToml, 'package', 'description').slice(0, 140) || desc
        } catch {}
        for (const rsEntry of [`${dir}/src/main.rs`, `${dir}/src/lib.rs`]) {
          if (allFileSet.has(rsEntry)) declared.add(rsEntry)
        }
      }
      rawPkgs.push({ dir, pkgName, desc, depNames: [] })
    }
  }

  const topLevelPkgs = rawPkgs.filter(({ dir }) => {
    for (let parent = path.posix.dirname(dir); parent !== '.'; parent = path.posix.dirname(parent)) {
      if (packageDirs.has(parent)) return false
    }
    return true
  })

  const subPackages = topLevelPkgs.map((p) => ({
    dir: p.dir,
    pkgName: p.pkgName,
    description: p.desc,
    internalDeps: p.depNames
      .map((d) => nameToDir.get(d))
      .filter((targetDir): targetDir is string => Boolean(targetDir && targetDir !== p.dir && !targetDir.startsWith(`${p.dir}/`))),
  }))
  return { subPackages, executables, declared }
}

function readRootManifestDescription(rootDir: string, files: Set<string>): string {
  const pkgPath = path.join(rootDir, 'package.json')
  if (files.has('package.json')) {
    try {
      const data = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
      if (typeof data?.description === 'string' && data.description.trim()) {
        return data.description.trim().slice(0, 200)
      }
    } catch {}
  }
  const cargoPath = path.join(rootDir, 'Cargo.toml')
  if (files.has('Cargo.toml')) {
    try {
      const desc = parseTomlPackageField(fs.readFileSync(cargoPath, 'utf-8'), 'package', 'description')
      if (desc) return desc.slice(0, 200)
    } catch {}
  }
  const pyPath = path.join(rootDir, 'pyproject.toml')
  if (files.has('pyproject.toml')) {
    try {
      const desc = parseTomlPackageField(fs.readFileSync(pyPath, 'utf-8'), 'project', 'description')
      if (desc) return desc.slice(0, 200)
    } catch {}
  }
  return ''
}

const META_PARAGRAPH_RE =
  /\b(?:CONTRIBUTING\.md|CODE_OF_CONDUCT(?:\.md)?|SECURITY\.md|CHANGELOG\.md|issues?\s+and\s+(?:PRs?|pull\s+requests?)|pull\s+requests?\s+from|auto-closed|maintainers?\s+review|new\s+contributors?|filing\s+an?\s+issue|open(?:ing)?\s+an?\s+issue|bug\s+reports?\s+and|feature\s+requests?|code\s+of\s+conduct|security\s+vulnerabilit)/i

const META_PREFIX_RE =
  /^(?:note|warning|important|caution|disclaimer|notice|status|update|announcement|breaking\s+changes?|deprecated|npm\s+|pnpm\s+|yarn\s+|bun\s+|npx\s+|pip\s+|uv\s+|cargo\s+|brew\s+|git\s+clone\b|curl\s+|docker\s+|mit\s+license\b|apache\s+license\b|bsd\s+license\b|gpl\b|copyright\s+\(c\))\b[:：—\s-]*/i

const STOP_README_HEADING_RE =
  /^#{1,3}\s+(?:install(?:ation)?|quick\s*start|getting\s+started|usage|cli\s+usage|contributing|development|building|testing|license|changelog|faq|troubleshooting|sponsors?|acknowledg(?:e)?ments?|安装|快速开始|使用|贡献|开发|许可证)/i

function isMetaOrBoilerplateParagraph(text: string): boolean {
  const t = text.trim()
  if (t.length < 12) return true
  if (/^(?:this template should help|learn more about the recommended project setup|english\s*\|\s*中文|中文\s*\|\s*english)/i.test(t)) return true
  if (META_PARAGRAPH_RE.test(t) || META_PREFIX_RE.test(t)) return true
  if (/^(?:see|read|check\s+out)\s+\S+\.md\b/i.test(t) && t.length < 90) return true
  return false
}

function cleanReadmeParagraphs(rawReadme: string, introductionOnly = false): string {
  if (!rawReadme) return ''
  const stripped = rawReadme
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<(?:picture|svg)\b[\s\S]*?<\/(?:picture|svg)>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')

  const paragraphs: string[] = []
  let current: string[] = []
  let skippingBlockquote = false
  let seenHeading = false

  const flush = () => {
    if (!current.length) return
    const joined = current.join(' ').replace(/\s+/g, ' ').trim()
    current = []
    if (!isMetaOrBoilerplateParagraph(joined)) {
      paragraphs.push(joined)
    }
  }

  for (const rawLine of stripped.split(/\r?\n/)) {
    const t = rawLine.trim()
    if (!t) {
      skippingBlockquote = false
      flush()
      if (paragraphs.length >= 2) break
      continue
    }

    // A subsection can be an arbitrary task. Prefer an explicit package
    // description if there is no introduction above it.
    if (/^#{1,6}\s/.test(t)) {
      flush()
      const title = !seenHeading && !paragraphs.length && /^#\s/.test(t)
      seenHeading = true
      const intro = /^#{1,6}\s+(?:overview\b|about\b|introduction\b|简介|介绍|概述|项目介绍)/i.test(t)
      if (!title && (STOP_README_HEADING_RE.test(t) || (introductionOnly && !intro))) break
      continue
    }

    // Skip admonition / alert / governance blockquotes in full
    if (t.startsWith('>')) {
      if (!skippingBlockquote) {
        flush()
        skippingBlockquote = true
      }
      continue
    }
    skippingBlockquote = false

    // Skip tables, dividers, list items, and pure HTML table/detail tags
    if (
      /^\|/.test(t) ||
      /^[-*_]{3,}$/.test(t) ||
      /^[-*+]\s+/.test(t) ||
      /^\d+\.\s+/.test(t) ||
      /^<\/?(?:table|tr|td|th|thead|tbody|details|summary|hr|br)\b/i.test(t)
    ) {
      flush()
      continue
    }

    const cleaned = t
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[*_`~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (!cleaned || /^https?:\/\/\S+$/i.test(cleaned)) continue
    current.push(cleaned)
  }
  flush()

  if (!paragraphs.length) return ''
  if (paragraphs[0].length < 36 && paragraphs[1]) {
    const combined = `${paragraphs[0].replace(/[。.!！]+$/, '')} — ${paragraphs[1]}`
    return combined.length > 240 ? `${combined.slice(0, 238).trim()}…` : combined
  }
  return paragraphs[0].length > 240 ? `${paragraphs[0].slice(0, 238).trim()}…` : paragraphs[0]
}

function summarize(
  rawReadme: string, manifestDesc: string, stack: string[], totalCodeFiles: number,
  coreModules: RepoStaticModule[], coreSubPkgs: ScannedSubPackage[],
): string {
  let summary = cleanReadmeParagraphs(rawReadme, true) || manifestDesc
  if (!summary && coreSubPkgs.length >= 2) {
    const describedPkgs = coreModules
      .map((cm) => {
        const sp = cm.paths?.length === 1 && cm.paths[0] === cm.path ? coreSubPkgs.find((p) => p.dir === cm.path) : undefined
        return sp?.description && sp.description !== 'Go 子模块' && sp.description !== 'Rust Crate'
          ? { name: cm.name, desc: sp.description.replace(/[。.!！]+$/, '') }
          : null
      })
      .filter((x): x is { name: string; desc: string } => Boolean(x))

    if (describedPkgs.length > 0) {
      const descriptions = describedPkgs.slice(0, 4).map(p => p.name + '（' + p.desc + '）')
      const text = (stack.length ? stack.join(' / ') + ' ' : '') + '多包项目，包含 ' + descriptions.join('、')
      summary = text.length > 240 ? text.slice(0, 238).trim() + '…' : text + '。'
    }
  }
  if (!summary) summary = cleanReadmeParagraphs(rawReadme)
  if (!summary) {
    const stackLabel = stack.length ? `${stack.join(' / ')} ` : ''
    const modNames = coreModules.slice(0, 4).map((m) => m.name)
    summary = modNames.length
      ? `${stackLabel}代码仓库（共 ${totalCodeFiles} 个源码文件），核心代码由 ${modNames.join('、')} 等模块组成。`
      : `${stackLabel}代码仓库，共包含 ${totalCodeFiles} 个源码文件。`
  }

  return summary
}

// Names affect the initial selection only. Keep declared entry points and follow
// their real dependencies, without importing unrelated examples or test suites.
function applicationSources(index: RepoIndex, graph: ReturnType<typeof buildReferenceGraph>,
  executables: Map<string, string>, declared: Set<string>) {
  const included = new Set<string>()
  const deferred = new Set<string>()
  const packages = new Map<string, string[]>()
  const activePackages = new Set<string>()
  for (const file of graph.sources) {
    const meta = index.files.get(file)!
    if (executables.has(file) || declared.has(file) || (!meta.test && !graph.generated.has(file)
      && !AUXILIARY_SOURCE.test(file) && !/^(?:scripts?|tools?)\//i.test(file))) {
      included.add(file)
      if (meta.packageDir !== null && meta.language !== 'go') activePackages.add(meta.packageDir)
      continue
    }
    deferred.add(file)
    const dir = meta.language === 'go' ? path.posix.dirname(file) : meta.packageDir
    if (dir !== null && (!meta.test || meta.language === 'go')) {
      if (!packages.has(dir)) packages.set(dir, [])
      packages.get(dir)!.push(file)
    }
  }
  // A package-only import of an already represented package does not make
  // its examples, scripts or generated declarations part of the application.
  for (const dir of activePackages) packages.delete(dir)
  if (!included.size) {
    for (const file of index.sources) if (!graph.generated.has(file)) included.add(file)
  }
  if (!deferred.size) return [...included]
  const imports = new Map<string, FileReference[]>()
  for (const edge of graph.edges) {
    if (edge.target === 'file' ? !deferred.has(edge.to) : !packages.has(edge.to)) continue
    if (!imports.has(edge.from)) imports.set(edge.from, [])
    imports.get(edge.from)!.push(edge)
  }
  // Iteration over a Set visits newly included files once, even in cycles.
  for (const file of included) {
    for (const edge of imports.get(file) || []) {
      if (edge.target === 'file') included.add(edge.to)
      else {
        for (const member of packages.get(edge.to) || []) included.add(member)
        packages.delete(edge.to)
      }
    }
  }
  return [...graph.sources].filter(file => included.has(file))
}

export function scanRepoStatic(repo: string | RepoIndex): RepoStaticInfo & {
  readmeExcerpt: string
  sourceContext: ReturnType<typeof collectRepoContext>
  referenceContext: string[][][]
  allFileSet: Set<string>
  moduleContext: (mod: RepoStaticModule) => {
    files: string[]
    documentation: string
    digest: string
    internal: FileReference[]
    excerpts: ReturnType<typeof collectRepoContext>
  }
} {
  const index = typeof repo === 'string' ? buildRepoIndex(repo) : repo
  const { rootDir, files } = index
  const allFileSet = new Set(files.keys())
  const { subPackages, executables, declared } = scanPackages(index, allFileSet)
  const graph = buildReferenceGraph(index, [...executables.keys(), ...declared])
  const packages = new Map(subPackages.map(p => [p.dir, p]))
  const totals = index.directories.get('.')!
  const extensions = new Set(Array.from(graph.sources, f => path.posix.extname(f).toLowerCase()))

  const sources = applicationSources(index, graph, executables, declared)
  const included = new Set(sources)
  const applicationEdges = graph.edges.filter(e => included.has(e.from) && (e.target === 'package' || included.has(e.to)))
  const { launchers, hints, directTargets, rank: entryRank } = classifyEntries(
    index, sources, executables, declared, graph.goMains, applicationEdges)
  const boundaries = identifyModules(sources, new Set(packages.keys()), launchers, applicationEdges)
  const owner = moduleOwner(boundaries)
  const { inbound, outbound, moduleEdges, referenceContext } = projectModuleReferences(boundaries, applicationEdges)
  const candidates = evidenceCandidates(applicationEdges, owner)
  const topHubs = [...inbound.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([file, inboundCount]) => ({ path: file, inboundCount }))

  const groups = new Map(boundaries.map(m => [m.path, { files: [] as string[], count: 0, outgoing: 0, deps: [] as string[] }]))
  for (const file of files.keys()) {
    const group = groups.get(owner(file))
    if (!group) continue
    group.count++
    if (included.has(file)) group.files.push(file)
  }
  for (const { from, to, count } of moduleEdges) {
    const source = groups.get(from)!
    source.deps.push(to)
    source.outgoing += count
  }

  // A library's consumers say nothing about the importance of its own CLI.
  // Use the same order for the entry list, each module's entry and command cards.
  const compareGroups = (a: string, b: string) => {
    const left = groups.get(a)!, right = groups.get(b)!
    return right.deps.length - left.deps.length || right.outgoing - left.outgoing
  }
  const entries = sources.filter(file => entryRank(file) > 0)
    .map(file => ({ file, group: owner(file), rank: entryRank(file), outboundCount: outbound.get(file) || 0 }))
    .sort((a, b) => b.rank - a.rank || compareGroups(a.group, b.group)
      || b.outboundCount - a.outboundCount || a.file.split('/').length - b.file.split('/').length
      || a.file.localeCompare(b.file))
  const entryOrder = new Map(entries.map(({ file }, i) => [file, i]))
  const entrypoints = entries.slice(0, 8).map(({ file, outboundCount }) => ({ path: file, outboundCount, hint: hints.get(file) }))

  const modules = boundaries.map(({ path: name }) => {
    const group = groups.get(name)!
    return { name, fileCount: group.count, codeCount: group.files.length, sampleFiles: group.files.slice(0, 6) }
  }).sort((a, b) => b.codeCount - a.codeCount)
  const keyScore = (file: string) => {
    const base = path.posix.basename(file)
    const passive = /^(types?|typings|constants?|errors?|utils?|helpers?)\.[^.]+$/i.test(base)
    return (passive ? -100 : 0) + Math.log2(1 + (inbound.get(file) || 0)) +
      Math.log2(1 + (outbound.get(file) || 0)) - file.split('/').length * 0.3
  }
  // Reading order is not a claim of business importance. A heavily imported
  // leaf should not outrank a launcher or a module that coordinates other code.
  const readingRank = (mod: RepoStaticModule) => {
    const entry = mod.keyFiles[0]
    if (executables.has(entry)) return 4
    if (mod.deps.length && launchers.has(entry)) return 3
    return mod.deps.length ? 2 : 1
  }
  const coreModules: RepoStaticModule[] = boundaries.map(boundary => {
    const { files, deps } = groups.get(boundary.path)!
    const pkg = packages.get(boundary.path)
    const dir = boundary.path
    const label = dir === '.' ? '根目录' : path.posix.basename(dir)
    const name = pkg && !pkg.pkgName.startsWith('@') && pkg.pkgName.length <= 24 ? pkg.pkgName : label
    const ranked = files.map(file => ({ file, order: entryOrder.get(file) ?? Infinity, score: keyScore(file) }))
      .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    candidates.files.set(boundary.path, ranked)
    const entry = ranked.reduce((best, item) => item.order < best.order ? item : best).file
    const keyFiles = new Set([entry])
    // Restrict candidates to this module. A package edge or a type-only import
    // cannot identify the implementation behind a command or public export.
    const targets = directTargets.get(entry)
    const direct = targets && ranked.find(item => targets.has(item.file))
    if (direct) {
      keyFiles.add(direct.file)
      candidates.preferred.add(direct.file)
    }
    for (const { file } of ranked) {
      if (keyFiles.size === 3) break
      keyFiles.add(file)
    }
    const parts = new Set<string>()
    for (const file of files) {
      const local = path.posix.relative(dir, file).replace(/^src\//, '')
      parts.add(local.split('/')[0])
      if (parts.size === 4) break
    }
    const role = pkg?.description || '包含 ' + [...parts].join('、') + (files.length > parts.size ? ' 等源码' : '')
    return { path: boundary.path, paths: boundary.paths, name, role, keyFiles: [...keyFiles], deps, codeCount: files.length }
  }).sort((a, b) => readingRank(b) - readingRank(a)
    || (executables.has(a.keyFiles[0]) ? entryOrder.get(a.keyFiles[0])! - entryOrder.get(b.keyFiles[0])! : 0)
    || compareGroups(a.path, b.path)
    || (packages.get(b.path)?.internalDeps.length || 0) - (packages.get(a.path)?.internalDeps.length || 0)
    || b.codeCount - a.codeCount || a.path.localeCompare(b.path))
  const staticDiagram = buildModuleDiagram(coreModules, moduleEdges)

  // Tech stack hints
  const stack: string[] = []
  const manifests = new Set(index.manifests.filter(file => !files.get(file)?.test).map(file => path.posix.basename(file)))
  if (manifests.has('package.json')) stack.push('Node / TS')
  if (manifests.has('go.mod') || extensions.has('.go')) stack.push('Go')
  if (manifests.has('pyproject.toml') || extensions.has('.py')) stack.push('Python')
  if (manifests.has('Cargo.toml') || extensions.has('.rs')) stack.push('Rust')
  if (extensions.has('.tsx')) stack.push('React')
  if (extensions.has('.vue')) stack.push('Vue')
  if (extensions.has('.java')) stack.push('Java')
  if (extensions.has('.kt')) stack.push('Kotlin')

  let rawReadme = ''
  for (const name of ['README.md', 'readme.md', 'README.MD']) {
    const p = path.join(rootDir, name)
    if (allFileSet.has(name)) {
      try {
        rawReadme = fs.readFileSync(p, 'utf-8').slice(0, 128_000)
      } catch {}
      break
    }
  }
  const readmeExcerpt = selectReadmeContext(rawReadme)

  const summary = summarize(rawReadme, readRootManifestDescription(rootDir, allFileSet), stack,
    totals.sourceCount, coreModules, subPackages)
  const sourceContext = collectRepoContext(rootDir, coreModules, allFileSet, candidates)
  for (const mod of coreModules) {
    const implementations = sourceContext.filter(s => s.modulePath === mod.path).map(s => s.file)
    const [entry, ...other] = mod.keyFiles
    const direct = other.filter(file => candidates.preferred.has(file))
    mod.keyFiles = [...new Set([entry, ...direct, ...implementations, ...other])].slice(0, 3)
  }
  const overview = architectureOverview(coreModules, moduleEdges)
  // Snapshot-local, private evidence. Only gather additional implementations
  // for a requested module or a cache entry that needs revalidation.
  let internalEdges: Map<string, FileReference[]> | undefined
  function moduleContext(mod: RepoStaticModule) {
    if (!internalEdges) {
      internalEdges = new Map()
      for (const edge of applicationEdges) {
        const from = owner(edge.from)
        if (from !== owner(edge.to, edge.target === 'package')) continue
        if (!internalEdges.has(from)) internalEdges.set(from, [])
        internalEdges.get(from)!.push(edge)
      }
    }
    const members = groups.get(mod.path)!.files
    const hash = crypto.createHash('sha256')
    for (const file of members) {
      // For oversized files keep the scan budget and use the index revision.
      hash.update(JSON.stringify([file, graph.sourceHashes.get(file) ?? files.get(file)]))
    }
    // A merged group has no single authoritative package description.
    let documentation = ''
    if (mod.paths?.length === 1 && mod.paths[0] === mod.path) {
      for (const name of ['README.zh.md', 'README.zh-CN.md', 'README.md', 'readme.md', 'README.MD']) {
        const file = path.posix.join(mod.path, name)
        if ((files.get(file)?.size ?? Infinity) > 160 * 1024) continue
        const text = readIndexed(index, file)?.replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '')
        if (text) documentation = cleanReadmeParagraphs(text)
        if (documentation) break
      }
    }
    return {
      files: members, documentation, digest: hash.digest('hex'), internal: internalEdges.get(mod.path) || [],
      excerpts: collectRepoContext(rootDir, [mod], allFileSet, candidates, 'module'),
    }
  }
  const repoHash = crypto.createHash('sha256').update(overview ? 'atlas-guide-v11' : 'atlas-guide-v12').update(graph.fingerprint)
    .update(JSON.stringify({ sourceContext, referenceContext }))
    .update(JSON.stringify({ readmeExcerpt, summary, stack, modules, coreModules, staticDiagram, subPackages, entrypoints, topHubs, moduleEdges }))
    .digest('hex').slice(0, 14)

  return {
    repoName: path.basename(rootDir),
    repoHash,
    totalFiles: files.size,
    importScan: graph.scan,
    referenceStats: graph.stats,
    totalCodeFiles: totals.sourceCount,
    stack,
    summary,
    architectureFlow: '',
    staticDiagram,
    architectureOverview: overview,
    coreModules,
    modules,
    subPackages,
    entrypoints,
    topHubs,
    moduleEdges,
    readmeExcerpt,
    sourceContext,
    referenceContext,
    allFileSet,
    moduleContext,
  }
}
