import type { SourceBlock } from '../types.js'
import type { CodeSegment } from '../../../shared/api.js'

export const PALETTE: Record<string, { color: string; tint: string }> = {
  setup:  { color: '#94a3b8', tint: '#f8fafc' },
  core:   { color: '#4f46e5', tint: '#f5f6ff' },
  io:     { color: '#059669', tint: '#f2fdf7' },
  guard:  { color: '#e11d48', tint: '#fff5f7' },
  branch: { color: '#d97706', tint: '#fffdf5' },
  helper: { color: '#0284c7', tint: '#f0f9ff' },
}

function formatParentHint(b) {
  if (!b.parentGroup) return ''
  const kindLabel = b.parentGroup.kind === 'class' ? '所属类' : '所属外层函数'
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

export function buildLocalTrivialSegment(b: SourceBlock): CodeSegment | null {
  if (b.kind === 'import') {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '依赖与类型导入',
      category: 'setup',
      ...PALETTE.setup,
      note: `引入本文件依赖的模块与类型（共 ${b.endLine - b.startLine + 1} 行）。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  if (b.kind !== 'minor') return null

  const codeLines = b.code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*') && !l.startsWith('*/'))

  if (codeLines.length === 0) {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '注释与说明',
      category: 'setup',
      ...PALETTE.setup,
      note: '文件内说明性注释。',
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  const isPureReExport = codeLines.every((l) => /^export\s+(type\s+)?(\*|\{)/.test(l))
  if (isPureReExport) {
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: '符号重导出',
      category: 'setup',
      ...PALETTE.setup,
      note: `对外统一暴露 ${b.symbol ? `\`${b.symbol}\` 等` : '相关'}类型或模块接口。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  const joined = codeLines.join('\n')
  const isType = /^(export\s+)?(type|enum)\b/.test(codeLines[0])
  const hasCall = !isType && /[A-Za-z_$][\w$]*\s*\(/.test(joined)
  const hasLogic =
    hasCall || /=>|\bfunction\b|\b(if|for|while|switch|try|await|new)\b/.test(joined)
  if (!hasLogic && codeLines.length <= 12) {
    const label = b.symbol ? `\`${b.symbol}\`` : isType ? '类型' : '常量'
    return {
      startLine: b.startLine,
      endLine: b.endLine,
      importance: 'trivial',
      title: isType ? `类型定义 ${b.symbol || ''}`.trim() : `静态常量 ${b.symbol || ''}`.trim(),
      category: 'setup',
      ...PALETTE.setup,
      note: isType
        ? `声明 ${label} 类型约束，供本文件或调用方复用。`
        : `定义静态配置/默认常量 ${label}${b.refs.length ? `（本文件引用：${b.refs.slice(0, 3).join(', ')}）` : ''}。`,
      why: '',
      keyLines: [],
      pitfalls: [],
    }
  }

  return null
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
