import type Parser from 'web-tree-sitter'
import type { RawAtom } from '../types.js'
import { nodeStartLine, nodeEndLine, isCommentNode, getDeclarationName, unwrapExportOrDecorator, IMPORT_NODE_TYPES, CLASS_LIKE_TYPES, FUNCTION_LIKE_TYPES, TYPE_LIKE_TYPES, STRUCT_OR_ENUM_TYPES, OVERLOAD_OR_SIG_TYPES } from './nodes.js'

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
export function extractRawAtomsFromTree(rootNode: Parser.SyntaxNode, lines: string[]): RawAtom[] {
  const totalLines = lines.length
  if (totalLines === 0) return []

  const children: Parser.SyntaxNode[] = []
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

  const rawItems: RawAtom[] = []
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
  const topDecls: any[] = []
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
        const methodEntries: { leadStart: number; endLine: number; symbol: string | null }[] = []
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
