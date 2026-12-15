import type { FileOutlineSymbol, SymbolLink } from '../types'

interface ImportedSymbolRef {
  spec: string
  exportedName: string
}

interface FileSymbolIndex {
  boundLinks?: Map<number, SymbolLink[]>
  localDefs: Map<string, number>
  outline: FileOutlineSymbol[]
  importedDefs: Map<string, ImportedSymbolRef>
  goPackages: Map<string, string>
  goImportLines: Set<number>
  linkRegex: RegExp | null
  goQualRegex: RegExp | null
}

const CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'case', 'catch', 'else', 'try', 'do', 'return',
  'throw', 'new', 'delete', 'typeof', 'void', 'yield', 'await', 'import', 'export',
])

const OUTLINE_PATTERNS: Array<{ re: RegExp; kind: FileOutlineSymbol['kind']; method?: boolean }> = [
  { re: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\b/, kind: 'fn' },
  { re: /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/, kind: 'class' },
  { re: /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)\b/, kind: 'type' },
  {
    re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/,
    kind: 'fn',
  },
  // TS/JS class methods with explicit modifiers
  {
    re: /^\s*(?:(?:public|private|protected|static|override|abstract)\s+)+(?:async\s+)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*(?:<|\()/,
    kind: 'fn',
    method: true,
  },
  // TS/JS async or getter/setter methods inside classes/objects
  {
    re: /^\s*(?:async|get|set)\s+([A-Za-z_$][\w$]*)\s*(?:<|\()/,
    kind: 'fn',
    method: true,
  },
  // TS/JS bare class/object methods (`  methodName(a: Foo): Bar {`)
  {
    re: /^(?:\t| {1,6})([A-Za-z_$][\w$]*)\s*(?:<[^>()]+>)?\([^=()]*\)\s*(?::\s*[^{=;]+)?\{\s*$/,
    kind: 'fn',
    method: true,
  },
  // Go functions & receiver methods
  { re: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([]/, kind: 'fn' },
  { re: /^\s*type\s+([A-Za-z_]\w*)\s+struct\b/, kind: 'class' },
  { re: /^\s*type\s+([A-Za-z_]\w*)\s+interface\b/, kind: 'type' },
  // Python functions, methods & classes
  { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'fn' },
  { re: /^\s*class\s+([A-Za-z_]\w*)\b/, kind: 'class' },
  // Rust fn, struct, enum, trait, type
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\b/, kind: 'fn' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum)\s+([A-Za-z_]\w*)\b/, kind: 'class' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:trait|type)\s+([A-Za-z_]\w*)\b/, kind: 'type' },
  // POSIX / Bash shell functions (`name() {`)
  { re: /^\s*([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{/, kind: 'fn' },
]

function isLocalSpec(spec: string): boolean {
  return (
    spec.startsWith('./') ||
    spec.startsWith('../') ||
    spec.startsWith('@/') ||
    spec.startsWith('~/') ||
    /^\.+[A-Za-z_]/.test(spec)
  )
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function parseRustUseTree(prefix: string, body: string, out: Map<string, ImportedSymbolRef>) {
  // Handle grouped `use crate::a::b::{Foo, Bar as Baz, sub::Qux}`
  const braceStart = body.indexOf('{')
  const braceEnd = body.lastIndexOf('}')
  if (braceStart !== -1 && braceEnd > braceStart) {
    const subPrefix = body.slice(0, braceStart).replace(/::$/, '').trim()
    const fullPrefix = subPrefix ? `${prefix}::${subPrefix}` : prefix
    const inner = body.slice(braceStart + 1, braceEnd)
    for (const raw of inner.split(',')) {
      const item = raw.trim()
      if (!item || item === 'self') continue
      parseRustUseTree(fullPrefix, item, out)
    }
    return
  }

  const cleaned = body.trim()
  if (!cleaned || cleaned.endsWith('*')) return
  const aliasM = cleaned.match(/^([\w:]+)\s+as\s+([A-Za-z_]\w*)$/)
  const pathPart = aliasM ? aliasM[1] : cleaned
  const segs = pathPart.split('::').filter(Boolean)
  if (segs.length === 0) return
  const exportedName = segs[segs.length - 1]
  const localName = aliasM ? aliasM[2] : exportedName
  const fullSpec = `${prefix}::${segs.join('::')}`
  out.set(localName, { spec: fullSpec, exportedName })
}

export function extractFileSymbols(
  content: string,
  astOutline?: FileOutlineSymbol[],
  language?: string | null,
  links?: SymbolLink[],
): FileSymbolIndex {
  const lines = content.split('\n')
  const localDefs = new Map<string, number>()
  const outline: FileOutlineSymbol[] = astOutline && astOutline.length > 0 ? [...astOutline] : []
  const importedDefs = new Map<string, ImportedSymbolRef>()
  const goPackages = new Map<string, string>()
  const goImportLines = new Set<number>()

  if (outline.length > 0) {
    for (const item of outline) {
      // Only register top-level declarations (or unique method names >= 4 chars) for in-file click-to-def
      const rawLine = lines[item.line - 1] || ''
      if ((!/^\s/.test(rawLine) || item.name.length >= 4) && !localDefs.has(item.name)) {
        localDefs.set(item.name, item.line)
      }
    }
  } else {
    // Fallback regex scan only when backend AST outline is unavailable
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const { re, kind, method } of OUTLINE_PATTERNS) {
        const m = line.match(re)
        if (m && m[1] && m[1].length >= 2 && !CONTROL_WORDS.has(m[1])) {
          outline.push({ name: m[1], line: i + 1, kind })
          if (!method && !localDefs.has(m[1])) {
            localDefs.set(m[1], i + 1)
          }
          break
        }
      }
    }
  }

  // An empty result also rules out name-based guesses for this source.
  if (links) {
    const boundLinks = new Map<number, SymbolLink[]>()
    for (const link of links) {
      const row = boundLinks.get(link.line)
      if (row) row.push(link)
      else boundLinks.set(link.line, [link])
    }
    return { localDefs, outline, importedDefs, goPackages, goImportLines, boundLinks, linkRegex: null, goQualRegex: null }
  }

  // 2. Scan multi-line ES/TS imports for local/alias modules
  const importBlockRe =
    /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g
  let m
  while ((m = importBlockRe.exec(content)) !== null) {
    const clause = m[1].trim()
    const spec = m[2].trim()
    if (!isLocalSpec(spec)) continue

    const braceMatch = clause.match(/\{([\s\S]*?)\}/)
    if (braceMatch) {
      const items = braceMatch[1].split(',')
      for (const rawItem of items) {
        const cleaned = rawItem
          .replace(/\/\/[^\n]*/g, '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*type\s+/, '')
          .trim()
        if (!cleaned) continue
        const aliasMatch = cleaned.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
        if (aliasMatch) {
          importedDefs.set(aliasMatch[2], { spec, exportedName: aliasMatch[1] })
        } else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) {
          importedDefs.set(cleaned, { spec, exportedName: cleaned })
        }
      }
    }

    const defaultPart = clause.replace(/\{[\s\S]*?\}/, '').replace(/,/g, '').trim()
    if (/^[A-Za-z_$][\w$]*$/.test(defaultPart) && defaultPart !== 'type') {
      importedDefs.set(defaultPart, { spec, exportedName: 'default' })
    }
  }

  // 3. Scan Python relative imports
  const pyImportRe = /^\s*from\s+(\.+[A-Za-z_][\w.]*)\s+import\s+(?:\(([\s\S]*?)\)|([^\n#]+))/gm
  while ((m = pyImportRe.exec(content)) !== null) {
    const spec = m[1].trim()
    const listRaw = (m[2] || m[3] || '').trim()
    for (const rawItem of listRaw.split(',')) {
      const cleaned = rawItem.replace(/#[^\n]*/g, '').trim()
      if (!cleaned || cleaned === '*') continue
      const aliasMatch = cleaned.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/)
      if (aliasMatch) {
        importedDefs.set(aliasMatch[2], { spec, exportedName: aliasMatch[1] })
      } else if (/^[A-Za-z_]\w*$/.test(cleaned)) {
        importedDefs.set(cleaned, { spec, exportedName: cleaned })
      }
    }
  }

  // 4. Scan Rust `use crate::...` / `use super::...` / `use self::...`
  const rustUseRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+(crate|super|self)::([\s\S]*?);/gm
  while ((m = rustUseRe.exec(content)) !== null) {
    parseRustUseTree(m[1], m[2].replace(/\/\/[^\n]*/g, ''), importedDefs)
  }

  // 5. Scan Go imports (`import "..."` and `import ( ... )`)
  if (language === 'go' || language === undefined) {
    let inBlock = false
    for (const [i, line] of lines.entries()) {
      const trimmed = line.trim()
      if (!inBlock && /^import\s*\(\s*(?:\/\/.*)?$/.test(trimmed)) {
        inBlock = true
        continue
      }
      if (inBlock && trimmed.startsWith(')')) {
        inBlock = false
        continue
      }
      if (!inBlock && !/^import\s+/.test(trimmed)) continue
      const item = inBlock ? trimmed : trimmed.slice('import'.length).trimStart()
      const match = item.match(/^(?:([A-Za-z_]\w*|\.)\s+)?"([^"]+)"/)
      if (!match || !match[2].includes('/')) continue
      const [, alias, spec] = match
      goImportLines.add(i + 1)
      // Blank and dot imports have a path but no package qualifier.
      if (alias === '_' || alias === '.') continue
      const qualifier = alias || spec.split('/').pop()!.replace(/[^A-Za-z0-9_]/g, '')
      if (qualifier) goPackages.set(qualifier, spec)
    }
  }

  const allNames = Array.from(new Set([...localDefs.keys(), ...importedDefs.keys()])).filter(
    (n) => n.length >= 3,
  )
  allNames.sort((a, b) => b.length - a.length)

  const linkRegex =
    allNames.length > 0
      ? new RegExp(`(?<!&)\\b(${allNames.map(escapeRe).join('|')})\\b(?!;)`, 'g')
      : null

  const goAliases = Array.from(goPackages.keys()).sort((a, b) => b.length - a.length)
  const goQualRegex =
    goAliases.length > 0
      ? new RegExp(`\\b(${goAliases.map(escapeRe).join('|')})\\.([A-Z]\\w*)\\b`, 'g')
      : null

  return { localDefs, outline, importedDefs, goPackages, goImportLines, linkRegex, goQualRegex }
}

// Tree-sitter emits identifiers in source order. Tags occupy no columns,
// and each entity emitted by the highlighter represents one source character.
function linkBoundSymbols(html: string, links?: SymbolLink[]) {
  if (!links?.length) return html
  let column = 0, next = 0
  return html.replace(/<[^>]*>|&(?:#?\w+);|[^<&]+|&/g, part => {
    if (part.startsWith('<')) return part
    const start = column
    column += part.startsWith('&') ? 1 : part.length
    let result = '', cursor = 0
    while (next < links.length && links[next].column < column) {
      const link = links[next++]
      const offset = link.column - start
      if (offset < cursor || !part.startsWith(link.name, offset)) continue
      const attrs = 'targetLine' in link
        ? `data-sym="${escapeAttr(link.name)}" data-target-line="${link.targetLine}" title="跳转到本文件 L${link.targetLine} 定义"`
        : `data-sym="${escapeAttr(link.symbol)}" data-spec="${escapeAttr(link.spec)}" title="跳转到 ${escapeAttr(link.spec)} 中的 ${escapeAttr(link.symbol)}"`
      result += part.slice(cursor, offset) + `<span class="sym-link" ${attrs}>${link.name}</span>`
      cursor = offset + link.name.length
    }
    return result + part.slice(cursor)
  })
}

/**
 * Safely wraps jumpable symbol names inside highlight.js HTML without touching
 * HTML tags, attributes, entities, comments, strings, or import-link spans.
 */
export function linkifySymbolsInHtml(
  html: string,
  lineNum: number,
  index: FileSymbolIndex,
): string {
  if (!html) return html
  if (index.boundLinks) return linkBoundSymbols(html, index.boundLinks.get(lineNum))

  let processed = html

  // Turn Go package import strings into clickable `.import-link`
  if (index.goImportLines.has(lineNum)) {
    processed = processed.replace(
      /<span class="hljs-string">&quot;([^"<>]+?)&quot;<\/span>/,
      (_m, spec: string) =>
        `<span class="import-link" data-spec="${spec}" title="点击跳转到包 ${spec}">&quot;${spec}&quot;</span>`,
    )
  }

  // Note: in highlight.js Go output, `cpclient.ListWorkspaceAttachments` is plain text
  // or split across spans like `cpclient.<span class="hljs-title ...">List</span>` —
  // handle plain text `pkg.Symbol` first, and also track `pendingGoPkg` across adjacent spans!
  if (!index.linkRegex && !index.goQualRegex) return processed

  const tokens = processed.split(/(<[^>]+>)/g)
  let skipDepth = 0
  let pendingGoPkg: string | null = null

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (!tok) continue

    if (tok.startsWith('<')) {
      if (tok.startsWith('</')) {
        if (skipDepth > 0) skipDepth--
      } else if (!tok.endsWith('/>')) {
        if (
          skipDepth > 0 ||
          /\b(?:hljs-comment|hljs-string|import-link)\b/.test(tok)
        ) {
          skipDepth++
          pendingGoPkg = null
        }
      }
      continue
    }

    if (skipDepth > 0) continue

    let chunk = tok

    // Case A: previous plain-text chunk ended with `pkgAlias.` and highlight.js wrapped `Symbol` in a span
    if (pendingGoPkg) {
      const goSpec = index.goPackages.get(pendingGoPkg)
      const leadSym = chunk.match(/^([A-Z]\w*)\b/)
      if (goSpec && leadSym) {
        const sym = leadSym[1]
        const rest = chunk.slice(sym.length)
        chunk =
          `<span class="sym-link" data-spec="${escapeAttr(goSpec)}" data-sym="${escapeAttr(sym)}" title="跳转到 ${escapeAttr(goSpec)} 中的 ${escapeAttr(sym)}">${sym}</span>` +
          rest
        pendingGoPkg = null
      } else if (chunk.trim()) {
        pendingGoPkg = null
      }
    }

    // Case B: `pkgAlias.Symbol` in the same plain-text chunk
    if (index.goQualRegex) {
      chunk = chunk.replace(index.goQualRegex, (_m, alias: string, sym: string) => {
        const goSpec = index.goPackages.get(alias)
        if (!goSpec) return _m
        return `${alias}.<span class="sym-link" data-spec="${escapeAttr(goSpec)}" data-sym="${escapeAttr(sym)}" title="跳转到 ${escapeAttr(goSpec)} 中的 ${escapeAttr(sym)}">${sym}</span>`
      })

      // Check if chunk ends with `pkgAlias.` (because highlight.js wrapped the symbol in the next span!)
      const trailMatch = chunk.match(/\b([A-Za-z_]\w*)\.$/)
      if (trailMatch && index.goPackages.has(trailMatch[1])) {
        pendingGoPkg = trailMatch[1]
      }
    }

    if (index.linkRegex) {
      chunk = chunk.replace(index.linkRegex, (name) => {
        const localLine = index.localDefs.get(name)
        if (localLine === lineNum) return name

        const safeName = escapeAttr(name)
        if (localLine) {
          return `<span class="sym-link" data-sym="${safeName}" title="跳转到本文件 L${localLine} 定义">${name}</span>`
        }
        const imp = index.importedDefs.get(name)
        if (imp) {
          return `<span class="sym-link" data-spec="${escapeAttr(imp.spec)}" data-sym="${escapeAttr(imp.exportedName)}" title="跳转到 ${escapeAttr(imp.spec)} 中的 ${escapeAttr(imp.exportedName)}">${name}</span>`
        }
        return name
      })
    }

    tokens[i] = chunk
  }

  return tokens.join('')
}
