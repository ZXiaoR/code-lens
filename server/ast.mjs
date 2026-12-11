import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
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

const langCache = new Map()
const loadingPromises = new Map()

async function loadGrammar(grammar) {
  if (langCache.has(grammar)) return langCache.get(grammar)
  if (loadingPromises.has(grammar)) return loadingPromises.get(grammar)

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
  ['typescript', 'tsx', 'javascript', 'go', 'python', 'rust'].map((g) => loadGrammar(g)),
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

function nodeStartLine(node) {
  return node.startPosition.row + 1
}

function nodeEndLine(node) {
  const { startPosition, endPosition } = node
  if (endPosition.column === 0 && endPosition.row > startPosition.row) {
    return endPosition.row
  }
  return endPosition.row + 1
}

function isCommentNode(node) {
  return node.type === 'comment' || node.type === 'line_comment' || node.type === 'block_comment'
}

const IMPORT_NODE_TYPES = new Set([
  'package_clause',
  'package_declaration',
  'import_statement',
  'import_from_statement',
  'import_declaration',
  'use_declaration',
  'preproc_include',
])

const CLASS_LIKE_TYPES = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'class_definition',
  'class_specifier',
  'impl_item',
])

const FUNCTION_LIKE_TYPES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_definition',
  'function_item',
  'method_definition',
  'method_declaration',
  'constructor_declaration',
])

const OVERLOAD_OR_SIG_TYPES = new Set([
  'method_signature',
  'function_signature',
  'abstract_method_signature',
])

const TYPE_LIKE_TYPES = new Set([
  'interface_declaration',
  'type_alias_declaration',
  'trait_item',
  'type_item',
  'type_declaration',
])

const STRUCT_OR_ENUM_TYPES = new Set([
  'struct_item',
  'struct_specifier',
  'enum_item',
  'enum_declaration',
  'enum_specifier',
])

const CHAIN_CLAUSE_TYPES = new Set([
  'else_clause',
  'elif_clause',
  'catch_clause',
  'except_clause',
  'finally_clause',
])

const FOLDABLE_NODE_TYPES = new Set([
  ...CLASS_LIKE_TYPES,
  ...FUNCTION_LIKE_TYPES,
  ...TYPE_LIKE_TYPES,
  ...STRUCT_OR_ENUM_TYPES,
  ...CHAIN_CLAUSE_TYPES,
  ...IMPORT_NODE_TYPES,
  'export_statement',
  'decorated_definition',
  'lexical_declaration',
  'variable_declaration',
  'const_declaration',
  'var_declaration',
  'if_statement',
  'if_expression',
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'enhanced_for_statement',
  'for_expression',
  'while_statement',
  'while_expression',
  'loop_expression',
  'do_statement',
  'switch_statement',
  'switch_expression',
  'switch_case',
  'switch_default',
  'case_clause',
  'default_clause',
  'match_expression',
  'match_arm',
  'try_statement',
  'with_statement',
  'select_statement',
  'statement_block',
  'block',
  'compound_statement',
  'class_body',
  'declaration_list',
  'interface_body',
  'enum_body',
  'object_type',
  'field_declaration_list',
  'import_spec_list',
  'named_imports',
  'object',
  'array',
  'dictionary',
  'list',
  'jsx_element',
  'element',
  'arrow_function',
  'function_expression',
  'func_literal',
  'closure_expression',
  'block_mapping_pair',
  'block_sequence_item',
])

/**
 * Crash-proof VS Code indentation-based folding fallback for unknown file extensions.
 * Purely stateless per line indentation: a weird string/quote on one line can never poison later lines.
 */
export function computeIndentFoldRanges(lines) {
  const ranges = new Map()
  if (lines.length < 3) return []

  const nonEmpty = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (!trimmed) continue
    let col = 0
    for (let k = 0; k < raw.length; k++) {
      if (raw[k] === ' ') col++
      else if (raw[k] === '\t') col += 4 - (col % 4)
      else break
    }
    const isClosingOnly = /^[\]})]+[,;]?$/.test(trimmed)
    nonEmpty.push({ lineNum: i + 1, indent: col, isClosingOnly })
  }

  for (let idx = 0; idx < nonEmpty.length - 1; idx++) {
    const cur = nonEmpty[idx]
    const next = nonEmpty[idx + 1]
    if (cur.isClosingOnly || next.indent <= cur.indent) continue

    let endLine = next.lineNum
    for (let j = idx + 1; j < nonEmpty.length; j++) {
      const sub = nonEmpty[j]
      if (sub.indent > cur.indent) {
        endLine = sub.lineNum
      } else if (sub.indent === cur.indent && sub.isClosingOnly) {
        endLine = sub.lineNum
        break
      } else {
        break
      }
    }
    if (endLine > cur.lineNum) {
      ranges.set(cur.lineNum, endLine)
    }
  }

  return Array.from(ranges.entries()).sort((a, b) => a[0] - b[0])
}

function extractFoldRangesFromTree(rootNode) {
  const rangeMap = new Map()
  const setRange = (start, end) => {
    if (end <= start) return
    const prev = rangeMap.get(start)
    if (!prev || end > prev) {
      rangeMap.set(start, end)
    }
  }

  const walk = (node) => {
    const type = node.type
    const sLine = nodeStartLine(node)
    const eLine = nodeEndLine(node)

    if (isCommentNode(node)) {
      if (eLine - sLine >= 2) {
        setRange(sLine, eLine)
      }
      return
    }

    if (eLine > sLine && FOLDABLE_NODE_TYPES.has(type)) {
      // Check if this is an `if_statement` / `try_statement` with `else_clause` / `catch_clause` / `finally_clause`
      let firstContinuationLine = 0
      for (let i = 0; i < node.namedChildCount; i++) {
        const ch = node.namedChild(i)
        if (ch && CHAIN_CLAUSE_TYPES.has(ch.type)) {
          const cs = nodeStartLine(ch)
          if (cs > sLine) {
            firstContinuationLine = cs
            break
          }
        }
      }

      if (firstContinuationLine > 0) {
        if (firstContinuationLine - 1 > sLine) {
          setRange(sLine, firstContinuationLine - 1)
        }
      } else {
        // Skip redundant inner body block fold on closing `) {` line of a multi-line function/if header
        const isBodyBlock =
          type === 'statement_block' ||
          type === 'block' ||
          type === 'compound_statement' ||
          type === 'class_body' ||
          type === 'declaration_list'
        const parent = node.parent
        const redundantBodyOnMultiHeader =
          isBodyBlock &&
          parent &&
          nodeStartLine(parent) < sLine &&
          nodeEndLine(parent) === eLine &&
          !CHAIN_CLAUSE_TYPES.has(parent.type)

        if (!redundantBodyOnMultiHeader && (eLine - sLine >= 2 || CHAIN_CLAUSE_TYPES.has(type))) {
          setRange(sLine, eLine)
        }
      }
    }

    // Group consecutive single-line comments (3+ lines) inside block containers
    let cRunStart = 0
    let cRunEnd = 0
    const flushComments = () => {
      if (cRunStart > 0 && cRunEnd - cRunStart >= 2) {
        setRange(cRunStart, cRunEnd)
      }
      cRunStart = 0
      cRunEnd = 0
    }

    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i)
      if (!child) continue
      if (isCommentNode(child)) {
        const cs = nodeStartLine(child)
        const ce = nodeEndLine(child)
        if (ce === cs && (cRunStart === 0 || cs === cRunEnd + 1)) {
          if (cRunStart === 0) cRunStart = cs
          cRunEnd = ce
        } else {
          flushComments()
          if (ce - cs >= 2) setRange(cs, ce)
          else {
            cRunStart = cs
            cRunEnd = ce
          }
        }
      } else {
        flushComments()
        walk(child)
      }
    }
    flushComments()
  }

  walk(rootNode)
  return Array.from(rangeMap.entries()).sort((a, b) => a[0] - b[0])
}

function getDeclarationName(node) {
  if (!node) return null
  const nameNode = node.childForFieldName('name')
  if (nameNode) {
    // Strip generics if any (e.g. `Engine<'a>` -> `Engine`)
    const text = nameNode.text.trim()
    const m = text.match(/^([A-Za-z_$#][\w$]*)/)
    return m ? m[1] : text || null
  }
  if (node.type === 'impl_item') {
    const typeNode = node.childForFieldName('type')
    if (typeNode) {
      const m = typeNode.text.trim().match(/^([A-Za-z_]\w*)/)
      return m ? m[1] : null
    }
  }
  if (node.type === 'type_declaration') {
    // Go `type Foo struct` wraps `type_spec`
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i)
      if (ch?.type === 'type_spec') return getDeclarationName(ch)
    }
  }
  if (
    node.type === 'lexical_declaration' ||
    node.type === 'variable_declaration' ||
    node.type === 'const_declaration' ||
    node.type === 'var_declaration'
  ) {
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i)
      if (ch && (ch.type === 'variable_declarator' || ch.type === 'const_spec' || ch.type === 'var_spec')) {
        const n = getDeclarationName(ch)
        if (n) return n
      }
    }
  }
  return null
}

function unwrapExportOrDecorator(node) {
  let cur = node
  while (
    cur &&
    (cur.type === 'export_statement' ||
      cur.type === 'decorated_definition' ||
      cur.type === 'attributed_item')
  ) {
    const inner =
      cur.childForFieldName('declaration') ||
      cur.childForFieldName('definition') ||
      (() => {
        for (let i = 0; i < cur.namedChildCount; i++) {
          const ch = cur.namedChild(i)
          if (ch && ch.type !== 'decorator' && ch.type !== ' export' && !isCommentNode(ch)) {
            return ch
          }
        }
        return null
      })()
    if (!inner) break
    cur = inner
  }
  return cur
}

function extractOutlineFromTree(rootNode) {
  const outline = []
  const seenKey = new Set()

  const pushSym = (name, line, kind) => {
    if (!name || name.length < 2) return
    const key = `${kind}:${name}:${line}`
    if (seenKey.has(key)) return
    seenKey.add(key)
    outline.push({ name, line, kind })
  }

  const walk = (node, depth) => {
    const type = node.type

    if (FUNCTION_LIKE_TYPES.has(type)) {
      const name = getDeclarationName(node)
      if (name) pushSym(name, nodeStartLine(node), 'fn')
    } else if (CLASS_LIKE_TYPES.has(type) || STRUCT_OR_ENUM_TYPES.has(type)) {
      if (type !== 'impl_item') {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'class')
      }
    } else if (TYPE_LIKE_TYPES.has(type)) {
      if (type === 'type_declaration') {
        for (let i = 0; i < node.namedChildCount; i++) {
          const spec = node.namedChild(i)
          if (spec?.type === 'type_spec') {
            const name = getDeclarationName(spec)
            const body = spec.childForFieldName('type')
            const kind = body?.type === 'struct_type' ? 'class' : 'type'
            if (name) pushSym(name, nodeStartLine(spec), kind)
          }
        }
      } else {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'type')
      }
    } else if (
      type === 'variable_declarator' ||
      type === 'public_field_definition' ||
      type === 'field_definition'
    ) {
      const val = node.childForFieldName('value')
      if (val && (val.type === 'arrow_function' || val.type === 'function_expression' || val.type === 'func_literal')) {
        const name = getDeclarationName(node)
        if (name) pushSym(name, nodeStartLine(node), 'fn')
      }
    }

    // Recurse into top-level, export wrappers, namespaces/modules, and class/impl bodies (skip diving deep inside function expressions)
    if (
      depth === 0 ||
      type === 'export_statement' ||
      type === 'decorated_definition' ||
      type === 'lexical_declaration' ||
      type === 'variable_declaration' ||
      CLASS_LIKE_TYPES.has(type) ||
      type === 'class_body' ||
      type === 'declaration_list' ||
      type === 'block' ||
      type === 'module' ||
      type === 'internal_module'
    ) {
      // Only recurse into Python `block` if parent is `class_definition`
      if (type === 'block' && node.parent && !CLASS_LIKE_TYPES.has(node.parent.type)) {
        return
      }
      for (let i = 0; i < node.namedChildCount; i++) {
        const ch = node.namedChild(i)
        if (ch) walk(ch, depth + 1)
      }
    }
  }

  walk(rootNode, 0)
  return outline.sort((a, b) => a.line - b.line)
}

function findBodyContainer(declNode) {
  const byField = declNode.childForFieldName('body')
  if (byField) return byField
  for (let i = 0; i < declNode.namedChildCount; i++) {
    const ch = declNode.namedChild(i)
    if (
      ch &&
      (ch.type === 'class_body' ||
        ch.type === 'declaration_list' ||
        ch.type === 'statement_block' ||
        ch.type === 'block' ||
        ch.type === 'compound_statement')
    ) {
      return ch
    }
  }
  return null
}

/**
 * Extracts raw indivisible Atomic Syntax Units directly from the Tree-sitter AST:
 * 1. Top-level leading imports grouped into 1 `import` atom.
 * 2. Large `class` / `impl` (> 40 lines): 1 atom per complete member method (with doc comments & TS overloads attached).
 * 3. Monster function (> 140 lines): split ONLY between complete AST statement nodes at blank-line boundaries.
 * 4. All other top-level declarations: 1 intact atom per top-level AST declaration.
 */
function extractRawAtomsFromTree(rootNode, lines) {
  const totalLines = lines.length
  if (totalLines === 0) return []

  const children = []
  for (let i = 0; i < rootNode.namedChildCount; i++) {
    const ch = rootNode.namedChild(i)
    if (ch) children.push(ch)
  }
  if (children.length === 0) {
    return [{ startLine: 1, endLine: totalLines, kind: 'minor', symbol: null, scope: null }]
  }

  // 1. Identify leading import section
  let lastImportChildIdx = -1
  for (let i = 0; i < children.length; i++) {
    const ch = children[i]
    if (isCommentNode(ch)) continue
    const inner = unwrapExportOrDecorator(ch)
    // Note: `export type { X } from './y'` is a re-export (`export_statement` without declaration, or with `export_clause`), keep in code body
    if (IMPORT_NODE_TYPES.has(ch.type) || (ch.type !== 'export_statement' && IMPORT_NODE_TYPES.has(inner.type))) {
      lastImportChildIdx = i
      continue
    }
    break
  }

  const rawItems = []
  let floorLine = 1

  if (lastImportChildIdx >= 0) {
    let impEnd = nodeEndLine(children[lastImportChildIdx])
    while (impEnd < totalLines && !lines[impEnd].trim()) {
      impEnd++
    }
    rawItems.push({ startLine: 1, endLine: impEnd, kind: 'import', symbol: null, scope: null })
    floorLine = impEnd + 1
  }

  // 2. Collect top-level declaration units (attaching leading comment siblings to the declaration they document)
  const topDecls = []
  let pendingCommentStart = 0

  for (let i = lastImportChildIdx + 1; i < children.length; i++) {
    const ch = children[i]
    const chStart = Math.max(floorLine, nodeStartLine(ch))
    const chEnd = nodeEndLine(ch)
    if (chEnd < floorLine) continue

    if (isCommentNode(ch)) {
      if (pendingCommentStart === 0) pendingCommentStart = chStart
      continue
    }

    const inner = unwrapExportOrDecorator(ch)
    if (OVERLOAD_OR_SIG_TYPES.has(ch.type) || OVERLOAD_OR_SIG_TYPES.has(inner.type)) {
      if (pendingCommentStart === 0) pendingCommentStart = chStart
      continue
    }

    const unitStart = pendingCommentStart > 0 ? pendingCommentStart : chStart
    pendingCommentStart = 0

    const isMajor =
      CLASS_LIKE_TYPES.has(inner.type) ||
      FUNCTION_LIKE_TYPES.has(inner.type) ||
      TYPE_LIKE_TYPES.has(inner.type) ||
      STRUCT_OR_ENUM_TYPES.has(inner.type) ||
      (() => {
        if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration') {
          for (let k = 0; k < inner.namedChildCount; k++) {
            const d = inner.namedChild(k)
            const v = d?.childForFieldName('value')
            if (v && (v.type === 'arrow_function' || v.type === 'function_expression')) return true
          }
        }
        return false
      })()

    topDecls.push({
      outerNode: ch,
      innerNode: inner,
      leadStart: unitStart,
      nodeEnd: chEnd,
      kind: isMajor ? 'major' : 'minor',
      symbol: getDeclarationName(inner) || getDeclarationName(ch),
    })
  }

  if (topDecls.length === 0) {
    if (floorLine <= totalLines) {
      rawItems.push({ startLine: floorLine, endLine: totalLines, kind: 'minor', symbol: null, scope: null })
    }
    return rawItems
  }

  // Tile `[floorLine .. totalLines]` contiguously across `topDecls`
  for (let i = 0; i < topDecls.length; i++) {
    const d = topDecls[i]
    const sLine = i === 0 ? floorLine : d.leadStart
    const eLine = i + 1 < topDecls.length ? topDecls[i + 1].leadStart - 1 : totalLines
    if (sLine > eLine) continue

    const span = eLine - sLine + 1
    const inner = d.innerNode

    // Expand large Class / Rust impl (> 40 lines) into atomic member methods
    if (CLASS_LIKE_TYPES.has(inner.type) && span > 40) {
      const bodyNode = findBodyContainer(inner)
      if (bodyNode) {
        const methodEntries = []
        let mCommentOrOverloadStart = 0

        for (let k = 0; k < bodyNode.namedChildCount; k++) {
          const member = bodyNode.namedChild(k)
          if (!member) continue
          const ms = nodeStartLine(member)
          const me = nodeEndLine(member)

          if (isCommentNode(member)) {
            if (mCommentOrOverloadStart === 0) mCommentOrOverloadStart = ms
            continue
          }

          const unwrappedMember = unwrapExportOrDecorator(member)
          if (OVERLOAD_OR_SIG_TYPES.has(member.type) || OVERLOAD_OR_SIG_TYPES.has(unwrappedMember.type)) {
            if (mCommentOrOverloadStart === 0) mCommentOrOverloadStart = ms
            continue
          }

          const isArrowField =
            (unwrappedMember.type === 'public_field_definition' || unwrappedMember.type === 'field_definition') &&
            unwrappedMember.childForFieldName('value')?.type === 'arrow_function'

          if (FUNCTION_LIKE_TYPES.has(unwrappedMember.type) || isArrowField) {
            const lead = mCommentOrOverloadStart > 0 ? mCommentOrOverloadStart : ms
            mCommentOrOverloadStart = 0
            methodEntries.push({
              leadStart: lead,
              endLine: me,
              symbol: getDeclarationName(unwrappedMember) || d.symbol,
            })
          } else {
            // Regular class field property
            mCommentOrOverloadStart = 0
          }
        }

        if (methodEntries.length >= 2) {
          const scope = {
            id: `grp-${sLine}-${eLine}`,
            symbol: d.symbol || `L${sLine}-L${eLine}`,
            kind: 'class',
            startLine: sLine,
            endLine: eLine,
          }
          const preLen = methodEntries[0].leadStart - sLine
          if (preLen >= 14) {
            rawItems.push({
              startLine: sLine,
              endLine: methodEntries[0].leadStart - 1,
              kind: 'minor',
              symbol: d.symbol,
              scope,
            })
          }
          for (let mIdx = 0; mIdx < methodEntries.length; mIdx++) {
            const ms = mIdx === 0 && preLen < 14 ? sLine : methodEntries[mIdx].leadStart
            const me = mIdx + 1 < methodEntries.length ? methodEntries[mIdx + 1].leadStart - 1 : eLine
            rawItems.push({
              startLine: ms,
              endLine: me,
              kind: 'major',
              symbol: methodEntries[mIdx].symbol,
              scope,
            })
          }
          continue
        }
      }
    }

    // Expand Monster Function (> 140 lines) ONLY between complete AST statement nodes!
    if (
      (FUNCTION_LIKE_TYPES.has(inner.type) ||
        inner.type === 'lexical_declaration' ||
        inner.type === 'variable_declaration') &&
      span > 140
    ) {
      let fnNode = inner
      if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration') {
        const decl = inner.namedChild(0)
        const val = decl?.childForFieldName('value')
        if (val) fnNode = val
      }
      const bodyBlock = findBodyContainer(fnNode)
      if (bodyBlock) {
        const trySplitStatementContainer = (container, minGap) => {
          const starts = [sLine]
          let lastSplit = sLine
          let cLead = 0
          for (let k = 0; k < container.namedChildCount; k++) {
            const stmt = container.namedChild(k)
            if (!stmt) continue
            const stStart = nodeStartLine(stmt)
            if (isCommentNode(stmt)) {
              if (cLead === 0) cLead = stStart
              continue
            }
            const candStart = cLead > 0 ? cLead : stStart
            cLead = 0
            if (candStart - lastSplit < minGap) continue
            if (eLine - candStart + 1 < 30) continue
            // Split only at natural paragraph breaks (blank line before statement/comment)
            if ((lines[candStart - 2]?.trim() ?? '') !== '') continue
            starts.push(candStart)
            lastSplit = candStart
          }
          return starts
        }

        let phaseStarts = trySplitStatementContainer(bodyBlock, 42)
        // If the function body wraps one dominant outer loop/try (> 110 lines), check that loop's body block
        if (phaseStarts.length < 2) {
          for (let k = 0; k < bodyBlock.namedChildCount; k++) {
            const childStmt = bodyBlock.namedChild(k)
            if (!childStmt || isCommentNode(childStmt)) continue
            if (nodeEndLine(childStmt) - nodeStartLine(childStmt) >= 105) {
              const innerLoopBody = findBodyContainer(childStmt)
              if (innerLoopBody) {
                phaseStarts = trySplitStatementContainer(innerLoopBody, 44)
                if (phaseStarts.length >= 2) break
              }
            }
          }
        }

        if (phaseStarts.length >= 2) {
          const scope = {
            id: `grp-${sLine}-${eLine}`,
            symbol: d.symbol || `L${sLine}-L${eLine}`,
            kind: 'function',
            startLine: sLine,
            endLine: eLine,
          }
          for (let pIdx = 0; pIdx < phaseStarts.length; pIdx++) {
            const ps = phaseStarts[pIdx]
            const pe = pIdx + 1 < phaseStarts.length ? phaseStarts[pIdx + 1] - 1 : eLine
            rawItems.push({
              startLine: ps,
              endLine: pe,
              kind: 'major',
              symbol: d.symbol,
              scope,
            })
          }
          continue
        }
      }
    }

    rawItems.push({
      startLine: sLine,
      endLine: eLine,
      kind: d.kind,
      symbol: d.symbol,
      scope: null,
    })
  }

  return rawItems
}

// Small bounded LRU cache so `/api/file` and `/api/analyze*` reuse the exact same AST parse in 0ms
const AST_CACHE_MAX = 48
const astAnalysisCache = new Map()

// Keep only serializable source facts; Tree-sitter nodes are freed after parsing.
function extractContextMetadata(root) {
  const definitions = []
  const references = []
  const imports = []
  const controlFlow = []
  const branchTypes = new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement',
    'do_statement', 'switch_case', 'catch_clause', 'conditional_expression', 'if_expression', 'match_arm'])
  const functions = new Set([...FUNCTION_LIKE_TYPES, 'arrow_function', 'function_expression', 'lambda'])
  const declarationTypes = new Set([...FUNCTION_LIKE_TYPES, ...CLASS_LIKE_TYPES,
    ...TYPE_LIKE_TYPES, ...STRUCT_OR_ENUM_TYPES, 'variable_declarator',
    'public_field_definition', 'field_definition'])
  const walk = (node, owner = null, fn = null, depth = 0) => {
    if (functions.has(node.type)) depth = 0
    if (branchTypes.has(node.type)) {
      depth++
      controlFlow.push({ line: nodeStartLine(node), depth })
    }
    if (node.type === 'import_statement') {
      const spec = node.childForFieldName('source')?.text?.slice(1, -1)
      if (spec) {
        const visitImport = (child) => {
          if (child.type === 'import_specifier') {
            const name = child.childForFieldName('name')?.text
            const alias = child.childForFieldName('alias')?.text || name
            if (name) imports.push({ local: alias, imported: name, spec, declaration: node.text })
            return
          }
          if (child.type === 'namespace_import') {
            const local = child.namedChildren.find((item) => item.type === 'identifier')?.text
            if (local) imports.push({ local, imported: '*', spec, declaration: node.text })
            return
          }
          if (child.type === 'import_clause') {
            const local = child.namedChildren.find((item) => item.type === 'identifier')?.text
            if (local) imports.push({ local, imported: 'default', spec, declaration: node.text })
          }
          for (const sub of child.namedChildren) visitImport(sub)
        }
        visitImport(node)
      }
      return
    }
    let nextOwner = owner
    if (CLASS_LIKE_TYPES.has(node.type)) nextOwner = getDeclarationName(node)
    if (declarationTypes.has(node.type)) {
      const name = getDeclarationName(node)
      const sourceNode = node.type === 'variable_declarator' &&
        ['lexical_declaration', 'variable_declaration'].includes(node.parent?.type) ? node.parent : node
      if (name) definitions.push({ name, startLine: nodeStartLine(sourceNode), endLine: nodeEndLine(sourceNode),
        owner, functionStart: fn?.startLine || null, type: node.type })
    }
    let nextFn = fn
    if (functions.has(node.type)) {
      const bound = new Set()
      const collectNames = (part) => {
        if (!part) return
        if (part.type === 'identifier') { bound.add(part.text); return }
        // Parameter types and default expressions are references, not bindings.
        if (['required_parameter', 'optional_parameter', 'assignment_pattern'].includes(part.type)) {
          collectNames(part.childForFieldName('pattern') || part.childForFieldName('left'))
          return
        }
        for (const child of part.namedChildren) collectNames(child)
      }
      collectNames(node.childForFieldName('parameters') || node.childForFieldName('parameter'))
      nextFn = { startLine: nodeStartLine(node), bound, parent: fn }
    }
    if (node.type === 'identifier' || node.type === 'type_identifier' || node.type === 'property_identifier') {
      const parent = node.parent
      const isName = parent?.childForFieldName('name')?.id === node.id
      const isProperty = node.type === 'property_identifier'
      const receiver = isProperty ? parent?.childForFieldName('object')?.text : null
      let shadowed = false
      for (let scope = nextFn; scope; scope = scope.parent) {
        if (scope.bound.has(isProperty ? receiver : node.text)) shadowed = true
      }
      if (!isName && (!isProperty || receiver)) {
        references.push({ name: node.text, line: nodeStartLine(node), owner: nextOwner,
          functionStart: nextFn?.startLine || null, member: isProperty, receiver,
          shadowed })
      }
    }
    for (const child of node.namedChildren) walk(child, nextOwner, nextFn, depth)
  }
  walk(root)
  return { definitions, references, imports, controlFlow }
}

export function analyzeSourceAstSync(content, relPath = 'file.ts') {
  const grammar = detectGrammarForPath(relPath)
  const lang = grammar ? langCache.get(grammar) : null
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
    })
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
