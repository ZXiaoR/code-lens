import type { HomeAtlasResponse } from '../../shared/api.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { scanReferences } from './references/graph.js'
import { buildRepoIndex, type RepoIndex } from './repo-index.js'
import { pythonScripts, resolveManifestEntry } from './repo-entries.js'
import { repositoryFacts } from './repo-facts.js'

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

function scanPackages(index: RepoIndex) {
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
      const bins = typeof data.bin === 'string' ? [data.bin] : Object.values(data.bin || {})
      for (const raw of bins) {
        if (typeof raw !== 'string') continue
        const resolved = resolveManifestEntry(index, dir, raw, true)
        if (resolved) declared.add(resolved)
      }
      for (const raw of collectPackageEntryStrings([data.source, data.main, data.module, data.exports])) {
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
      for (const script of scripts) declared.add(script)
      if (dir === '.') continue
      const pkgName = parseTomlPackageField(raw, 'project', 'name')
      const desc = parseTomlPackageField(raw, 'project', 'description').slice(0, 140)
      const pkg = rawPkgs.find(p => p.dir === dir)
      if (!pkg) {
        rawPkgs.push({ dir, pkgName: pkgName || dir, desc, depNames: [] })
        packageDirs.add(dir)
      } else if (scripts.size && !pkg.hasNodeEntry) {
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
        for (const rsEntry of [`${dir}/src/lib.rs`, `${dir}/src/main.rs`]) {
          if (index.files.has(rsEntry)) declared.add(rsEntry)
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
  return { subPackages, declared }
}

function readRootManifestDescription(rootDir: string, files: RepoIndex['files']): string {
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

    if (/^#{1,6}\s/.test(t)) {
      flush()
      const title = !seenHeading && !paragraphs.length && /^#\s/.test(t)
      seenHeading = true
      const intro = /^#{1,6}\s+(?:overview\b|about\b|introduction\b|简介|介绍|概述|项目介绍)/i.test(t)
      if (!title && (STOP_README_HEADING_RE.test(t) || (introductionOnly && !intro))) break
      continue
    }

    if (t.startsWith('>')) {
      if (!skippingBlockquote) {
        flush()
        skippingBlockquote = true
      }
      continue
    }
    skippingBlockquote = false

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
  rawReadme: string,
  manifestDesc: string,
  stack: string[],
  totalCodeFiles: number,
  subPackages: ScannedSubPackage[],
): string {
  let summary = cleanReadmeParagraphs(rawReadme, true) || manifestDesc
  if (!summary && subPackages.length >= 2) {
    const describedPkgs = subPackages
      .filter(sp => sp.description && sp.description !== 'Go 子模块' && sp.description !== 'Rust Crate' && !AUXILIARY_SOURCE.test(sp.dir))
      .sort((a, b) => b.internalDeps.length - a.internalDeps.length || a.dir.localeCompare(b.dir))
      .map(sp => ({
        name: !sp.pkgName.startsWith('@') && sp.pkgName.length <= 24 ? sp.pkgName : path.posix.basename(sp.dir),
        desc: sp.description.replace(/[。.!！]+$/, ''),
      }))

    if (describedPkgs.length > 0) {
      const descriptions = describedPkgs.slice(0, 4).map(p => p.name + '（' + p.desc + '）')
      const text = (stack.length ? stack.join(' / ') + ' ' : '') + '多包项目，包含 ' + descriptions.join('、')
      summary = text.length > 240 ? text.slice(0, 238).trim() + '…' : text + '。'
    }
  }
  if (!summary) summary = cleanReadmeParagraphs(rawReadme)
  if (!summary) {
    const stackLabel = stack.length ? `${stack.join(' / ')} ` : ''
    summary = `${stackLabel}代码仓库，共包含 ${totalCodeFiles} 个源码文件。`
  }

  return summary
}

export function scanRepoStatic(repo: string | RepoIndex) {
  const index = typeof repo === 'string' ? buildRepoIndex(repo) : repo
  const { rootDir, files } = index
  const { subPackages, declared } = scanPackages(index)
  const graph = scanReferences(index, declared)
  const facts = repositoryFacts(index.files, graph.outlines)
  const totalCodeFiles = index.sources.length + index.testCount
  const extensions = new Set(Array.from(graph.sources, f => path.posix.extname(f).toLowerCase()))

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
    if (files.has(name)) {
      try {
        rawReadme = fs.readFileSync(p, 'utf-8').slice(0, 128_000)
      } catch {}
      break
    }
  }
  const summary = summarize(rawReadme, readRootManifestDescription(rootDir, files), stack, totalCodeFiles, subPackages)

  const repoHash = crypto.createHash('sha256')
    .update('atlas-scan-v26')
    .update(graph.fingerprint)
    .update(JSON.stringify({ summary, stack, subPackages }))
    .digest('hex')
    .slice(0, 14)

  const home: HomeAtlasResponse['staticInfo'] = {
    repoName: path.basename(rootDir), repoHash, totalCodeFiles, stack, summary,
    facts: { extensions: facts.extensions },
  }
  return { home, factPage: facts.factPage, importScan: graph.scan }
}
