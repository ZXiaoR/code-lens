export const OVERVIEW_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { summary: { type: 'string' }, flow: { type: 'string' } },
  required: ['summary', 'flow'],
}

export function blockSchema(ids: number[]) {
  return {
    type: 'object', additionalProperties: false,
    properties: { blocks: {
      type: 'array', minItems: ids.length, maxItems: ids.length,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'integer', enum: ids },
          importance: { type: 'string', enum: ['core', 'normal', 'trivial'] },
          category: { type: 'string', enum: ['setup', 'core', 'io', 'guard', 'branch', 'helper'] },
          title: { type: 'string' }, role: { type: 'string' }, why: { type: 'string' },
          keyLines: { type: 'array', maxItems: 5, items: {
            type: 'object', additionalProperties: false,
            properties: { line: { type: 'string' }, note: { type: 'string' } }, required: ['line', 'note'],
          } },
          pitfalls: { type: 'array', maxItems: 3, items: { type: 'string' } },
        },
        required: ['id', 'importance', 'category', 'title', 'role', 'why', 'keyLines', 'pitfalls'],
      },
    } },
    required: ['blocks'],
  }
}

export function parseInRangeKeyLine(
  rawLine: unknown,
  blockStart: number,
  blockEnd: number,
): { startLine: number; endLine: number; label: string } | null {
  const text = String(rawLine ?? '').trim()
  if (!text) return null
  const match = text.match(/^L?(\d+)(?:\s*(?:[-–—~]|\.\.)\s*L?(\d+))?(?:\s*[:|：][\s\S]*)?$/i)
  if (!match) return null
  const startLine = Number(match[1])
  const endLine = match[2] ? Number(match[2]) : startLine
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine > endLine ||
    startLine < blockStart ||
    endLine > blockEnd
  ) {
    return null
  }
  return {
    startLine,
    endLine,
    label: startLine === endLine ? `L${startLine}` : `L${startLine}-${endLine}`,
  }
}

export function validBlocks(value: any, batch: { id: number; startLine: number; endLine: number }[]) {
  return (
    Array.isArray(value?.blocks) &&
    value.blocks.length === batch.length &&
    batch.every((block) =>
      value.blocks.some(
        (item: any) =>
          item?.id === block.id &&
          typeof item.title === 'string' &&
          Boolean(item.title.trim()) &&
          typeof item.role === 'string' &&
          Boolean(item.role.trim()) &&
          Array.isArray(item.keyLines) &&
          item.keyLines.every((key: any) => {
            const lineText = String(key?.line ?? '').trim()
            const noteText = String(key?.note ?? '').trim()
            if (!lineText && !noteText) return true
            return Boolean(parseInRangeKeyLine(lineText, block.startLine, block.endLine))
          }),
      ),
    )
  )
}

export function describeInvalidBlocks(
  value: any,
  batch: { id: number; startLine: number; endLine: number }[],
): string {
  if (!Array.isArray(value?.blocks)) return '缺少 blocks 数组'
  if (value.blocks.length !== batch.length) {
    return `期望输出 ${batch.length} 个区块，实际输出 ${value.blocks.length} 个`
  }
  for (const block of batch) {
    const matches = value.blocks.filter((item: any) => item?.id === block.id)
    if (matches.length === 0) {
      const gotIds = value.blocks.map((item: any) => item?.id).join(', ')
      return `缺少目标区块 id=${block.id}（实际返回 id=[${gotIds}]）`
    }
    if (matches.length > 1) return `区块 id=${block.id} 重复出现`
    const item = matches[0]
    if (typeof item.title !== 'string' || !item.title.trim()) {
      return `区块 ${block.id} 的 title 不能为空`
    }
    if (typeof item.role !== 'string' || !item.role.trim()) {
      return `区块 ${block.id} 的 role 不能为空（即便是简单声明也需写明一句话职责）`
    }
    if (!Array.isArray(item.keyLines)) return `区块 ${block.id} 的 keyLines 必须是数组`
    for (const key of item.keyLines) {
      const lineText = String(key?.line ?? '').trim()
      const noteText = String(key?.note ?? '').trim()
      if (!lineText && !noteText) continue
      if (!parseInRangeKeyLine(lineText, block.startLine, block.endLine)) {
        return `区块 ${block.id} 的 keyLines 行号 "${lineText}" 不在目标范围 L${block.startLine}-L${block.endLine} 内（严禁引用上方依赖定义行号或使用逗号拼接多段）`
      }
    }
  }
  return '字段结构不完整'
}

/**
 * Final-attempt recovery when every block ID and explanation text are valid,
 * stripping only out-of-range/malformed keyLines (never attaching dependency
 * lines to the target block) and backfilling trivial role from title if needed.
 */
export function recoverValidBlocks(
  value: any,
  batch: { id: number; startLine: number; endLine: number }[],
): any | null {
  if (!Array.isArray(value?.blocks) || value.blocks.length !== batch.length) return null
  const recoveredBlocks: any[] = []

  for (const block of batch) {
    const matches = value.blocks.filter((item: any) => item?.id === block.id)
    if (matches.length !== 1) return null
    const item = matches[0]
    const title = typeof item?.title === 'string' ? item.title.trim() : ''
    let role = typeof item?.role === 'string' ? item.role.trim() : ''
    if (!title) return null
    if (!role && item?.importance === 'trivial') role = title
    if (!role) return null

    const cleanKeyLines: { line: string; note: string }[] = []
    if (Array.isArray(item.keyLines)) {
      for (const key of item.keyLines) {
        const note = typeof key?.note === 'string' ? key.note.trim() : ''
        const rawLine = typeof key?.line === 'string' ? key.line.trim() : ''
        if (!note || !rawLine) continue
        // Split comma/semicolon lists like "L520, L522" and keep only verified in-range segments.
        const parts = rawLine.split(/\s*[,;，；]\s*/).filter(Boolean)
        for (const part of parts) {
          const parsed = parseInRangeKeyLine(part, block.startLine, block.endLine)
          if (parsed && cleanKeyLines.length < 5) {
            cleanKeyLines.push({ line: parsed.label, note })
          }
        }
      }
    }

    recoveredBlocks.push({
      ...item,
      title,
      role,
      keyLines: cleanKeyLines,
    })
  }

  const next = { ...value, blocks: recoveredBlocks }
  return validBlocks(next, batch) ? next : null
}
