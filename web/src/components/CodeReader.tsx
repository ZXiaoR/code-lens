import type { CSSProperties, FormEvent, MouseEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { askAboutBlock } from '../api/client'
import { detectLanguage, highlightCodeLine } from '../lib/highlight'
import { computeFileIndentGuides } from '../lib/indentGuides'
import { isMarkdownPath, renderMarkdownHtml } from '../lib/markdown'
import { extractFileSymbols, linkifySymbolsInHtml } from '../lib/symbolJump'
import type { CodeSegment, FileAnnotation, FileResponse } from '../types'
import { SegmentBlock, type QaItem } from './SegmentBlock'

interface CodeReaderProps {
  file: FileResponse | null
  provider: string
  statusText: string
  statusKind: '' | 'cached' | 'loading' | 'error'
  canCancel?: boolean
  onCancel?: () => void
  canGoBack: boolean
  onGoBack: () => void
  onClickImport: (spec: string) => void
  onClickSymbol: (spec: string, symbol: string) => void
  jumpTarget?: { symbol: string; seq: number } | null
  onAddTokens: (tokens: number) => void
}

function formatUsage(ann: FileAnnotation, isCached: boolean): string {
  const u = ann.usage
  const prefix = isCached ? '缓存命中 (0 tokens)' : '本次生成'
  if (!u) return `${prefix} · ${ann.provider}`
  const approx = u.estimated ? '~' : ''
  const sec = ann.elapsedMs ? ` · ${(ann.elapsedMs / 1000).toFixed(1)}s` : ''
  return `${prefix} · ${ann.provider} · ${approx}${u.input.toLocaleString()} in / ${approx}${u.output.toLocaleString()} out${sec}`
}

export function CodeReader({
  file,
  provider,
  statusText,
  statusKind,
  canCancel,
  onCancel,
  canGoBack,
  onGoBack,
  onClickImport,
  onClickSymbol,
  jumpTarget,
  onAddTokens,
}: CodeReaderProps) {
  const readerRef = useRef<HTMLElement>(null)
  const [showNotes, setShowNotes] = useState(true)
  const [noteWidth, setNoteWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('code-lens:noteWidth'))
    return Number.isFinite(saved) && saved >= 220 && saved <= 680 ? saved : 340
  })
  const [isDragging, setIsDragging] = useState(false)
  const [foldedBlocks, setFoldedBlocks] = useState<Set<string>>(new Set())
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null)

  const [openAskKey, setOpenAskKey] = useState<string | null>(null)
  const [askInput, setAskInput] = useState('')
  const [askingKey, setAskingKey] = useState<string | null>(null)
  const [qaBySeg, setQaBySeg] = useState<Record<string, QaItem[]>>({})
  const [mdMode, setMdMode] = useState<'preview' | 'source'>('preview')

  const startResize = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = noteWidth
    setIsDragging(true)

    const onMove = (ev: globalThis.MouseEvent) => {
      const delta = startX - ev.clientX
      const next = Math.max(220, Math.min(680, startW + delta))
      setNoteWidth(next)
    }

    const onUp = () => {
      setIsDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    localStorage.setItem('code-lens:noteWidth', String(noteWidth))
  }, [noteWidth])

  const lines = useMemo(() => (file ? file.content.split('\n') : []), [file?.content])
  const language = useMemo(() => (file ? detectLanguage(file.path) : null), [file?.path])
  const symbolIndex = useMemo(
    () => (file ? extractFileSymbols(file.content) : null),
    [file?.content],
  )
  const highlightedLines = useMemo(
    () =>
      lines.map((line, i) => {
        const base = highlightCodeLine(line, language)
        return symbolIndex ? linkifySymbolsInHtml(base, i + 1, symbolIndex) : base
      }),
    [lines, language, symbolIndex],
  )
  const indentGuides = useMemo(() => computeFileIndentGuides(lines), [lines])

  const scrollToLine = (targetLine: number) => {
    // Unfold any folded segment containing targetLine
    const seg = file?.annotation?.segments.find(
      (s) => targetLine >= s.startLine && targetLine <= s.endLine,
    )
    if (seg) {
      const segKey = `${seg.startLine}-${seg.endLine}`
      setFoldedBlocks((prev) => {
        if (!prev.has(segKey)) return prev
        const next = new Set(prev)
        next.delete(segKey)
        return next
      })
    }
    setHighlightRange({ start: targetLine, end: targetLine })
    requestAnimationFrame(() => {
      const el = readerRef.current?.querySelector<HTMLElement>(`[data-line="${targetLine}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }

  const handleCodeClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const link = target.closest('.import-link') as HTMLElement | null
    if (link?.dataset.spec) {
      e.stopPropagation()
      onClickImport(link.dataset.spec)
      return
    }
    const symEl = target.closest('.sym-link') as HTMLElement | null
    if (symEl?.dataset.sym && symbolIndex) {
      const sym = symEl.dataset.sym
      const explicitSpec = symEl.dataset.spec
      if (explicitSpec) {
        e.stopPropagation()
        onClickSymbol(explicitSpec, sym)
        return
      }
      const localLine = symbolIndex.localDefs.get(sym)
      if (localLine) {
        e.stopPropagation()
        scrollToLine(localLine)
        return
      }
      const imp = symbolIndex.importedDefs.get(sym)
      if (imp) {
        e.stopPropagation()
        onClickSymbol(imp.spec, imp.exportedName)
        return
      }
    }

    // Go same-package sibling file fallback: clicking a function call `foo(...)` not defined locally
    if (file?.path.endsWith('.go') && target.classList.contains('hljs-title')) {
      const ident = (target.textContent || '').trim()
      if (/^[A-Za-z_]\w{2,}$/.test(ident) && !symbolIndex?.localDefs.has(ident)) {
        e.stopPropagation()
        onClickSymbol('@go-sibling', ident)
      }
    }
  }

  const isMarkdown = useMemo(() => (file ? isMarkdownPath(file.path) : false), [file?.path])
  const renderedMarkdown = useMemo(() => {
    if (!file || !isMarkdown || mdMode !== 'preview') return ''
    return renderMarkdownHtml(file.content)
  }, [file, isMarkdown, mdMode])

  const handleMarkdownClick = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement
    const anchor = target.closest('a') as HTMLAnchorElement | null
    if (!anchor) return
    const href = (anchor.getAttribute('href') || '').trim()
    if (!href) return

    e.preventDefault()
    if (/^(?:https?:|mailto:)/i.test(href)) {
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1))
      const el = readerRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    // Relative repo file link
    const cleanPath = href.split('#')[0].split('?')[0].trim()
    if (!cleanPath) return
    const spec =
      cleanPath.startsWith('.') || cleanPath.startsWith('@/') || cleanPath.startsWith('~/')
        ? cleanPath
        : `./${cleanPath}`
    onClickImport(spec)
  }

  useEffect(() => {
    if (readerRef.current) readerRef.current.scrollTop = 0
    setFoldedBlocks(new Set())
    setHighlightRange(null)
    setOpenAskKey(null)
    setAskInput('')
    setQaBySeg({})
    setMdMode('preview')
  }, [file?.path])

  useEffect(() => {
    if (isMarkdown && statusKind === 'loading') {
      setMdMode('source')
    }
  }, [isMarkdown, statusKind])

  useEffect(() => {
    if (!jumpTarget || !symbolIndex) return
    const targetLine = symbolIndex.localDefs.get(jumpTarget.symbol)
    if (targetLine) {
      scrollToLine(targetLine)
    }
  }, [jumpTarget, symbolIndex])

  const handleSubmitAsk = async (e: FormEvent, seg: CodeSegment, segKey: string) => {
    e.preventDefault()
    const q = askInput.trim()
    if (!q || !file || askingKey) return
    setAskingKey(segKey)
    setAskInput('')
    try {
      const res = await askAboutBlock({
        path: file.path,
        startLine: seg.startLine,
        endLine: seg.endLine,
        blockTitle: seg.title,
        fileSummary: file.annotation?.summary || '',
        fileFlow: file.annotation?.flow || '',
        question: q,
        provider,
      })
      if (res.usage?.total) onAddTokens(res.usage.total)
      setQaBySeg((prev) => ({
        ...prev,
        [segKey]: [...(prev[segKey] || []), { question: q, answer: res.answer, elapsedMs: res.elapsedMs }],
      }))
    } catch (err) {
      setQaBySeg((prev) => ({
        ...prev,
        [segKey]: [
          ...(prev[segKey] || []),
          { question: q, answer: err instanceof Error ? err.message : String(err), error: true },
        ],
      }))
    } finally {
      setAskingKey(null)
    }
  }

  const handleClickKeyLine = (segKey: string, start: number, end: number) => {
    setFoldedBlocks((prev) => {
      if (!prev.has(segKey)) return prev
      const next = new Set(prev)
      next.delete(segKey)
      return next
    })
    setHighlightRange((prev) =>
      prev && prev.start === start && prev.end === end ? null : { start, end },
    )
  }

  const toggleFold = (key: string) => {
    setFoldedBlocks((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const ann = file?.annotation ?? null
  const allSegmentKeys = useMemo(
    () => ann?.segments.map((s) => `${s.startLine}-${s.endLine}`) ?? [],
    [ann?.segments],
  )
  const isAllFolded =
    allSegmentKeys.length > 0 && allSegmentKeys.every((k) => foldedBlocks.has(k))

  const toggleFoldAll = () => {
    if (allSegmentKeys.length === 0) return
    if (isAllFolded) setFoldedBlocks(new Set())
    else setFoldedBlocks(new Set(allSegmentKeys))
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        if (e.key === 'Escape') {
          setOpenAskKey(null)
          target.blur()
        }
        return
      }

      if (e.key === 'Escape') {
        setHighlightRange(null)
        setOpenAskKey(null)
        return
      }

      if (allSegmentKeys.length === 0) return

      const lower = e.key.toLowerCase()
      if (lower === 'f') {
        e.preventDefault()
        setFoldedBlocks((prev) =>
          allSegmentKeys.every((k) => prev.has(k)) ? new Set() : new Set(allSegmentKeys),
        )
      } else if (lower === 'n') {
        e.preventDefault()
        setShowNotes((v) => !v)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [allSegmentKeys])

  if (!file) {
    return (
      <main ref={readerRef} className="reader">
        <div className="empty-state">
          <h2>从左侧任选一个源码文件</h2>
          <p>
            完整源码会立即铺开，并按需调用本地 Ollama 模型在右侧贴上逻辑分区边注；同一文件内容会自动哈希缓存，二次打开秒出结果。
          </p>
        </div>
      </main>
    )
  }

  const pillText = statusText
    ? statusText
    : ann
      ? formatUsage(ann, file.cached)
      : `未分析 · ${file.totalLines} 行`
  const pillClass = statusText ? statusKind : ann ? 'cached' : ''

  return (
    <main ref={readerRef} className={`reader ${isDragging ? 'resizing' : ''}`}>
      <div
        className="file-card"
        style={{ '--note-width': `${noteWidth}px` } as CSSProperties}
      >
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
            <div>
              <div className="file-path">{file.path}</div>
              {ann?.summary && <div className="file-summary">{ann.summary}</div>}
              {ann?.flow && <div className="file-flow">主流程：{ann.flow}</div>}
            </div>
          </div>
          <div className="file-head-right">
            <span className={`status-pill ${pillClass}`}>
              <span>{pillText}</span>
              {canCancel && onCancel && (
                <button
                  type="button"
                  className="pill-cancel-btn"
                  title="停止解读当前文件"
                  aria-label="停止解读"
                  onClick={onCancel}
                >
                  ×
                </button>
              )}
            </span>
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
            {(!isMarkdown || mdMode === 'source') && ann && ann.segments.length > 0 && (
              <div className="reader-tools">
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
              </div>
            )}
          </div>
        </div>

        {isMarkdown && mdMode === 'preview' ? (
          <article
            className="md-body"
            onClick={handleMarkdownClick}
            dangerouslySetInnerHTML={{ __html: renderedMarkdown }}
          />
        ) : ann && ann.segments.length > 0 ? (
          ann.segments.map((seg) => {
            const segKey = `${seg.startLine}-${seg.endLine}`
            return (
              <SegmentBlock
                key={segKey}
                seg={seg}
                segKey={segKey}
                lines={lines}
                highlightedLines={highlightedLines}
                indentUnit={indentGuides.unit}
                indentLevels={indentGuides.levels}
                showNotes={showNotes}
                noteWidth={noteWidth}
                isFolded={foldedBlocks.has(segKey)}
                highlightRange={highlightRange}
                qaItems={qaBySeg[segKey] || []}
                isAskOpen={openAskKey === segKey}
                isAsking={askingKey === segKey}
                askInput={askInput}
                onToggleFold={toggleFold}
                onCodeClick={handleCodeClick}
                onStartResize={startResize}
                onClickKeyLine={handleClickKeyLine}
                onOpenAsk={(k) => {
                  setOpenAskKey(k)
                  setAskInput('')
                }}
                onAskInputChange={setAskInput}
                onSubmitAsk={(e, s, k) => void handleSubmitAsk(e, s, k)}
              />
            )
          })
        ) : (
          <div className="segment plain">
            <div className="code-pane" onClick={handleCodeClick}>
              {lines.map((_line, i) => {
                const lineNum = i + 1
                const levelCount = indentGuides.levels[i] ?? 0
                const isHighlighted =
                  highlightRange !== null &&
                  lineNum >= highlightRange.start &&
                  lineNum <= highlightRange.end
                return (
                  <div
                    key={lineNum}
                    data-line={lineNum}
                    className={`code-line ${isHighlighted ? 'line-highlight' : ''}`}
                  >
                    <span className="ln">{lineNum}</span>
                    <span className="code-text">
                      {levelCount > 0 && (
                        <span className="indent-guides" aria-hidden="true">
                          {Array.from({ length: levelCount }, (_, lvl) => (
                            <span
                              key={lvl}
                              className="indent-guide-bar"
                              style={{ left: `${lvl * indentGuides.unit}ch` }}
                            />
                          ))}
                        </span>
                      )}
                      <span
                        dangerouslySetInnerHTML={{ __html: highlightedLines[i] ?? '' }}
                      />
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
