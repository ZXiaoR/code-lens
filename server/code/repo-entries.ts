import { posix as path } from 'node:path'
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
  const entries = new Set<string>()
  let section = ''
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) section = line.match(/^\s*\[(project\.(?:gui-)?scripts)\]\s*(?:#.*)?$/)?.[1] || ''
    if (!section) continue
    const match = line.match(/^\s*["']?([\w.-]+)["']?\s*=\s*["']([\w.]+):([\w.]+)["']/)
    if (!match) continue
    const name = match[2].split('.')
    if (name.some(part => !part)) continue
    const candidates = ['src', '.'].flatMap(base => {
      const stem = path.join(dir, base, ...name)
      return [stem + '.py', path.join(stem, '__init__.py')]
    }).filter(file => index.files.get(file)?.packageDir === dir)
    if (candidates.length === 1) entries.add(candidates[0])
  }
  return entries
}
