import { posix as path } from 'node:path'
import type { FileOutlineSymbol, RepoFactPage } from '../../shared/api.js'
import type { RepoIndex } from './repo-index.js'

export function repositoryFacts(files: RepoIndex['files'], outlines: Map<string, FileOutlineSymbol[]>) {
  const counts = new Map<string, number>()
  for (const [file, meta] of files) {
    if (!meta.language) continue
    const name = path.extname(file).toLowerCase()
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  const extensions = Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

  function factPage(search = '', page = 0): RepoFactPage {
    const limit = 8, start = page * limit
    const result: RepoFactPage = { limit, total: 0, items: [] }
    const query = search.trim().toLowerCase()
    for (const [file, symbols] of outlines) {
      const hit = file.toLowerCase().includes(query)
      for (const item of symbols) {
        if (!hit && !item.name.toLowerCase().includes(query)) continue
        if (result.total++ >= start && result.items.length < limit) {
          result.items.push({ section: 'symbols', file, ...item })
        }
      }
    }
    return result
  }
  return { extensions, factPage }
}
