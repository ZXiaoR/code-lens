import type { FileAnnotation } from '../../types'
import { formatUsage } from './readingState'

export function ReaderOverview({ ann, cached, totalCount, completedCount, onJump }: {
  ann: FileAnnotation | null; cached: boolean; totalCount: number; completedCount: number; onJump: (line: number, smooth?: boolean) => void
}) {
  return (
    <>
      {(ann?.summary || ann?.flow) && (
        <div className="file-overview">
          <div className="reading-progress">
            <span>
              {ann.overviewKind === 'quick' ? '文件导览' : '全文概览'}
              {totalCount > 0 && ` · 已精读 ${completedCount}/${totalCount} 段`}
            </span>
            <span className="reading-usage-meta">{formatUsage(ann, cached)}</span>
          </div>
          {ann.summary && <div className="file-summary">{ann.summary}</div>}
          {ann.flow && <div className="file-flow">主流程：{ann.flow}</div>}
          {Boolean(ann.guideEvidence?.length) && ann.overviewKind === 'quick' && (
            <div className="guide-evidence">代表源码：{ann.guideEvidence?.map((item) => (
              <button type="button" key={item.startLine} className="tool-btn" onClick={() => onJump(item.startLine, true)}>
                {item.symbol || '段落'} · L{item.startLine}
              </button>
            ))}</div>
          )}
        </div>
      )}

    </>
  )
}
