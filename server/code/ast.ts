import type { AstAnalysis } from './types.js'
import crypto from 'node:crypto'
import { Parser, type Language, type Node, type Tree } from 'web-tree-sitter'
import { detectGrammarForPath, getLoadedGrammar } from './ast/grammar.js'
import { includeEmbedded } from './ast/embedded.js'
import { markup } from './ast/documents.js'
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

function parseFile(content: string, grammar: string): AstAnalysis | null {
  const lang = getLoadedGrammar(grammar)
  if (!lang) return null
  // Dockerfile's final instruction is newline terminated in the grammar.
  // Keep line numbers and source slices tied to the original content.
  const input = grammar === 'dockerfile' && !content.endsWith('\n') ? content + '\n' : content
  return withSyntaxTree(input, lang, root => {
    const lines = content.split('\n')
    const result: AstAnalysis = {
      hasAst: true, hasErrors: root.hasError,
      foldRanges: extractFoldRangesFromTree(root),
      outline: extractOutlineFromTree(root, 'reader', grammar),
      rawAtoms: extractRawAtomsFromTree(root, lines, grammar),
      context: extractContextMetadata(root, grammar),
    }
    if (markup.has(grammar)) includeEmbedded(root, result, parseFile)
    // Error recovery can synthesize zero-width nodes. Never expose a gap,
    // overlapping cards or a synthetic line to the reader or analysis.
    const atoms = result.rawAtoms!
    if (atoms.at(-1)?.endLine !== lines.length || atoms.some((atom, i) =>
      atom.startLine !== (i ? atoms[i - 1].endLine + 1 : 1) || atom.endLine < atom.startLine)) return null
    return result
  })
}

export function analyzeSourceAstSync(content: string, relPath = 'file.ts'): AstAnalysis {
  const grammar = detectGrammarForPath(relPath)
  if (!grammar) {
    return {
      hasAst: false, hasErrors: false,
      foldRanges: computeIndentFoldRanges(content.split('\n')),
      outline: [], rawAtoms: null,
    }
  }

  const hash = crypto.createHash('sha1').update(grammar).update('\0').update(content).digest('hex')
  const cached = astAnalysisCache.get(hash)
  if (cached) {
    astAnalysisCache.delete(hash)
    astAnalysisCache.set(hash, cached)
    return cached
  }

  const result = parseFile(content, grammar)
  if (!result) return {
    hasAst: false, hasErrors: false,
    foldRanges: computeIndentFoldRanges(content.split('\n')),
    outline: [], rawAtoms: null,
  }
  // A synchronous read before warm-up must not poison later parses.
  if (result.hasErrors && markup.has(grammar)) return result
  if (astAnalysisCache.size >= AST_CACHE_MAX) {
    const oldestKey = astAnalysisCache.keys().next().value
    if (oldestKey) astAnalysisCache.delete(oldestKey)
  }
  astAnalysisCache.set(hash, result)
  return result
}

function withSyntaxTree<T>(content: string, lang: Language, extract: (root: Node) => T): T | null {
  const parser = new Parser()
  let tree: Tree | null = null
  try {
    parser.setLanguage(lang)
    tree = parser.parse(content)
    return tree ? extract(tree.rootNode) : null
  } catch {
    return null
  } finally {
    tree?.delete()
    parser.delete()
  }
}
