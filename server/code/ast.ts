import type { AstAnalysis } from './types.js'
import crypto from 'node:crypto'
import Parser from 'web-tree-sitter'
import { detectGrammarForPath, getLoadedGrammar } from './ast/grammar.js'
import { computeIndentFoldRanges, extractFoldRangesFromTree } from './ast/fold-ranges.js'
import { extractOutlineFromTree } from './ast/outline.js'
import { extractRawAtomsFromTree } from './ast/atoms.js'
import { extractContextMetadata } from './ast/context.js'

// Preserve the existing entry API; extraction passes do not depend on it.
export { detectGrammarForPath, warmAstForPath } from './ast/grammar.js'
export { computeIndentFoldRanges } from './ast/fold-ranges.js'

// Small bounded LRU cache so `/api/file` and `/api/analyze*` reuse the exact same AST parse in 0ms
const AST_CACHE_MAX = 48
const astAnalysisCache = new Map<string, AstAnalysis>()

export function analyzeSourceAstSync(content: string, relPath = 'file.ts'): AstAnalysis {
  const grammar = detectGrammarForPath(relPath)
  const lang = getLoadedGrammar(grammar)
  const lines = content.split('\n')

  const hash = crypto.createHash('sha1').update(grammar || 'plain').update('\0').update(content).digest('hex')
  const cached = astAnalysisCache.get(hash)
  if (cached) {
    astAnalysisCache.delete(hash)
    astAnalysisCache.set(hash, cached)
    return cached
  }

  let result
  if (!lang) {
    result = {
      hasAst: false,
      foldRanges: computeIndentFoldRanges(lines),
      outline: [],
      rawAtoms: null,
    }
  } else {
    const parser = new Parser()
    parser.setLanguage(lang)
    // web-tree-sitter default buffer size handles large files, pass explicit bufferSize for 250KB+ files
    const tree = parser.parse(content, undefined, {
      bufferSize: Math.max(32768, Math.min(1024 * 1024, content.length * 2)),
    } as Parser.Options & { bufferSize: number })
    try {
      result = {
        hasAst: true,
        foldRanges: extractFoldRangesFromTree(tree.rootNode),
        outline: extractOutlineFromTree(tree.rootNode),
        rawAtoms: extractRawAtomsFromTree(tree.rootNode, lines),
        context: extractContextMetadata(tree.rootNode),
      }
    } finally {
      tree.delete()
      parser.delete()
    }
  }

  if (astAnalysisCache.size >= AST_CACHE_MAX) {
    const oldestKey = astAnalysisCache.keys().next().value
    if (oldestKey) astAnalysisCache.delete(oldestKey)
  }
  astAnalysisCache.set(hash, result)
  return result
}
