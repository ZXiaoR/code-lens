import type { CSSProperties } from 'react'
import { memo } from 'react'

interface CodeLineRowProps {
  lineNum: number
  html: string
  indentSpanCh: number
  canFold: boolean
  isFolded: boolean
  foldedHiddenCount: number
  rowClass: string
  accentColor?: string
  onToggleFold: (lineNum: number) => void
}

export const CodeLineRow = memo(function CodeLineRow({
  lineNum,
  html,
  indentSpanCh,
  canFold,
  isFolded,
  foldedHiddenCount,
  rowClass,
  accentColor,
  onToggleFold,
}: CodeLineRowProps) {
  return (
    <div
      data-line={lineNum}
      className={`code-line ${rowClass} ${accentColor ? 'has-seg-bar' : ''}`}
      style={accentColor ? ({ '--line-accent': accentColor } as CSSProperties) : undefined}
    >
      <span className="code-gutter">
        <span className="ln">{lineNum}</span>
        {canFold ? (
          <button
            type="button"
            className={`fold-gutter-btn ${isFolded ? 'is-folded' : ''}`}
            title={isFolded ? `展开 (${foldedHiddenCount} 行)` : '折叠代码块'}
            onClick={(e) => {
              e.stopPropagation()
              onToggleFold(lineNum)
            }}
          >
            {isFolded ? '▸' : '▾'}
          </button>
        ) : (
          <span className="fold-gutter-spacer" />
        )}
      </span>
      <span className="code-text">
        {indentSpanCh > 0 && (
          <span
            className="indent-guides"
            style={{ width: `${indentSpanCh}ch` }}
            aria-hidden="true"
          />
        )}
        <span dangerouslySetInnerHTML={{ __html: html }} />
        {isFolded && (
          <button
            type="button"
            className="fold-pill"
            title="点击展开"
            onClick={(e) => {
              e.stopPropagation()
              onToggleFold(lineNum)
            }}
          >
            … {foldedHiddenCount} 行
          </button>
        )}
      </span>
    </div>
  )
})
