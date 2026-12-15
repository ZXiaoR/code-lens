import type { HomeAtlasResponse } from '../types'

const EXT_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#94a3b8']

function formatShare(count: number, total: number): string {
  if (count >= total) return '100%'
  const pct = (count / total) * 100
  if (pct < 1) return '<1%'
  if (pct >= 99.5) return '>99%'
  return `${Math.round(pct)}%`
}

export function LanguageStrip({ extensions, totalCodeFiles }: { extensions: HomeAtlasResponse['staticInfo']['facts']['extensions']; totalCodeFiles: number }) {
  if (!extensions.length || totalCodeFiles <= 0) return null
  const total = extensions.reduce((sum, item) => sum + item.count, 0) || totalCodeFiles
  const major = extensions.filter(item => (item.count / total) * 100 >= 1).slice(0, 4)
  const kept = major.length > 0 ? major : extensions.slice(0, 1)
  const keptNames = new Set(kept.map(item => item.name))
  const tail = extensions.filter(item => !keptNames.has(item.name))
  const tailCount = tail.reduce((sum, item) => sum + item.count, 0)

  const segments = [
    ...kept.map(item => ({
      name: item.name,
      count: item.count,
      title: `${item.name}：${item.count} 个源码文件`,
    })),
    ...(tail.length === 1
      ? [{
          name: tail[0].name,
          count: tail[0].count,
          title: `${tail[0].name}：${tail[0].count} 个源码文件`,
        }]
      : tailCount > 0
        ? [{
            name: '其他',
            count: tailCount,
            title: `其他（${tail.map(item => `${item.name} ${item.count}`).join('、')}）：共 ${tailCount} 个源码文件`,
          }]
        : []),
  ]

  return (
    <div className="facts-langs" aria-label="源码类型构成">
      <div className="facts-lang-bar" aria-hidden="true">
        {segments.map((seg, i) => (
          <span
            key={seg.name}
            title={seg.title}
            style={{
              flex: `${seg.count} 0 3px`,
              background: EXT_COLORS[i % EXT_COLORS.length],
            }}
          />
        ))}
      </div>
      <div className="facts-lang-items">
        {segments.map((seg, i) => (
          <span key={seg.name} className="facts-lang-item" title={seg.title}>
            <i style={{ background: EXT_COLORS[i % EXT_COLORS.length] }} aria-hidden="true" />
            <code>{seg.name}</code>
            <b>{formatShare(seg.count, total)}</b>
          </span>
        ))}
      </div>
    </div>
  )
}
