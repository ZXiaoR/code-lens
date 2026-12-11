export const OVERVIEW_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { summary: { type: 'string' }, flow: { type: 'string' } },
  required: ['summary', 'flow'],
}

export function blockSchema(ids) {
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

export function validBlocks(value, batch) {
  return Array.isArray(value?.blocks) && value.blocks.length === batch.length && batch.every((block) =>
    value.blocks.some((item) => item?.id === block.id && typeof item.title === 'string' && item.title.trim() &&
      typeof item.role === 'string' && item.role.trim() &&
      Array.isArray(item.keyLines) && item.keyLines.every((key) => {
        const match = String(key.line).match(/^L?(\d+)(?:\s*[-–~]\s*L?(\d+))?$/)
        return match && Number(match[1]) >= block.startLine &&
          Number(match[2] || match[1]) <= block.endLine && Number(match[2] || match[1]) >= Number(match[1])
      })))
}
