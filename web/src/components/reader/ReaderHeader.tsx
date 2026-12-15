import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { FileResponse } from '../../types'
import type { CodeReaderProps } from './types'
import { formatUsage, type ReadingProgress } from './readingState'

interface HeaderProps {
  file: FileResponse
  reading: ReadingProgress
  actions: Pick<CodeReaderProps, 'canGoBack' | 'onGoBack' | 'statusKind' | 'statusText' | 'isBusy' | 'canCancel' | 'onCancel' | 'ollamaReady' | 'recommendedModel' | 'onRunGuide' | 'onRunFull'>
  tools: {
    isMarkdown: boolean; mdMode: 'preview' | 'source'; setMdMode: Dispatch<SetStateAction<'preview' | 'source'>>
    searchOpen: boolean; setSearchOpen: Dispatch<SetStateAction<boolean>>; setSearchFocusSeq: Dispatch<SetStateAction<number>>
    canFoldAny: boolean; isAllFolded: boolean; toggleFoldAll: () => void
    hasNotes: boolean; showNotes: boolean; setShowNotes: Dispatch<SetStateAction<boolean>>
  }
}
export function ReaderHeader({ file, reading, actions, tools }: HeaderProps) {
  const { ann, hasGuide, completedCount, totalCount, isFullComplete } = reading
  const needsSummary = totalCount > 0 && completedCount === totalCount && !isFullComplete
  const { canGoBack, onGoBack, statusKind, statusText, isBusy, canCancel, onCancel, ollamaReady, recommendedModel, onRunGuide, onRunFull } = actions
  const { isMarkdown, mdMode, setMdMode, searchOpen, setSearchOpen, setSearchFocusSeq, canFoldAny, isAllFolded, toggleFoldAll, hasNotes, showNotes, setShowNotes } = tools
  const modelDisabledHint = `请先准备本地模型 (ollama pull ${recommendedModel})`
  const refreshMenuRef = useRef<HTMLDivElement>(null)
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false)
  useEffect(() => { setRefreshMenuOpen(false) }, [file.path])
  useEffect(() => {
    if (!refreshMenuOpen) return
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (refreshMenuRef.current && !refreshMenuRef.current.contains(e.target as Node)) {
        setRefreshMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRefreshMenuOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [refreshMenuOpen])

  return (
    <div className="file-head">
      <div className="file-head-left">
        {canGoBack && (
          <button
            type="button"
            className="back-btn"
            title="返回上一个文件"
            onClick={onGoBack}
          >
            ← 返回
          </button>
        )}
        <div className="file-path" title={file.path}>
          {file.path}
        </div>
        <span className="file-line-meta">{file.totalLines} 行</span>
        {!isMarkdown && file.parseStatus && file.parseStatus !== 'parsed' && (
          <span className="file-line-meta" title="部分结构可能无法识别，仍可查看源码和精读段落">
            {file.parseStatus === 'partial' ? '部分解析' : '文本切分'}
          </span>
        )}
      </div>
      <div className="file-head-right">
        {statusKind === 'error' && statusText && !isBusy && (
          <span className="status-pill error" title={statusText}>
            <span>{statusText}</span>
          </span>
        )}

        {isBusy ? (
          <span className="status-pill loading">
            <span className="status-pulse-dot" aria-hidden="true" />
            <span>{statusText || '正在生成...'}</span>
            {canCancel && onCancel && (
              <button
                type="button"
                className="pill-pause-btn"
                title="暂停当前任务（已读完的段落均已保存）"
                onClick={onCancel}
              >
                暂停
              </button>
            )}
          </span>
        ) : (
          <div className="file-actions">
            {!hasGuide && completedCount === 0 && (
              <>
                <button
                  type="button"
                  className="file-act-primary"
                  disabled={!ollamaReady}
                  title={!ollamaReady ? modelDisabledHint : '先看文件整体职责与主流程'}
                  onClick={() => onRunGuide(false)}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z" fill="currentColor" />
                  </svg>
                  <span>文件导览</span>
                </button>
                {totalCount > 0 && (
                  <button
                    type="button"
                    className="file-act-secondary"
                    disabled={!ollamaReady}
                    title={!ollamaReady ? modelDisabledHint : `逐段精读全部 ${totalCount} 个逻辑段落（支持随时暂停续读）`}
                    onClick={() => onRunFull(false)}
                  >
                    <span>全文精读</span>
                    <span className="act-count">{totalCount} 段</span>
                  </button>
                )}
              </>
            )}

            {!isFullComplete && (hasGuide || completedCount > 0) && (
              <>
                {!hasGuide && (
                  <button
                    type="button"
                    className="file-act-secondary"
                    disabled={!ollamaReady}
                    title={!ollamaReady ? modelDisabledHint : '生成文件整体职责与主流程导览'}
                    onClick={() => onRunGuide(false)}
                  >
                    <span>文件导览</span>
                  </button>
                )}
                {totalCount > 0 && (
                  <button
                    type="button"
                    className="file-act-primary"
                    disabled={!ollamaReady}
                    title={
                      !ollamaReady
                        ? modelDisabledHint
                        : needsSummary ? '已完成所有段落，仅汇总全文概览' : completedCount > 0
                          ? `从断点继续精读剩余 ${Math.max(0, totalCount - completedCount)} 段`
                          : `逐段精读全部 ${totalCount} 段（支持随时暂停）`
                    }
                    onClick={() => onRunFull(false)}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z" fill="currentColor" />
                    </svg>
                    <span>
                      {needsSummary ? '汇总全文概览' : completedCount > 0
                        ? `继续精读 (${completedCount}/${totalCount})`
                        : `全文精读 · ${totalCount} 段`}
                    </span>
                  </button>
                )}
              </>
            )}

            {isFullComplete && (
              <span
                className="status-pill cached"
                title={ann ? formatUsage(ann, file.cached) : '已完成全文精读'}
              >
                <span>✓ 全文已精读</span>
              </span>
            )}

            {(hasGuide || completedCount > 0) && (
              <div ref={refreshMenuRef} className="refresh-dropdown">
                <button
                  type="button"
                  className={`file-act-icon ${refreshMenuOpen ? 'is-open' : ''}`}
                  disabled={!ollamaReady}
                  title={
                    !ollamaReady
                      ? modelDisabledHint
                      : completedCount > 0
                        ? '刷新缓存 / 重新生成'
                        : '重新生成文件导览'
                  }
                  aria-label="刷新缓存"
                  onClick={() => {
                    if (completedCount === 0) {
                      onRunGuide(true)
                    } else {
                      setRefreshMenuOpen((v) => !v)
                    }
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2.5V5.5H10.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                {refreshMenuOpen && (
                  <div className="refresh-popover" role="menu">
                    <button
                      type="button"
                      className="refresh-item"
                      onClick={() => {
                        setRefreshMenuOpen(false)
                        onRunGuide(true)
                      }}
                    >
                      <span className="refresh-item-title">↻ 刷新文件导览</span>
                      <span className="refresh-item-desc">仅重算顶部导览，保留下方已读的 {completedCount} 段</span>
                    </button>
                    {totalCount > 0 && (
                      <button
                        type="button"
                        className="refresh-item is-danger-tint"
                        onClick={() => {
                          setRefreshMenuOpen(false)
                          onRunFull(true)
                        }}
                      >
                        <span className="refresh-item-title">✦ 重新精读全文</span>
                        <span className="refresh-item-desc">清空本文件旧缓存，从头精读全部 {totalCount} 段</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {isMarkdown && (
          <div className="reader-tools">
            <button
              type="button"
              className={`tool-btn ${mdMode === 'preview' ? 'is-active' : ''}`}
              onClick={() => setMdMode('preview')}
            >
              <span>预览</span>
            </button>
            <span className="tool-sep" aria-hidden="true" />
            <button
              type="button"
              className={`tool-btn ${mdMode === 'source' ? 'is-active' : ''}`}
              onClick={() => setMdMode('source')}
            >
              <span>源码</span>
            </button>
          </div>
        )}
        <div className="reader-tools">
          <button
            type="button"
            className={`tool-btn ${searchOpen && (!isMarkdown || mdMode === 'source') ? 'is-active' : ''}`}
            title="文件内搜索与函数跳转 (/ 或 ⌘F)"
            onClick={() => {
              if (isMarkdown && mdMode === 'preview') {
                setMdMode('source')
                setSearchOpen(true)
                setSearchFocusSeq((n) => n + 1)
              } else {
                setSearchOpen((v) => !v)
              }
            }}
          >
            <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.4" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.4 10.4L13.8 13.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span>搜索</span>
            <kbd className="kbd-hint">/</kbd>
          </button>
          {(!isMarkdown || mdMode === 'source') && canFoldAny && (
            <>
              <span className="tool-sep" aria-hidden="true" />
              <button
                type="button"
                className={`tool-btn ${isAllFolded ? 'is-active' : ''}`}
                title={isAllFolded ? '展开全部代码块 (F)' : '折叠全部代码块 (F)'}
                onClick={toggleFoldAll}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  {isAllFolded ? (
                    <>
                      <path d="M5 6L8 3L11 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M5 10L8 13L11 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  ) : (
                    <>
                      <path d="M5 3.5L8 6.5L11 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M5 12.5L8 9.5L11 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  )}
                </svg>
                <span>{isAllFolded ? '展开' : '折叠'}</span>
                <kbd className="kbd-hint">F</kbd>
              </button>
            </>
          )}
          {(!isMarkdown || mdMode === 'source') && hasNotes && (
            <>
              <span className="tool-sep" aria-hidden="true" />
              <button
                type="button"
                className={`tool-btn ${showNotes ? 'is-active' : ''}`}
                title={showNotes ? '隐藏右侧边注栏 (N)' : '显示右侧边注栏 (N)'}
                onClick={() => setShowNotes((v) => !v)}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M10 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
                  {showNotes && <rect x="10.5" y="3.2" width="2.8" height="9.6" rx="0.8" fill="currentColor" opacity="0.22" />}
                </svg>
                <span>边注</span>
                <kbd className="kbd-hint">N</kbd>
              </button>
            </>
          )}
        </div>
      </div>
    </div>

  )
}
