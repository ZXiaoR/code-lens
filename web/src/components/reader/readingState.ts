import type { CodeSegment, FileAnnotation, FileResponse } from '../../types'
import { formatDuration } from '../../lib/format'

export function formatUsage(ann: FileAnnotation, isCached: boolean): string {
  const u = ann.usage
  const prefix = isCached ? '缓存命中 (0 tokens)' : '本次生成'
  if (!u) return `${prefix} · ${ann.provider}`
  const approx = u.estimated ? '~' : ''
  const dur = formatDuration(ann.elapsedMs)
  const sec = dur ? ` · ${dur}` : ''
  return `${prefix} · ${ann.provider} · ${approx}${u.input.toLocaleString()} in / ${approx}${u.output.toLocaleString()} out${sec}`
}

export function getReadingProgress(file: FileResponse, enrichedSegments: CodeSegment[]) {
  const ann = file.annotation
  const hasGuide = Boolean(ann?.summary || ann?.flow)
  const totalCount = ann?.totalCount ?? file.skeleton?.totalCount ?? enrichedSegments.filter(s => s.pending).length
  const completedCount = ann?.completedCount ?? 0
  const isFullComplete = Boolean(ann?.complete && ann?.overviewKind === 'full') || (hasGuide && totalCount === 0)
  return { ann, hasGuide, totalCount, completedCount, isFullComplete }
}
export type ReadingProgress = ReturnType<typeof getReadingProgress>
