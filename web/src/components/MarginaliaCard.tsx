import type { CSSProperties, FormEvent } from 'react'
import { memo, useState } from 'react'
import { renderMarkdownHtml } from '../lib/markdown'
import type { CodeSegment } from '../types'
import type { HighlightRange } from './reader/types'

export interface QaItem {
  question: string
  answer: string
  error?: boolean
}

export interface HoveredKeyLine {
  segKey: string
  idx: number
  startLine: number
  endLine: number
}

interface MarginaliaCardProps {
  seg: CodeSegment
  onAnalyzeSection: (line: number, force?: boolean) => void
  canAnalyzeSection: boolean
  isAnalyzing: boolean
  segKey: string
  accentColor: string
  codeFolded: boolean
  isLinkedActive: boolean
  highlightRange: HighlightRange | null
  hoveredKeyLine: HoveredKeyLine | null
  qaItems?: QaItem[]
  isAsking: boolean
  askInput: string
  registerCardEl: (segKey: string, el: HTMLDivElement | null) => void
  registerBadgeEl: (badgeKey: string, el: HTMLButtonElement | null) => void
  onHoverCard: (segKey: string | null) => void
  onHoverKeyLine: (info: HoveredKeyLine | null) => void
  onJumpToStart: (key: string, line: number) => void
  onClickKeyLine: (start: number, end: number) => void
  onOpenAsk: (segKey: string) => void
  onAskInputChange: (val: string) => void
  onCancelAsk: () => void
  onSubmitAsk?: (e: FormEvent, seg: CodeSegment, segKey: string) => void
}

export const MarginaliaCard = memo(function MarginaliaCard({
  seg,
  onAnalyzeSection,
  canAnalyzeSection,
  isAnalyzing,
  segKey,
  accentColor,
  codeFolded,
  isLinkedActive,
  highlightRange,
  hoveredKeyLine,
  qaItems = [],
  isAsking,
  askInput,
  registerCardEl,
  registerBadgeEl,
  onHoverCard,
  onHoverKeyLine,
  onJumpToStart,
  onClickKeyLine,
  onOpenAsk,
  onAskInputChange,
  onSubmitAsk,
  onCancelAsk,
}: MarginaliaCardProps) {
  const [manualCollapsed, setManualCollapsed] = useState(false)
  const [showPitfalls, setShowPitfalls] = useState(false)

  const isAskOpen = Boolean(onSubmitAsk)
  const jumpToStart = () => onJumpToStart(segKey, seg.startLine)
  const analyze = (force: boolean) => {
    jumpToStart()
    onAnalyzeSection(seg.startLine, force)
  }

  const isTrivial = seg.importance === 'trivial'
  const isCore = seg.importance === 'core'
  const isPending = Boolean(seg.pending)
  const keyLines = seg.keyLines || []
  const pitfalls = seg.pitfalls || []

  const isCollapsed = (codeFolded || manualCollapsed) && !isAskOpen

  const cardVars = {
    '--card-accent': accentColor,
  } as CSSProperties

  if (isTrivial && !isPending && qaItems.length === 0 && !isAskOpen) {
    return (
      <div
        ref={(el) => registerCardEl(segKey, el)}
        className={`rail-card-item ${isLinkedActive ? 'is-hovered' : ''}`}
        style={cardVars}
        onMouseEnter={() => onHoverCard(segKey)}
        onMouseLeave={() => onHoverCard(null)}
      >
        <button
          type="button"
          className="rail-trivial-pill"
          title={seg.note || seg.title}
          onClick={jumpToStart}
        >
          <span className="dot" style={{ background: accentColor }} />
          <span className="rail-trivial-title">{seg.title}</span>
          <span className="rail-trivial-lines">
            L{seg.startLine}–L{seg.endLine}
          </span>
        </button>
      </div>
    )
  }

  const groupTag = seg.parentGroup
    ? `${seg.parentGroup.symbol} · ${seg.parentGroup.partIndex}/${seg.parentGroup.partCount}`
    : null

  return (
    <div
      ref={(el) => registerCardEl(segKey, el)}
      className={`rail-card-item ${isLinkedActive ? 'is-hovered' : ''}`}
      style={cardVars}
      onMouseEnter={() => onHoverCard(segKey)}
      onMouseLeave={() => onHoverCard(null)}
    >
      <div className={`rail-card ${isCollapsed ? 'is-compact' : 'is-open'}`}>
        <div className="note-head">
          <button
            type="button"
            className="note-title-btn"
            title={`点击跳转左侧 L${seg.startLine}`}
            onClick={jumpToStart}
          >
            <span className="dot" style={{ background: accentColor }} />
            <span className="note-title-text">{seg.title}</span>
            {isCore && <span className="core-badge">核心</span>}
          </button>
          <div className="note-head-meta">
            {groupTag && !isCollapsed && (
              <span className="stage-badge" title={`所属 ${seg.parentGroup?.symbol}`}>
                {groupTag}
              </span>
            )}
            <button
              type="button"
              className="note-lines-btn"
              title={`定位到 L${seg.startLine}`}
              onClick={jumpToStart}
            >
              L{seg.startLine}–L{seg.endLine}
            </button>
            {!isPending && (
              <button
                type="button"
                className={`card-refresh-btn ${isAnalyzing ? 'is-spinning' : ''}`}
                disabled={!canAnalyzeSection || isAnalyzing}
                title={isAnalyzing ? '正在重新精读此段...' : '重新精读此段（刷新本段缓存）'}
                aria-label="重新精读此段"
                onClick={() => analyze(true)}
              >
                <svg width="11.5" height="11.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2.5V5.5H10.5"
                    stroke="currentColor"
                    strokeWidth="1.55"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            {!isPending && !codeFolded && (
              <button
                type="button"
                className="card-expand-btn"
                title={manualCollapsed ? '展开卡片' : '收起卡片'}
                aria-label={manualCollapsed ? '展开卡片' : '收起卡片'}
                onClick={() => setManualCollapsed((v) => !v)}
              >
                {manualCollapsed ? '▾' : '▴'}
              </button>
            )}
          </div>
        </div>

        {isPending ? (
          <div className="note-pending">
            {isAnalyzing ? (
              <>
                <span className="pending-dot" />
                <span className="pending-running-text">正在精读此段...</span>
              </>
            ) : (
              <>
                <span className="pending-label">待精读</span>
                <button
                  type="button"
                  className="section-read-btn"
                  disabled={!canAnalyzeSection}
                  onClick={() => analyze(false)}
                >
                  精读此段
                </button>
              </>
            )}
          </div>
        ) : !isCollapsed ? (
          <>
            {isAnalyzing && (
              <div className="note-refreshing-banner">
                <span className="pending-dot" />
                <span>正在重新精读此段...</span>
              </div>
            )}
            {seg.note && <p className="note-body">{seg.note}</p>}

            {seg.why && (
              <div className="note-why-clean">
                <span className="why-tag">设计意图</span>
                <span>{seg.why}</span>
              </div>
            )}

            {keyLines.length > 0 && (
              <ul className="key-lines">
                {keyLines.map((kl, idx) => {
                  const badgeKey = `${segKey}:${idx}`
                  const active =
                    highlightRange?.start === kl.startLine &&
                    highlightRange?.end === kl.endLine
                  const hovered =
                    hoveredKeyLine?.segKey === segKey && hoveredKeyLine?.idx === idx
                  return (
                    <li
                      key={idx}
                      className={hovered || active ? 'kl-row-active' : ''}
                      onMouseEnter={() =>
                        onHoverKeyLine({
                          segKey,
                          idx,
                          startLine: kl.startLine,
                          endLine: kl.endLine,
                        })
                      }
                      onMouseLeave={() =>
                        onHoverKeyLine(
                          hoveredKeyLine?.segKey === segKey && hoveredKeyLine?.idx === idx
                            ? null
                            : hoveredKeyLine,
                        )
                      }
                    >
                      <button
                        ref={(el) => registerBadgeEl(badgeKey, el)}
                        type="button"
                        className={`kl-badge ${active ? 'active' : hovered ? 'hovered' : ''}`}
                        title="悬停预览引导线，点击将左侧源码定位到对应行"
                        onClick={() => onClickKeyLine(kl.startLine, kl.endLine)}
                      >
                        {kl.line}
                      </button>
                      <span>{kl.note}</span>
                    </li>
                  )
                })}
              </ul>
            )}

            {!keyLines.length && seg.points && seg.points.length > 0 && (
              <ul className="note-points">
                {seg.points.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            )}

            <div className="rail-card-foot">
              <div className="rail-foot-actions">
                {pitfalls.length > 0 && (
                  <button
                    type="button"
                    className={`pitfall-toggle ${showPitfalls ? 'is-open' : ''}`}
                    onClick={() => setShowPitfalls((v) => !v)}
                  >
                    <span>⚠ {pitfalls.length} 个注意点</span>
                    <span className="pitfall-caret">{showPitfalls ? '▾' : '▸'}</span>
                  </button>
                )}
                {!isAskOpen && (
                  <button
                    type="button"
                    className="qa-trigger"
                    onClick={() => onOpenAsk(segKey)}
                  >
                    + 追问
                  </button>
                )}
              </div>

              {showPitfalls && pitfalls.length > 0 && (
                <ul className="pitfall-clean-list">
                  {pitfalls.map((p, idx) => (
                    <li key={idx}>{p}</li>
                  ))}
                </ul>
              )}

              {qaItems.length > 0 && (
                <div className="qa-list">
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
                </div>
              )}

              {onSubmitAsk && (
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
                  {isAsking && <button type="button" className="qa-send" onClick={onCancelAsk}>停止生成</button>}
                  <button
                    type="submit"
                    className="qa-send"
                    disabled={isAsking || !askInput.trim()}
                  >
                    {isAsking ? '思考中' : '问'}
                  </button>
                </form>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
})
