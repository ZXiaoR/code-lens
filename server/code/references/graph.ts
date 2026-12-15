import crypto from 'node:crypto'
import { posix as path } from 'node:path'
import type { FileOutlineSymbol } from '../../../shared/api.js'
import { MAX_SOURCE_BYTES, type RepoIndex } from '../repo-index.js'
import { extractImports, type ImportSite } from './extract.js'
import { javascriptResolver } from './javascript.js'
import { goResolver, pythonResolver, rustResolver } from './packages.js'
import { indexedFile, readIndexed, register, type Target } from './paths.js'

const importLanguages = new Set(['javascript', 'typescript', 'vue', 'svelte', 'python', 'go', 'rust', 'java', 'kotlin'])

// Resolve imports for traversal without retaining an edge list or unmatched sites.
export function scanReferences(index: RepoIndex, entries: Iterable<string>,
  onImport?: (from: string, site: ImportSite, result: Target | undefined) => void) {
  const fingerprint = crypto.createHash('sha256').update('references-v2').update(index.fingerprint)
  const jvmNames = new Map<string, string | null>()
  const pending = new Map<string, ImportSite[]>()
  const scan = { scanned: 0, tests: index.testCount, unsupported: 0, oversized: 0, unreadable: 0 }

  const outlines = new Map<string, FileOutlineSymbol[]>()
  const sources = new Set<string>()
  function scanFile(from: string) {
    const file = index.files.get(from)
    if (!file?.language || sources.has(from) || from.endsWith('_test.go')) return
    sources.add(from)
    if (file.test) scan.tests--
    if (file.size !== null && file.size > MAX_SOURCE_BYTES) { scan.oversized++; return }
    const content = readIndexed(index, from)
    if (content === undefined) { scan.unreadable++; return }
    fingerprint.update(JSON.stringify([from, content]))
    // All non-test sources are already indexed. Only follow imports when
    // they can bring in skipped sources or a caller needs the import sites.
    const supportsImports = importLanguages.has(file.language)
    const declarations = supportsImports && (scan.tests || onImport) ? new Set<string>() : undefined
    let imports: ImportSite[]
    try {
      const symbols: FileOutlineSymbol[] = []
      imports = extractImports(from, content, symbols, declarations)
      if (symbols.length) outlines.set(from, symbols)
    } catch {
      scan.unreadable++
      return
    }
    if (declarations) for (const name of declarations) {
      if (jvmNames.get(name) !== from) register(jvmNames, name, from)
    }
    if (imports.length) pending.set(from, imports)
    if (supportsImports) scan.scanned++
    else scan.unsupported++
  }

  // Newly reached sources append to pending during traversal. Only the
  // declaration pass may have inspected a skipped JVM source earlier.
  for (const from of index.sources) scanFile(from)
  for (const entry of entries) scanFile(entry)

  const finish = () => ({ sources, scan, outlines, fingerprint: fingerprint.digest('hex') })
  if (!pending.size || (!scan.tests && !onImport)) return finish()

  const javascript = javascriptResolver(index)
  const python = pythonResolver(index)
  const goPackages = new Map<string, string[]>()
  for (const [file, meta] of index.files) {
    if (meta.language !== 'go' || file.endsWith('_test.go')) continue
    const dir = path.dirname(file)
    if (!goPackages.has(dir)) goPackages.set(dir, [])
    goPackages.get(dir)!.push(file)
  }
  const go = goResolver(index, new Set(goPackages.keys()))
  const rust = rustResolver(index)

  let candidatesIndexed = false
  function jvm(spec: string) {
    if (spec.endsWith('.*')) return
    if (!candidatesIndexed && scan.tests) {
      candidatesIndexed = true
      for (const [file, meta] of index.files) {
        if (!meta.test || sources.has(file) || (meta.language !== 'java' && meta.language !== 'kotlin') ||
          meta.size === null || meta.size > MAX_SOURCE_BYTES) continue
        const content = readIndexed(index, file)
        if (content === undefined) continue
        const declarations = new Set<string>()
        try { extractImports(file, content, null, declarations) } catch { continue }
        for (const name of declarations) register(jvmNames, name, file)
      }
    }
    while (spec.includes('.')) {
      if (jvmNames.has(spec)) {
        const file = jvmNames.get(spec)
        return file ? indexedFile(index, file) : undefined
      }
      spec = spec.slice(0, spec.lastIndexOf('.'))
    }
  }

  for (const [from, imports] of pending) {
    const file = index.files.get(from)!
    for (const site of imports) {
      const result = file.language === 'go' ? go(site.spec)
        : file.language === 'python' ? python(from, site)
        : file.language === 'rust' ? rust(from, site)
        : file.language === 'java' || file.language === 'kotlin' ? jvm(site.spec)
        : javascript(from, site)
      if (from === result?.path) continue
      onImport?.(from, site, result)
      if (!result) continue
      if (result.target === 'file') scanFile(result.path)
      else if (file.language === 'go') {
        for (const member of goPackages.get(result.path) || []) scanFile(member)
        goPackages.delete(result.path)
      }
    }
  }
  return finish()
}
