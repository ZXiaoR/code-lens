import fs from 'node:fs'
import path from 'node:path'
import { analyzeSourceAstSync } from '../ast.js'
import { buildRepoIndex } from '../repo-index.js'
import { resolveSafePath } from '../tree.js'
import { javascriptCandidate, javascriptResolver } from './javascript.js'

// Use the same extension ordering as the repository graph without scanning the
// whole repository on each relative import. Aliases require configuration.
export function dependencyPaths(rootDir: string) {
  let configured: ReturnType<typeof javascriptResolver> | undefined
  const seen = new Map<string, string | null>()
  return (from: string, spec: string) => {
    const key = JSON.stringify([from, spec])
    if (seen.has(key)) return seen.get(key)!
    let candidate: string | undefined
    if (/^\.{1,2}\//.test(spec)) {
      const base = path.posix.join(path.posix.dirname(from), spec)
      const stat = (file: string) => {
        const full = resolveSafePath(rootDir, file)
        return full ? fs.lstatSync(full, { throwIfNoEntry: false }) : undefined
      }
      candidate = javascriptCandidate(base, file => stat(file)?.isFile() ? file : undefined,
        dir => Boolean(stat(dir)?.isDirectory()))
    } else if (/^[@~]\//.test(spec)) {
      configured ??= javascriptResolver(buildRepoIndex(rootDir))
      const match = configured(from, { spec, kind: 'import', line: 1 })
      if (match?.target === 'file') candidate = match.path
    }
    const full = candidate && resolveSafePath(rootDir, candidate)
    const result = candidate && full && /\.[cm]?[jt]sx?$/i.test(candidate) &&
      fs.statSync(full).size <= 256 * 1024 ? candidate : null
    seen.set(key, result)
    return result
  }
}

// File navigation may suggest candidates. Model context only follows explicit
// value exports, including aliases. Preserve every hop, even missing targets.
export function dependencyReader(rootDir: string, onRead: (file: string, source: string) => void) {
  const resolve = dependencyPaths(rootDir)
  const resolutions = new Map<string, { from: string; spec: string; target: string | null }>()
  const modules = new Map<string, ReturnType<typeof load>>()
  function load(file: string) {
    const full = resolveSafePath(rootDir, file)
    if (!full || fs.statSync(full).size > 256 * 1024) return
    const source = fs.readFileSync(full, 'utf8')
    onRead(file, source)
    const ast = analyzeSourceAstSync(source, file)
    if (ast.hasErrors || !ast.context?.exports) return
    return { lines: source.split('\n'), definitions: ast.context.definitions,
      exports: new Map(ast.context.exports.map(item => [item.name, item])) }
  }
  function lookup(from: string, spec: string, name: string) {
    const visited = new Set<string>()
    for (let i = 0; i < 16; i++) {
      if (!/^(?:\.{1,2}|@|~)\//.test(spec)) return
      const target = resolve(from, spec)
      resolutions.set(JSON.stringify([from, spec]), { from, spec, target })
      if (!target) return
      const key = JSON.stringify([target, name])
      if (visited.has(key)) return
      visited.add(key)
      if (!modules.has(target)) modules.set(target, load(target))
      const mod = modules.get(target)
      const item = mod?.exports.get(name)
      if (!mod || !item) return
      if (item.spec) {
        from = target
        spec = item.spec
        name = item.local
        continue
      }
      const defs = mod.definitions.filter(def => !def.owner && !def.functionStart &&
        def.name === item.local && def.startLine === item.line)
      if (defs.length !== 1) return
      const def = defs[0]
      return { ...def, path: target, code: mod.lines.slice(def.startLine - 1, def.endLine).join('\n') }
    }
  }
  return { resolutions, lookup }
}
