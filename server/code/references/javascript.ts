import fs from 'node:fs'
import { posix as path } from 'node:path'
import { parseConfigJson } from '../config-json.js'
import { resolveSafePath, visibleFile } from '../repo-files.js'
import { canResolveFile, type RepoIndex } from '../repo-index.js'
import type { ImportSite } from './extract.js'
import { ancestors, indexedFile, readIndexed, register, type Target } from './paths.js'

interface Config {
  base?: string
  paths?: Map<string, string[]>
  pathsDir?: string
  files?: string[]
  include?: string[]
  exclude?: string[]
  references?: string[]
}

function readJson(index: RepoIndex, file: string) {
  return parseConfigJson(readIndexed(index, file))
}

function matchKey(patterns: string[], spec: string) {
  if (patterns.includes(spec)) return { key: spec, wildcard: '' }
  let best: { key: string; wildcard: string } | undefined
  for (const key of patterns) {
    if (!key.includes('*')) continue
    const [prefix, suffix] = key.split('*')
    if (!spec.startsWith(prefix) || !spec.endsWith(suffix) || spec.length < prefix.length + suffix.length) continue
    if (!best || key.indexOf('*') > best.key.indexOf('*')) {
      best = { key, wildcard: spec.slice(prefix.length, spec.length - suffix.length) }
    }
  }
  return best
}

function entryStrings(value: unknown, kind: ImportSite['kind']): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(v => entryStrings(v, kind))
  if (!value || typeof value !== 'object') return []
  const conditions = ['source', kind === 'require' ? 'require' : 'import', 'default']
  if (kind === 'type_import') conditions.unshift('types')
  return conditions.flatMap(key => entryStrings(value[key], kind))
}

function configResolver(has: (file: string) => boolean, read: (file: string) => ReturnType<typeof parseConfigJson>) {
  const configs = new Map<string, Config>()
  function configFor(file: string, depth = 0): Config {
    if (configs.has(file)) return configs.get(file)!
    const data = read(file)
    const dir = path.dirname(file)
    const config: Config = {}
    configs.set(file, config)
    if (depth < 20) {
      const parents = Array.isArray(data?.extends) ? data.extends : [data?.extends]
      // Later bases override earlier options. A paths table replaces the whole table.
      for (const parent of parents) {
        if (typeof parent !== 'string' || !/^\.{1,2}\//.test(parent)) continue
        const ref = path.join(dir, parent)
        const target = ref.endsWith('.json') ? ref : ref + '.json'
        if (has(target)) Object.assign(config, configFor(target, depth + 1))
      }
    }
    // Patterns inherited via extends are relative to the config that declared them.
    // Project references, unlike compiler options, are never inherited.
    for (const key of ['files', 'include', 'exclude'] as const) {
      if (Array.isArray(data?.[key])) config[key] = data[key]
        .filter((v: unknown) => typeof v === 'string' && !path.isAbsolute(v))
        .map((v: string) => path.join(dir, v))
    }
    config.references = []
    if (Array.isArray(data?.references)) {
      for (const ref of data.references) {
        if (typeof ref?.path !== 'string' || path.isAbsolute(ref.path)) continue
        const target = path.join(dir, ref.path)
        const file = target.endsWith('.json') ? target : path.join(target, 'tsconfig.json')
        if (has(file)) config.references.push(file)
      }
    }
    const options = data?.compilerOptions
    if (typeof options?.baseUrl === 'string' && !path.isAbsolute(options.baseUrl)) config.base = path.join(dir, options.baseUrl)
    if (options?.paths && typeof options.paths === 'object') {
      config.pathsDir = dir
      config.paths = new Map()
      for (const [key, values] of Object.entries(options.paths)) {
        if (!Array.isArray(values)) continue
        config.paths.set(key, values.filter(v => typeof v === 'string' && !path.isAbsolute(v)))
      }
    }
    return config
  }
  const bySource = new Map<string, Config | undefined>()
  function sourceConfig(source: string) {
    if (bySource.has(source)) return bySource.get(source)
    const seen = new Set<string>()
    const matches: { rank: number; config: Config }[] = []
    const matchesPattern = (pattern: string) => {
      if (!pattern || pattern.startsWith('../')) return false
      if (pattern === '.' || pattern === './') return true
      if (!/[*?]/.test(pattern)) return source === pattern || source.startsWith(pattern.replace(/\/$/, '') + '/')
      // Old Node 22 builds don't expose matchesGlob. An unsupported pattern
      // must not break the rest of the repository scan.
      try { return path.matchesGlob?.(source, pattern) ?? false } catch { return false }
    }
    function visit(file: string, depth: number) {
      if (seen.has(file) || depth > 20) return
      seen.add(file)
      const config = configFor(file)
      const dir = path.dirname(file)
      const explicit = config.files?.includes(source)
      const included = config.include?.some(matchesPattern)
        ?? (!config.files && (dir === '.' || source.startsWith(dir + '/')))
      if (explicit || (included && !config.exclude?.some(matchesPattern))) {
        matches.push({ rank: explicit ? 3 : config.include ? 2 : 1, config })
      }
      for (const child of config.references || []) visit(child, depth + 1)
    }
    for (const dir of ancestors(source)) {
      const file = ['tsconfig.json', 'jsconfig.json'].map(n => path.join(dir, n)).find(n => has(n))
      if (!file) continue
      // A standalone config also governs its transitively imported sources.
      const nearest = configFor(file)
      if (!nearest.references?.length) {
        bySource.set(source, nearest)
        return nearest
      }
      visit(file, 0)
      break
    }
    matches.sort((a, b) => b.rank - a.rank)
    // An ambiguous match must not depend on the order of references.
    const selected = matches[0]?.rank === matches[1]?.rank ? undefined : matches[0]?.config
    bySource.set(source, selected)
    return selected
  }

  return sourceConfig
}

function configuredTarget<T>(config: Config | undefined, spec: string, candidate: (base: string) => T | undefined) {
  if (config) {
    const { paths, base } = config
    if (paths) {
      const match = matchKey([...paths.keys()], spec)
      if (match) {
        for (const pattern of paths.get(match.key)!) {
          // baseUrl may come from another base config or be overridden by the child.
          const result = candidate(path.join(base ?? config.pathsDir!, pattern.replace('*', () => match.wildcard)))
          if (result) return result
        }
      }
    }
    if (base) {
      const result = candidate(path.join(base, spec))
      if (result) return result
    }
  }
}

export function javascriptResolver(index: RepoIndex) {
  const sourceConfig = configResolver(file => index.files.has(file), file => readJson(index, file))
  const packages = new Map<string, { dir: string; data: Record<string, unknown> } | null>()
  for (const file of index.manifests) {
    if (path.basename(file) !== 'package.json') continue
    const data = readJson(index, file)
    if (typeof data?.name === 'string') register(packages, data.name, { dir: path.dirname(file), data })
  }

  const candidate = (base: string) => javascriptCandidate(base, file => indexedFile(index, file), dir => index.directories.has(dir))

  return (file: string, { spec, kind }: ImportSite): Target | undefined => {
    if (spec.startsWith('.') && /^\.{1,2}(?:\/|$)/.test(spec)) return candidate(path.join(path.dirname(file), spec))
    if (path.isAbsolute(spec) || spec.includes('\\') || spec.startsWith('node:')) return
    const configured = configuredTarget(sourceConfig(file), spec, candidate)
    if (configured) return configured
    const parts = spec.split('/')
    const name = parts.splice(0, spec.startsWith('@') ? 2 : 1).join('/')
    const pkg = packages.get(name)
    if (!pkg || parts.includes('..')) return
    const { data, dir } = pkg
    const sub = parts.join('/')
    let targets: string[] = []
    if (data.exports !== undefined) {
      const exports = data.exports
      if (exports && typeof exports === 'object' && Object.keys(exports).some(k => k.startsWith('.'))) {
        const match = matchKey(Object.keys(exports), sub ? './' + sub : '.')
        if (!match) return
        targets = entryStrings(exports[match.key], kind).map(t => t.replace('*', () => match.wildcard))
      } else if (!sub) targets = entryStrings(exports, kind)
      if (!targets.length) return
    } else if (sub) {
      targets = [sub, 'src/' + sub]
    } else {
      targets = entryStrings([data.source, data.module, data.main], kind)
      if (!targets.length) targets = ['index', 'src/index']
    }
    for (const raw of targets) {
      if (path.isAbsolute(raw) || raw.split('/').includes('..')) continue
      const result = candidate(path.join(dir, raw))
      if (result) return result
    }
    // A published entry may only exist after compilation. Keep this a package-level fact.
    if (!sub || data.exports !== undefined) return { path: dir, target: 'package' }
  }
}

function javascriptCandidate<T>(base: string, find: (file: string) => T | undefined, directory: (dir: string) => boolean): T | undefined {
  const exact = find(base)
  if (exact) return exact
  const ext = path.extname(base)
  const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte']
  const swaps: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }
  for (const replacement of swaps[ext] || []) {
    const found = find(base.slice(0, -ext.length) + replacement)
    if (found) return found
  }
  for (const suffix of extensions) {
    const found = find(base + suffix)
    if (found) return found
  }
  if (directory(base)) {
    for (const suffix of extensions) {
      const found = find(path.join(base, 'index' + suffix))
      if (found) return found
    }
  }
}

// A fresh resolver per checkpoint observes config edits, new candidates and
// changed extension priority without indexing unrelated workspace files.
export function javascriptPaths(rootDir: string) {
  const seen = new Map<string, string | null>()
  const files = new Map<string, string | undefined>()
  function lookup(file: string) {
    if (!files.has(file)) files.set(file, visibleFile(rootDir, file))
    return files.get(file)
  }
  const sourceConfig = configResolver(file => Boolean(lookup(file)), file => {
    if (!canResolveFile(file)) return
    const full = lookup(file)
    try { return full && parseConfigJson(fs.readFileSync(full, 'utf8')) } catch { return }
  })
  function stat(file: string) {
    const full = resolveSafePath(rootDir, file)
    try { return full ? fs.lstatSync(full, { throwIfNoEntry: false }) : undefined } catch { return }
  }
  const directory = (dir: string) => Boolean(stat(dir)?.isDirectory())
  return (from: string, spec: string) => {
    const key = JSON.stringify([from, spec])
    if (seen.has(key)) return seen.get(key)!
    let candidate: string | undefined
    if (/^\.{1,2}\//.test(spec)) {
      candidate = javascriptCandidate(path.join(path.dirname(from), spec),
        file => stat(file)?.isFile() ? file : undefined, directory)
    } else if (/^[@~]\//.test(spec) && !spec.includes('\\') && !path.isAbsolute(from)) {
      candidate = configuredTarget(sourceConfig(from), spec, base =>
        javascriptCandidate(base, file => lookup(file) && canResolveFile(file) ? file : undefined, directory))
    }
    const result = candidate && resolveSafePath(rootDir, candidate) ? candidate : null
    seen.set(key, result)
    return result
  }
}
