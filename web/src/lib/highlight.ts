import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('go', go)
hljs.registerLanguage('python', python)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('java', java)
hljs.registerLanguage('json', json)
hljs.registerLanguage('yaml', yaml)
hljs.registerLanguage('css', css)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('markdown', markdown)

// Additional grammars share one async chunk, loaded when a file needs it.
export function needsHighlighter(language: string) {
  return !hljs.getLanguage(language)
}

const EXT_TO_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  go: 'go',
  py: 'python',
  rs: 'rust',
  java: 'java',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  css: 'css',
  scss: 'scss',
  htm: 'xml', vue: 'xml', svelte: 'xml',
  pyi: 'python', pyw: 'python', jsonc: 'json',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  cs: 'csharp', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  php: 'php', rb: 'ruby', dart: 'dart', lua: 'lua',
  scala: 'scala', sc: 'scala', ml: 'ocaml', mli: 'ocaml',
  ex: 'elixir', exs: 'elixir', toml: 'ini', dockerfile: 'dockerfile',
  mdx: 'markdown', markdown: 'markdown',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  sql: 'sql',
  md: 'markdown',
}

export function detectLanguage(filePath: string): string | null {
  const name = filePath.split('/').pop() || ''
  if (/^(dockerfile|containerfile)(\..+)?$/i.test(name)) return 'dockerfile'
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return Object.hasOwn(EXT_TO_LANG, ext) ? EXT_TO_LANG[ext] : null
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Highlight one line of source code via highlight.js while preserving
 * clickable relative/alias import paths (`./`, `../`, `@/`).
 */
export function highlightCodeLine(raw: string, language: string | null): string {
  const trimmed = raw.trim()
  if (
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  ) {
    return `<span class="hljs-comment">${escapeHtml(raw)}</span>`
  }

  let html: string
  if (language && hljs.getLanguage(language)) {
    try {
      html = hljs.highlight(raw, { language, ignoreIllegals: true }).value
    } catch {
      html = escapeHtml(raw)
    }
  } else {
    html = escapeHtml(raw)
  }

  if (language === 'javascript' || language === 'typescript') {
    // highlight.js encodes both kinds of quotes. Keep the encoded path in
    // both text and data-spec so the browser decodes it exactly once.
    html = html.replace(
      /(<span class="hljs-(?:keyword|built_in)">(?:from|import|require)<\/span>\s*\(?\s*)<span class="hljs-string">(&#x27;|&quot;|`)((?:\.\.?\/|@\/|~\/)[^<>"`]+?)\2<\/span>/g,
      (_m, prefix: string, quote: string, spec: string) =>
        `${prefix}<span class="import-link" data-spec="${spec}" title="点击跳转到 ${spec}">${quote}${spec}${quote}</span>`,
    )
  }

  return html
}

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  py: 'python',
  rs: 'rust',
  golang: 'go',
  html: 'xml',
  md: 'markdown',
}

export function highlightCodeBlock(code: string, langHint?: string): string {
  const clean = (langHint || '').trim().toLowerCase().split(/\s+/)[0] || ''
  const lang = LANG_ALIASES[clean] || clean
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
    } catch {
      // fall through
    }
  }
  return escapeHtml(code)
}

export interface LineMatchRange {
  startCol: number
  endCol: number
  active: boolean
}

/**
 * Wraps character ranges `[startCol, endCol)` (UTF-16 offsets in raw line) with
 * `<mark class="find-hit">` inside syntax-highlighted HTML without breaking nested tags or entities.
 */
export function applySearchMarksToHtml(html: string, ranges: LineMatchRange[]): string {
  if (!html || ranges.length === 0) return html
  let out = ''
  let rawPos = 0
  let rIdx = 0
  let inMark = false
  let markClass = ''

  let i = 0
  while (i < html.length) {
    while (rIdx < ranges.length && rawPos >= ranges[rIdx].endCol) {
      if (inMark) {
        out += '</mark>'
        inMark = false
      }
      rIdx++
    }

    if (html[i] === '<') {
      const closeTag = html.indexOf('>', i)
      const tagEnd = closeTag === -1 ? html.length : closeTag + 1
      if (inMark) out += '</mark>'
      out += html.slice(i, tagEnd)
      if (inMark) out += `<mark class="${markClass}">`
      i = tagEnd
      continue
    }

    if (!inMark && rIdx < ranges.length && rawPos >= ranges[rIdx].startCol && rawPos < ranges[rIdx].endCol) {
      markClass = ranges[rIdx].active ? 'find-hit is-current' : 'find-hit'
      out += `<mark class="${markClass}">`
      inMark = true
    }

    if (html[i] === '&') {
      const semi = html.indexOf(';', i)
      if (semi !== -1 && semi - i <= 10) {
        out += html.slice(i, semi + 1)
        i = semi + 1
        rawPos += 1
        continue
      }
    }

    out += html[i]
    i += 1
    rawPos += 1
  }

  if (inMark) out += '</mark>'
  return out
}
