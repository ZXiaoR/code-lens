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
  scss: 'css',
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
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return EXT_TO_LANG[ext] || null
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
    trimmed.startsWith('*') ||
    trimmed.startsWith('*/')
  ) {
    return `<span class="hljs-comment">${escapeHtml(raw)}</span>`
  }

  let html: string
  if (language) {
    try {
      html = hljs.highlight(raw, { language, ignoreIllegals: true }).value
    } catch {
      html = escapeHtml(raw)
    }
  } else {
    html = escapeHtml(raw)
  }

  if (/\b(import|export|require|from)\b/.test(raw)) {
    html = html.replace(
      /<span class="hljs-string">(['"`])((?:\.\.?\/|@\/|~\/)[^'"`]+)\1<\/span>/g,
      (_m, quote: string, spec: string) =>
        `<span class="import-link" data-spec="${spec}" title="点击跳转到 ${spec}">${quote}${spec}${quote}</span>`,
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
