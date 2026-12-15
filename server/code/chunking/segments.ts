import type { SourceBlock } from '../types.js'
import type { CodeSegment } from '../../../shared/api.js'

export const PALETTE: Record<string, { color: string }> = {
  setup:  { color: '#94a3b8' },
  core:   { color: '#4f46e5' },
  io:     { color: '#059669' },
  guard:  { color: '#e11d48' },
  branch: { color: '#d97706' },
  helper: { color: '#0284c7' },
}

function formatParentHint(b) {
  if (!b.parentGroup) return ''
  const kindLabel = b.parentGroup.kind === 'class' ? '所属类' : b.parentGroup.kind === 'section' ? '所属区块' : '所属外层函数'
  const unitLabel = b.parentGroup.kind === 'class' ? '章节' : '阶段'
  return ` | ${kindLabel}: ${b.parentGroup.symbol} (L${b.parentGroup.startLine}-L${b.parentGroup.endLine}) · ${unitLabel} ${b.parentGroup.partIndex}/${b.parentGroup.partCount}`
}

export function formatNumberedBlock(b: SourceBlock): string {
  const numbered = b.code
    .split('\n')
    .map((l, i) => `L${b.startLine + i}| ${l}`)
    .join('\n')
  const parentHint = formatParentHint(b)
  const refHint = b.refs.length ? ` | 本文件内被引用位置: ${b.refs.join(', ')}` : ''
  return `=== BLOCK ${b.id} (L${b.startLine}-L${b.endLine}${parentHint}${refHint}) ===\n${numbered}`
}

// Only the parser can prove that an entire block qualifies for a local note.
// Text fallback and mixed blocks remain available for section reading.
export function buildLocalTrivialSegment(b: SourceBlock): CodeSegment | null {
  if (!b.localNote) return null
  const name = b.symbol ? ' ' + b.symbol : ''
  const [title, note] = {
    import: ['依赖与类型导入', '此处包含模块、包或依赖声明。'],
    comment: ['注释与说明', '文件内说明性注释。'],
    reexport: ['符号重导出', '从其他模块重新导出符号。'],
    type: ['类型定义' + name, '声明类型约束。'],
    constant: ['静态常量' + name, '使用字面量声明常量。'],
  }[b.localNote]
  return {
    startLine: b.startLine, endLine: b.endLine, importance: 'trivial',
    title, category: 'setup', ...PALETTE.setup, note, why: '', keyLines: [], pitfalls: [],
  }
}

export function buildPendingSegment(b: SourceBlock): CodeSegment {
  const stageSuffix = b.parentGroup
    ? ` (${b.parentGroup.partIndex}/${b.parentGroup.partCount})`
    : ''
  return {
    startLine: b.startLine,
    endLine: b.endLine,
    parentGroup: b.parentGroup || undefined,
    importance: b.kind === 'major' ? 'normal' : 'trivial',
    title: `${b.symbol ? b.symbol : `区块 ${b.id}`}${stageSuffix}`,
    category: 'setup',
    ...PALETTE.setup,
    note: '',
    why: '',
    keyLines: [],
    pitfalls: [],
    pending: true,
  }
}
