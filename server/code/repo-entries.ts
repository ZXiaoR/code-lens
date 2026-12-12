import { posix as path } from 'node:path'
import type { GoEntry } from './references/extract.js'
import type { FileReference } from './references/graph.js'
import type { RepoIndex } from './repo-index.js'

// Resolve relative to the manifest. Never rewrite a directory above the package,
// and never choose between equally plausible source files by extension order.
export function resolveManifestEntry(index: RepoIndex, dir: string, raw: string, command = false): string | undefined {
  const target = raw.trim().replaceAll('\\', '/')
  if (!target || target.includes('*') || target.split('/').includes('..') || path.isAbsolute(target)) return
  const relative = path.normalize(target)
  const local = (file: string) => {
    const meta = index.files.get(file)
    return meta?.packageDir === dir && meta.language && meta.size !== null
  }

  const paths = [relative]
  const [output, ...rest] = relative.split('/')
  if (/^(dist|build|lib|out)$/.test(output) && rest.length) {
    paths.push(path.join('src', ...rest))
    // Keep the entire source hierarchy first. Only peel off a conventional
    // output wrapper, never search the whole package for a matching basename.
    if (rest.length > 1 && (/^(?:esm|cjs|mjs|umd|bundle)$/.test(rest[0])
      || (command && /^(?:bin|cli)$/.test(rest[0])))) {
      paths.push(path.join('src', ...rest.slice(1)))
    }
  }
  for (const candidate of paths) {
    const file = path.join(dir, candidate)
    if (local(file)) return file
    const stem = file.replace(/\.[cm]?[jt]sx?$/i, '')
    const matches = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.cts', '.cjs']
      .flatMap(ext => [stem + ext, stem + '/index' + ext]).filter(local)
    if (matches.length) return matches.length === 1 ? matches[0] : undefined
  }
}

/** Only accept importable local modules from conventional Python package layouts. */
export function pythonScripts(index: RepoIndex, dir: string, raw: string) {
  const entries = new Map<string, string>()
  let inScripts = false
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) inScripts = /^\s*\[project\.(?:gui-)?scripts\]\s*(?:#.*)?$/.test(line)
    if (!inScripts) continue
    const match = line.match(/^\s*["']?([\w.-]+)["']?\s*=\s*["']([\w.]+):[\w.]+["']/)
    if (!match) continue
    const name = match[2].split('.')
    if (name.some(part => !part)) continue
    const candidates = ['src', '.'].flatMap(base => {
      const stem = path.join(dir, base, ...name)
      return [stem + '.py', path.join(stem, '__init__.py')]
    }).filter(file => index.files.get(file)?.packageDir === dir)
    if (candidates.length === 1) entries.set(candidates[0], match[1])
  }
  return entries
}

export function classifyEntries(index: RepoIndex, sources: string[], executables: Map<string, string>,
  declared: Set<string>, goMains: Map<string, GoEntry>, edges: FileReference[]) {
  const directTargets = new Map<string, Set<string>>()
  for (const { from, to, target, evidence } of edges) {
    if (target !== 'file') continue
    const relevant = executables.has(from) ? evidence.some(site => site.kind !== 'type_import')
      : path.basename(from) === '__init__.py' && evidence.some(site => site.kind === 're_export')
    if (!relevant) continue
    if (!directTargets.has(from)) directTargets.set(from, new Set())
    directTargets.get(from)!.add(to)
  }

  const launchers = new Set(executables.keys())
  const hints = new Map<string, string>()
  const ranks = new Map<string, number>()
  for (const file of sources) {
    const base = path.basename(file)
    let rank = 0
    if (executables.has(file)) rank = 8
    else if (file.endsWith('.go')) {
      const entry = goMains.get(file)
      if (!entry) continue
      launchers.add(file)
      rank = entry === 'listener' ? 7 : entry === 'signal' ? 6 : 5
    } else if (/^(main|cli|bootstrap|__main__)\.[^.]+$/i.test(base) || file.startsWith('bin/')) {
      rank = 5
      if (/^(?:main\.[cm]?[jt]sx?|__main__\.py)$/.test(base)) launchers.add(file)
    } else if (declared.has(file)) rank = 4
    else if (/^(index|app|server|entry|mod|lib)\.[^.]+$/i.test(base)) rank = 3
    else if (base === '__init__.py') {
      const relative = path.relative(index.files.get(file)?.packageDir || '.', file)
      if (/^(?:src\/)?[^/]+\/__init__\.py$/.test(relative)) rank = directTargets.has(file) ? 4 : 2
    }
    if (rank) ranks.set(file, rank)
    if (executables.has(file)) hints.set(file, ('命令 ' + executables.get(file)).trim().slice(0, 40))
    else if (goMains.has(file)) hints.set(file, 'Go 入口')
    else if (base === '__init__.py' && rank) hints.set(file, '包入口')
  }
  return { launchers, hints, directTargets, rank: (file: string) => ranks.get(file) || 0 }
}
