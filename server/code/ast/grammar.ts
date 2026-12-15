import path from 'node:path'
import { createRequire } from 'node:module'
import { Parser, Language } from 'web-tree-sitter'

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
  '.scss': 'scss',
  '.svelte': 'svelte',
  '.sql': 'sql',
  '.xml': 'xml',
  '.dockerfile': 'dockerfile',
  '.json': 'json',
  '.jsonc': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
}

const standalone = new Set(['typescript', 'tsx', 'javascript', 'css', 'lua', 'bash', 'yaml', 'svelte', 'scss', 'sql', 'xml', 'dockerfile'])

await Parser.init()

const langCache = new Map<string, Language | null>()
const loadingPromises = new Map<string, Promise<Language | null>>()

async function loadGrammar(grammar: string): Promise<Language | null> {
  if (langCache.has(grammar)) return langCache.get(grammar) ?? null
  if (loadingPromises.has(grammar)) return loadingPromises.get(grammar)!

  const p = Promise.resolve().then(async () => {
    const file = `tree-sitter-${grammar}.wasm`
    const wasmFile = standalone.has(grammar)
      ? require.resolve(`@lumis-sh/wasm-${grammar}/${file}`)
      : path.join(WASMS_DIR, file)
    return Language.load(wasmFile)
  }).catch(() => null).then(lang => {
    langCache.set(grammar, lang)
    loadingPromises.delete(grammar)
    return lang
  })
  loadingPromises.set(grammar, p)
  return p
}

// Load frequently used grammars before synchronous callers inspect a file.
await Promise.all(
  ['typescript', 'tsx', 'javascript', 'go', 'python', 'rust', 'java', 'kotlin'].map((g) => loadGrammar(g)),
)

export function detectGrammarForPath(relPath = '') {
  const lower = String(relPath || '').toLowerCase()
  if (/^(?:dockerfile|containerfile)(?:\..+)?$/.test(path.basename(lower))) return 'dockerfile'
  const ext = path.extname(lower)
  return EXT_TO_GRAMMAR[ext] || null
}

export async function warmAstForPath(relPath = '') {
  const grammar = detectGrammarForPath(relPath)
  if (!grammar) return
  if (['html', 'vue', 'svelte'].includes(grammar)) {
    await Promise.all([grammar, 'css', 'scss'].map(loadGrammar))
  } else await loadGrammar(grammar)
}

export function getLoadedGrammar(grammar: string | null): Language | null {
  return grammar ? langCache.get(grammar) ?? null : null
}
