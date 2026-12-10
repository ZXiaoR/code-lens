import type { CSSProperties, FormEvent, MouseEvent } from 'react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { renderMarkdownHtml } from '../lib/markdown'
import type { CodeSegment } from '../types'

export interface QaItem {
  question: string
  answer: string
  elapsedMs?: number
  error?: boolean
}

interface HighlightRange {
  start: number
  end: number
}

interface ConnectorGeom {
  width: number
  height: number
  bracketPath: string
  connectorPath: string
  dotX: number
  dotY: number
  pinned: boolean
}

interface SegmentBlockProps {
  seg: CodeSegment
  segKey: string
  lines: string[]
  highlightedLines: string[]
  indentUnit: number
  indentLevels: number[]
  showNotes: boolean
  noteWidth: number
  isFolded: boolean
  highlightRange: HighlightRange | null
  qaItems: QaItem[]
  isAskOpen: boolean
  isAsking: boolean
  askInput: string
  onToggleFold: (segKey: string) => void
  onCodeClick: (e: MouseEvent<HTMLDivElement>) => void
  onStartResize: (e: MouseEvent<HTMLDivElement>) => void
  onClickKeyLine: (segKey: string, start: number, end: number) => void
  onOpenAsk: (segKey: string) => void
  onAskInputChange: (val: string) => void
  onSubmitAsk: (e: FormEvent, seg: CodeSegment, segKey: string) => void
}

function buildConnectorGeometry(
  segEl: HTMLDivElement,
  noteEl: HTMLElement,
  badgeEl: HTMLElement,
  startLine: number,
  endLine: number,
  pinned: boolean,
): ConnectorGeom | null {
  const firstEl = segEl.querySelector<HTMLElement>(`[data-line="${startLine}"]`)
  const lastEl = segEl.querySelector<HTMLElement>(`[data-line="${endLine}"]`)
  if (!firstEl || !lastEl) return null

  const segRect = segEl.getBoundingClientRect()
  const firstRect = firstEl.getBoundingClientRect()
  const lastRect = lastEl.getBoundingClientRect()
  const noteRect = noteEl.getBoundingClientRect()
  const badgeRect = badgeEl.getBoundingClientRect()

  const codeTop = firstRect.top - segRect.top
  const codeBottom = lastRect.bottom - segRect.top
  const codeMidY = (codeTop + codeBottom) / 2

  const dividerX = noteRect.left - segRect.left
  const bracketX = dividerX - 2
  const endX = Math.max(dividerX + 4, badgeRect.left - segRect.left - 4)
  const badgeMidY = (badgeRect.top + badgeRect.bottom) / 2 - segRect.top

  const bTop = codeTop + 2
  const bBot = Math.max(bTop + 4, codeBottom - 2)
  const bracketPath = `M ${bracketX - 5} ${bTop} L ${bracketX} ${bTop} L ${bracketX} ${bBot} L ${bracketX - 5} ${bBot}`

  let connectorPath: string
  const dy = badgeMidY - codeMidY
  if (Math.abs(dy) < 1.5) {
    connectorPath = `M ${bracketX} ${codeMidY} L ${endX} ${badgeMidY}`
  } else {
    const dir = dy > 0 ? 1 : -1
    const elbowX = dividerX + Math.max(3, Math.min(8, (endX - dividerX) * 0.48))
    const r = Math.max(
      0,
      Math.min(6, Math.abs(dy) / 2, Math.abs(elbowX - bracketX), Math.abs(endX - elbowX)),
    )
    connectorPath = [
      `M ${bracketX} ${codeMidY}`,
      `L ${elbowX - r} ${codeMidY}`,
      `Q ${elbowX} ${codeMidY} ${elbowX} ${codeMidY + dir * r}`,
      `L ${elbowX} ${badgeMidY - dir * r}`,
      `Q ${elbowX} ${badgeMidY} ${elbowX + r} ${badgeMidY}`,
      `L ${endX} ${badgeMidY}`,
    ].join(' ')
  }

  return {
    width: segRect.width,
    height: segRect.height,
    bracketPath,
    connectorPath,
    dotX: endX,
    dotY: badgeMidY,
    pinned,
  }
}

export function SegmentBlock({
  seg,
  segKey,
  lines,
  highlightedLines,
  indentUnit,
  indentLevels,
  showNotes,
  noteWidth,
  isFolded,
  highlightRange,
  qaItems,
  isAskOpen,
  isAsking,
  askInput,
  onToggleFold,
  onCodeClick,
  onStartResize,
  onClickKeyLine,
  onOpenAsk,
  onAskInputChange,
  onSubmitAsk,
}: SegmentBlockProps) {
  const segRef = useRef<HTMLDivElement>(null)
  const noteRef = useRef<HTMLElement>(null)
  const badgeRefs = useRef<Record<number, HTMLButtonElement | null>>({})

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [geom, setGeom] = useState<ConnectorGeom | null>(null)

  const keyLines = seg.keyLines || []
  const pinnedIdx =
    highlightRange !== null
      ? keyLines.findIndex(
          (kl) => kl.startLine === highlightRange.start && kl.endLine === highlightRange.end,
        )
      : -1

  const activeIdx = hoveredIdx !== null ? hoveredIdx : pinnedIdx >= 0 ? pinnedIdx : null
  const activeKeyLine = activeIdx !== null ? keyLines[activeIdx] : null
  const isPinnedActive = hoveredIdx === null && pinnedIdx >= 0

  const measureConnector = useCallback(() => {
    if (!showNotes || isFolded || activeIdx === null || !activeKeyLine) {
      setGeom(null)
      return
    }
    const segEl = segRef.current
    const noteEl = noteRef.current
    const badgeEl = badgeRefs.current[activeIdx]
    if (!segEl || !noteEl || !badgeEl) {
      setGeom(null)
      return
    }
    setGeom(
      buildConnectorGeometry(
        segEl,
        noteEl,
        badgeEl,
        activeKeyLine.startLine,
        activeKeyLine.endLine,
        isPinnedActive,
      ),
    )
  }, [showNotes, isFolded, activeIdx, activeKeyLine, isPinnedActive])

  useLayoutEffect(() => {
    measureConnector()
    const segEl = segRef.current
    if (!segEl || !showNotes || isFolded || activeIdx === null) return

    const ro = new ResizeObserver(() => measureConnector())
    ro.observe(segEl)
    return () => ro.disconnect()
  }, [measureConnector, noteWidth, showNotes, isFolded, activeIdx, qaItems.length, isAskOpen])

  const slice = lines.slice(seg.startLine - 1, seg.endLine)
  const firstNonEmptyOffset = Math.max(
    0,
    slice.findIndex((l) => l.trim().length > 0),
  )
  const previewLineNum = seg.startLine + firstNonEmptyOffset
  const hiddenCount = Math.max(0, slice.length - 1)

  const style = {
    '--seg-color': seg.color || '#4f46e5',
    '--seg-tint': seg.tint || '#f8fafc',
  } as CSSProperties

  const isTrivial = seg.importance === 'trivial'
  const isCore = seg.importance === 'core'
  const isPending = Boolean(seg.pending)

  const previewRange = hoveredIdx !== null && keyLines[hoveredIdx]
    ? { start: keyLines[hoveredIdx].startLine, end: keyLines[hoveredIdx].endLine }
    : null

  return (
    <div
      ref={segRef}
      className={`segment ${showNotes ? '' : 'plain'} ${isFolded ? 'folded' : ''} ${isTrivial ? 'is-trivial' : ''}`}
      style={style}
    >
      <div className="code-pane" onClick={onCodeClick}>
        {isFolded ? (
          <div className="code-line folded-row" onClick={() => onToggleFold(segKey)}>
            <button type="button" className="fold-gutter-btn" title="展开此代码块">
              ▸
            </button>
            <span className="ln">{previewLineNum}</span>
            <span className="code-text">
              <span
                dangerouslySetInnerHTML={{
                  __html: highlightedLines[previewLineNum - 1] ?? '',
                }}
              />
              {hiddenCount > 0 && (
                <span className="fold-pill">… 展开 {hiddenCount} 行</span>
              )}
            </span>
          </div>
        ) : (
          slice.map((_line, i) => {
            const lineNum = seg.startLine + i
            const isHighlighted =
              highlightRange !== null &&
              lineNum >= highlightRange.start &&
              lineNum <= highlightRange.end
            const isPreviewed =
              !isHighlighted &&
              previewRange !== null &&
              lineNum >= previewRange.start &&
              lineNum <= previewRange.end
            const levelCount = indentLevels[lineNum - 1] ?? 0

            return (
              <div
                key={lineNum}
                data-line={lineNum}
                className={`code-line ${isHighlighted ? 'line-highlight' : isPreviewed ? 'line-preview' : ''}`}
              >
                {i === firstNonEmptyOffset ? (
                  <button
                    type="button"
                    className="fold-gutter-btn"
                    title="折叠此代码块"
                    onClick={() => onToggleFold(segKey)}
                  >
                    ▾
                  </button>
                ) : (
                  <span className="fold-gutter-spacer" />
                )}
                <span className="ln">{lineNum}</span>
                <span className="code-text">
                  {levelCount > 0 && (
                    <span className="indent-guides" aria-hidden="true">
                      {Array.from({ length: levelCount }, (_, lvl) => (
                        <span
                          key={lvl}
                          className="indent-guide-bar"
                          style={{ left: `${lvl * indentUnit}ch` }}
                        />
                      ))}
                    </span>
                  )}
                  <span
                    dangerouslySetInnerHTML={{
                      __html: highlightedLines[lineNum - 1] ?? '',
                    }}
                  />
                </span>
              </div>
            )
          })
        )}
      </div>

      {showNotes && (
        <aside ref={noteRef} className="margin-note">
          <div
            className="resize-handle"
            title="左右拖动调整源码与边注宽度"
            onMouseDown={onStartResize}
          />
          <div className="note-head">
            <button
              type="button"
              className="note-title-btn"
              title={isFolded ? '展开左侧代码' : '折叠左侧代码'}
              onClick={() => onToggleFold(segKey)}
            >
              <span className="dot" style={{ background: seg.color || '#4f46e5' }} />
              <span>{seg.title}</span>
              {isCore && <span className="core-badge">核心</span>}
            </button>
            <span className="note-lines">
              L{seg.startLine}–L{seg.endLine}
            </span>
          </div>
          {isPending ? (
            <div className="note-pending">
              <span className="pending-dot" />
              <span>正在深度解读这一块...</span>
            </div>
          ) : (
            <>
              {seg.note && <p className="note-body">{seg.note}</p>}
          {!isFolded && seg.why && (
            <div className="note-why">
              <span className="why-tag">为什么</span>
              <span>{seg.why}</span>
            </div>
          )}
          {!isFolded && keyLines.length > 0 && (
            <ul className="key-lines">
              {keyLines.map((kl, idx) => {
                const active =
                  highlightRange?.start === kl.startLine &&
                  highlightRange?.end === kl.endLine
                const hovered = hoveredIdx === idx
                return (
                  <li
                    key={idx}
                    className={hovered || active ? 'kl-row-active' : ''}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx((cur) => (cur === idx ? null : cur))}
                  >
                    <button
                      ref={(el) => {
                        badgeRefs.current[idx] = el
                      }}
                      type="button"
                      className={`kl-badge ${active ? 'active' : hovered ? 'hovered' : ''}`}
                      title="悬停预览引导线，点击锁定高亮左侧对应代码行"
                      onClick={() => onClickKeyLine(segKey, kl.startLine, kl.endLine)}
                    >
                      {kl.line}
                    </button>
                    <span>{kl.note}</span>
                  </li>
                )
              })}
            </ul>
          )}
          {!isFolded && seg.pitfalls && seg.pitfalls.length > 0 && (
            <div className="note-pitfalls">
              {seg.pitfalls.map((p, idx) => (
                <div key={idx} className="pitfall-item">
                  <span>⚠</span>
                  <span>{p}</span>
                </div>
              ))}
            </div>
          )}
          {!isFolded && !keyLines.length && seg.points && seg.points.length > 0 && (
            <ul className="note-points">
              {seg.points.map((pt, idx) => (
                <li key={idx}>{pt}</li>
              ))}
            </ul>
          )}
          {!isFolded && !isPending && (
            <div className="qa-section">
              {qaItems.map((item, idx) => (
                <div key={idx} className={`qa-item ${item.error ? 'is-err' : ''}`}>
                  <div className="qa-q">Q: {item.question}</div>
                  {item.error ? (
                    <div className="qa-a">{item.answer}</div>
                  ) : (
                    <div
                      className="qa-a qa-md"
                      dangerouslySetInnerHTML={{ __html: renderMarkdownHtml(item.answer) }}
                    />
                  )}
                </div>
              ))}
              {isAskOpen ? (
                <form className="qa-form" onSubmit={(e) => onSubmitAsk(e, seg, segKey)}>
                  <input
                    type="text"
                    className="qa-input"
                    placeholder="追问这段代码（回车发送）..."
                    value={askInput}
                    disabled={isAsking}
                    autoFocus
                    onChange={(e) => onAskInputChange(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="qa-send"
                    disabled={isAsking || !askInput.trim()}
                  >
                    {isAsking ? '思考中' : '问'}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="qa-trigger"
                  onClick={() => onOpenAsk(segKey)}
                >
                  + 追问这段
                </button>
              )}
            </div>
          )}
            </>
          )}
        </aside>
      )}

      {geom && (
        <svg
          className={`guide-svg ${geom.pinned ? 'is-pinned' : 'is-preview'}`}
          width={geom.width}
          height={geom.height}
          viewBox={`0 0 ${geom.width} ${geom.height}`}
          aria-hidden="true"
        >
          <path className="guide-bracket" d={geom.bracketPath} />
          <path className="guide-connector" d={geom.connectorPath} />
          <circle className="guide-dot" cx={geom.dotX} cy={geom.dotY} r="2.8" />
        </svg>
      )}
    </div>
  )
}
