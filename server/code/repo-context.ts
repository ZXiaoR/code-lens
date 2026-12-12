import fs from 'node:fs'
import path from 'node:path'
import { blockText, implementationBlocks, words } from './repo-symbols.js'
import { auxiliaryFile, type FileReference } from './references/graph.js'
import type { RepoStaticModule } from '../../shared/api.js'

/** Keep useful sections even when badges/installation occupy the README head. */
export function selectReadmeContext(readme: string, budget = 6000): string {
  const sections = readme.split(/(?=^#{1,4}\s)/m)
  const ranked = sections.map((text, index) => ({ text, index, score:
    index === 0 ? 2 : /overview|about|features?|usage|quick.?start|architecture|介绍|简介|功能|用法|使用|架构/i.test(text.split('\n')[0]) ? 3 : 0,
  })).sort((a, b) => b.score - a.score || a.index - b.index)
  const picked: typeof ranked = []
  let remaining = budget
  for (const section of ranked) {
    if (remaining < 100) break
    const text = section.text.slice(0, Math.min(1800, remaining))
    picked.push({ ...section, text })
    remaining -= text.length + 2
  }
  return picked.sort((a, b) => a.index - b.index).map(s => s.text).join('\n\n').slice(0, budget)
}

export interface ModuleExcerpt {
  modulePath: string
  file: string
  lines: { id: string; line: number; text: string }[]
}

interface Candidate {
  file: string
  score: number
}

// Use the same module ownership as the diagram. Follow intra-module re-exports
// via their resolved targets, including through nested barrels, without walking cycles.
export function evidenceCandidates(edges: FileReference[], owner: (file: string) => string) {
  const exported = new Set<string>()
  const consumers = new Map<string, Set<string>>()
  const cross = new Map<string, number>()
  for (const { from, to, target, evidence } of edges) {
    if (target !== 'file') continue
    const dest = owner(to)
    if (dest === owner(from)) {
      if (evidence.some(e => e.kind === 're_export')) exported.add(to)
      continue
    }
    if (auxiliaryFile(from)) continue
    const names = consumers.get(dest) || new Set<string>()
    for (const site of evidence) for (const name of site.symbols || []) names.add(name)
    consumers.set(dest, names)
    cross.set(from, (cross.get(from) || 0) + 1)
  }
  return { exported, consumers, cross, preferred: new Set<string>(), files: new Map<string, Candidate[]>() }
}

export function collectRepoContext(rootDir: string, modules: RepoStaticModule[], files: Set<string>,
  candidates?: ReturnType<typeof evidenceCandidates>, scope: 'overview' | 'module' = 'overview'): ModuleExcerpt[] {
  const detailed = scope === 'module'
  const root = fs.realpathSync(rootDir)
  const excerpts: ModuleExcerpt[] = []
  for (const mod of modules) {
    const terms = new Set(words(mod.name + ' ' + mod.role))
    const moduleTerms = new Set(words(mod.name))
    const imported = candidates?.consumers.get(mod.path) || new Set<string>()
    const ranked = (candidates?.files.get(mod.path) || mod.keyFiles.map(file => ({ file, score: 0 }))).map(({ file, score }) => {
      const base = path.basename(file, path.extname(file))
      const relevance = words(base).filter(t => terms.has(t) && t.length >= 4).length
      const entry = mod.keyFiles.includes(file) && /^(?:main|server|app|__main__)$/.test(base)
      const weight = score + Math.min(6, relevance * 3.5)
        + (words(base).some(t => moduleTerms.has(t)) ? 4 : 0) + (entry ? 8 : 0)
        + (candidates?.exported.has(file) ? 2 : 0) + Math.min(3, candidates?.cross.get(file) || 0)
        - (auxiliaryFile(file) ? 12 : /(?:^|\/)(?:utils?|helpers?)\//i.test(file) ? 4 : 0) - (/^(?:index|mod|lib|__init__)$/.test(base) ? 3 : 0)
      return { file, weight }
    }).sort((a, b) => b.weight - a.weight)
    const shortlist = new Set([...ranked.slice(0, 8).map(c => c.file), ...mod.keyFiles])
    const choices: { file: string; weight: number; blocks: { line: number; text: string }[] }[] = []
    for (const { file, weight } of ranked) {
      if (!shortlist.has(file) || !files.has(file)) continue
      try {
        const full = path.resolve(root, file)
        if (!full.startsWith(root + path.sep) || fs.realpathSync(full) !== full) continue
        const stat = fs.lstatSync(full)
        if (!stat.isFile() || stat.size > 160 * 1024) continue
        const content = fs.readFileSync(full, 'utf8')
        const declarations = implementationBlocks(file, content, terms, imported)
          .sort((a, b) => b.score - a.score || a.line - b.line)
        if (!declarations.length) continue
        const lines = content.split('\n')
        const blocks: { line: number; text: string }[] = []
        // Let the module guide keep branches that would disappear between
        // the signature and return value in the shorter overview excerpts.
        let budget = detailed ? 2600 : 1500
        const firstLimit = detailed ? 2100 : 950
        for (const declaration of declarations) {
          if (blocks.length === 2 || budget < 250) break
          if (blocks.some(b => b.line === declaration.line)) continue
          const text = blockText(lines, declaration, Math.min(budget, declarations.length > 1 ? firstLimit : budget))
          if (!text) continue
          blocks.push({ line: declaration.line, text })
          budget -= text.length
        }
        if (blocks.length) choices.push({ file, blocks, weight: weight + declarations[0].score })
      } catch { /* A missing or unparseable candidate cannot supply a jump target. */ }
    }
    choices.sort((a, b) => Number(candidates?.preferred.has(b.file) ?? false)
      - Number(candidates?.preferred.has(a.file) ?? false) || b.weight - a.weight)
    for (const choice of choices.slice(0, detailed ? 5 : 2)) {
      const lines = choice.blocks.map(block => ({ ...block, id: `S${excerpts.length + 1}L${block.line}` }))
      excerpts.push({ modulePath: mod.path, file: choice.file, lines })
    }
  }
  return excerpts
}
