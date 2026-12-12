import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import Parser from 'web-tree-sitter'

const require = createRequire(import.meta.url)
const WASMS_DIR = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out')

const EXT_TO_GRAMMAR = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.go': 'go',
  '.py': 'python',
  '.pyi': 'python',
  '.pyw': 'python',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.hxx': 'cpp',
  '.cs': 'c_sharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
  '.scala': 'scala',
  '.sc': 'scala',
  '.dart': 'dart',
  '.lua': 'lua',
  '.zig': 'zig',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.ml': 'ocaml',
  '.mli': 'ocaml',
  '.sol': 'solidity',
  '.vue': 'vue',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'css',
  '.json': 'json',
  '.jsonc': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
}

await Parser.init()

const langCache = new Map<string, Parser.Language | null>()
const loadingPromises = new Map<string, Promise<Parser.Language | null>>()

async function loadGrammar(grammar: string): Promise<Parser.Language | null> {
  if (langCache.has(grammar)) return langCache.get(grammar) ?? null
  if (loadingPromises.has(grammar)) return loadingPromises.get(grammar)!

  const wasmFile = path.join(WASMS_DIR, `tree-sitter-${grammar}.wasm`)
  if (!fs.existsSync(wasmFile)) {
    langCache.set(grammar, null)
    return null
  }

  const p = Parser.Language.load(wasmFile)
    .then((lang) => {
      langCache.set(grammar, lang)
      loadingPromises.delete(grammar)
      return lang
    })
    .catch(() => {
      langCache.set(grammar, null)
      loadingPromises.delete(grammar)
      return null
    })
  loadingPromises.set(grammar, p)
  return p
}

// Preload core programming languages (~25ms total) so synchronous callers & tests work out of the box
await Promise.all(
  ['typescript', 'tsx', 'javascript', 'go', 'python', 'rust', 'java', 'kotlin'].map((g) => loadGrammar(g)),
)

export function detectGrammarForPath(relPath = '') {
  const lower = String(relPath || '').toLowerCase()
  const ext = path.extname(lower)
  return EXT_TO_GRAMMAR[ext] || null
}

export async function warmAstForPath(relPath = '') {
  const grammar = detectGrammarForPath(relPath)
  if (grammar) await loadGrammar(grammar)
}

export function getLoadedGrammar(grammar: string | null): Parser.Language | null {
  return grammar ? langCache.get(grammar) ?? null : null
}
