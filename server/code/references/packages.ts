import { posix as path } from 'node:path'
import type { RepoIndex } from '../repo-index.js'
import type { ImportSite } from './extract.js'
import { ancestors, indexedFile, readIndexed, register, type Target } from './paths.js'

export function goResolver(index: RepoIndex, goDirs: ReadonlySet<string>) {
  const modules = new Map<string, string | null>()
  for (const file of index.manifests) {
    if (path.basename(file) !== 'go.mod') continue
    const name = readIndexed(index, file)?.match(/^\s*module\s+"?([^"\s]+)/m)?.[1]
    if (name) register(modules, name, path.dirname(file))
  }
  return (spec: string): Target | undefined => {
    if (spec.startsWith('.') || spec.split('/').includes('..')) return
    let prefix = spec
    while (prefix) {
      if (modules.has(prefix)) {
        const dir = modules.get(prefix)
        if (!dir) return
        const target = path.join(dir, spec.slice(prefix.length + 1))
        if (!goDirs.has(target)) return
        // A nested go.mod is a separate module, even if its directory happens to match.
        for (let p = target; p !== dir; p = path.dirname(p)) {
          if (p === '.' || index.files.has(path.join(p, 'go.mod'))) return
        }
        return { path: target, target: 'package' }
      }
      if (!prefix.includes('/')) return
      prefix = prefix.slice(0, prefix.lastIndexOf('/'))
    }
  }
}

export function pythonResolver(index: RepoIndex) {
  const roots = new Set(['.', 'src'])
  for (const file of index.manifests) {
    if (path.basename(file) === 'pyproject.toml' && !index.files.get(file)?.test) {
      roots.add(path.dirname(file))
      roots.add(path.join(path.dirname(file), 'src'))
    }
  }
  function resolve(base: string, member?: string): Target | undefined {
    if (member && member !== '*') {
      const child = path.join(base, member)
      const submodule = indexedFile(index, child + '.py') ?? indexedFile(index, path.join(child, '__init__.py'))
      if (submodule) return submodule
    }
    return indexedFile(index, base + '.py') ?? indexedFile(index, path.join(base, '__init__.py'))
  }
  return (file: string, { spec, member }: ImportSite): Target | undefined => {
    const dots = spec.match(/^\.+/)?.[0].length ?? 0
    const name = spec.slice(dots).replaceAll('.', '/')
    if (dots) {
      let dir = path.dirname(file)
      for (let i = 1; i < dots; i++) {
        if (dir === '.') return
        dir = path.dirname(dir)
      }
      return resolve(path.join(dir, name), member)
    }
    for (const dir of ancestors(file)) {
      if (!roots.has(dir) || dir === '.') continue
      const nearby = resolve(path.join(dir, name), member)
      if (nearby) return nearby
    }
    const matches = new Map<string, Target>()
    for (const dir of roots) {
      const result = resolve(path.join(dir, name), member)
      if (result) matches.set(result.path, result)
    }
    if (matches.size === 1) return matches.values().next().value
  }
}

interface Crate {
  root: string
  entry: string
  aliases: Map<string, string>
}

function field(raw: string, key: string): string | undefined {
  return raw.match(new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm'))?.[1]
}

export function rustResolver(index: RepoIndex) {
  const crates = new Map<string, Crate>()
  const names = new Map<string, Crate | null>()
  for (const file of index.manifests) {
    if (path.basename(file) !== 'Cargo.toml') continue
    const raw = readIndexed(index, file)
    if (!raw) continue
    const dir = path.dirname(file)
    const sections = new Map<string, string>()
    for (const section of raw.split(/(?=^\s*\[)/m)) {
      const header = section.match(/^\s*\[([^\]]+)\]/)
      if (header) sections.set(header[1], section.slice(header[0].length).replace(/^\s*#.*$/gm, ''))
    }
    const pkg = sections.get('package')
    if (!pkg) continue
    const lib = sections.get('lib') || ''
    const entry = path.join(dir, field(lib, 'path') || 'src/lib.rs')
    const crate: Crate = { root: path.dirname(entry), entry, aliases: new Map() }
    for (const item of (sections.get('dependencies') || '').matchAll(/^\s*([\w-]+)\s*=\s*\{([^}]*)\}/gm)) {
      const local = field(item[2], 'path')
      if (local) crate.aliases.set(item[1].replaceAll('-', '_'), path.join(dir, local))
    }
    crates.set(dir, crate)
    const name = field(lib, 'name') || field(pkg, 'name')
    if (name) register(names, name.replaceAll('-', '_'), crate)
  }

  function moduleFile(base: string) {
    const flat = indexedFile(index, base + '.rs')
    const nested = indexedFile(index, path.join(base, 'mod.rs'))
    return flat && nested ? undefined : flat ?? nested
  }

  return (file: string, { spec, kind, scope = [] }: ImportSite): Target | undefined => {
    const parts = spec.replace(/^::/, '').split('::')
    const dir = path.dirname(file)
    const owner = [...ancestors(file)].find(d => crates.has(d))
    const current = owner ? crates.get(owner) : undefined
    let base = /^(?:main|lib|mod)\.rs$/.test(path.basename(file)) || file === current?.entry ? dir : file.slice(0, -3)
    base = path.join(base, ...scope)
    if (kind === 'module') return moduleFile(path.join(base, spec))
    const root = current?.root ?? (file.startsWith('src/') ? 'src' : '.')
    if (parts[0] === 'crate') {
      parts.shift()
      base = root
    } else if (parts[0] === 'self') {
      parts.shift()
    } else if (parts[0] === 'super') {
      while (parts[0] === 'super') {
        if (base === root || base === '.') return
        base = path.dirname(base)
        parts.shift()
      }
    } else {
      const alias = current?.aliases.get(parts[0])
      const other = alias ? crates.get(alias) : names.get(parts[0])
      if (other) {
        parts.shift()
        // Cross-crate imports go through the library, including re-exported items.
        return indexedFile(index, other.entry)
      }
      base = root
    }
    if (!parts.length) return
    const exact = moduleFile(path.join(base, ...parts))
    if (exact) return exact
    // The last segment can be a symbol defined in the containing module.
    if (parts.length > 1) return moduleFile(path.join(base, ...parts.slice(0, -1)))
    if (base === root && spec.startsWith('crate::')) {
      return indexedFile(index, current?.entry || path.join(root, 'lib.rs')) ?? indexedFile(index, path.join(root, 'main.rs'))
    }
  }
}
