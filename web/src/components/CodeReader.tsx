import type { CSSProperties, MouseEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isMarkdownPath, renderMarkdownHtml } from '../lib/markdown'
import { EMPTY_SEARCH_MATCHES, FileSearchBar, type SearchMatchState } from './FileSearchBar'
import { MarginaliaCard, type HoveredKeyLine } from './MarginaliaCard'
import type { CodeReaderProps } from './reader/types'
import { useReaderSource } from './reader/useReaderSource'
import { useReaderFolding } from './reader/useReaderFolding'
import { useReaderSegments } from './reader/useReaderSegments'
import { useReaderQuestions } from './reader/useReaderQuestions'
import { useConnectorGeometry } from './reader/useConnectorGeometry'
import { useReaderResize } from './reader/useReaderResize'
import { ReaderHeader } from './reader/ReaderHeader'
import { ReaderOverview } from './reader/ReaderOverview'
import { ReaderCodeRows } from './reader/ReaderCodeRows'
import { getReadingProgress } from './reader/readingState'

export function CodeReader({
  file,
  provider,
  ollamaReady,
  recommendedModel,
  isBusy,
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
  onRunGuide,
  onRunFull,
  onAnalyzeSection,
  canAnalyzeSection,
  analyzingStartLine,
}: CodeReaderProps) {
  const mdRef = useRef<HTMLElement>(null)
  const handledJumpSeq = useRef<number | null>(null)
  const [showNotes, setShowNotes] = useState(true)
  const { noteWidth, isDragging, startResize } = useReaderResize()
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null)
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null)
  const [codeHoveredSegKey, setCodeHoveredSegKey] = useState<string | null>(null)
  const [selectedSegKey, setSelectedSegKey] = useState<string | null>(null)
  const [hoveredKeyLine, setHoveredKeyLine] = useState<HoveredKeyLine | null>(null)

  const { openAskKey, setOpenAskKey, askInput, setAskInput, askingKey, qaBySeg, cancelAsk, handleSubmitAsk } = useReaderQuestions(file, provider, onAddTokens)
  const [mdMode, setMdMode] = useState<'preview' | 'source'>('preview')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusSeq, setSearchFocusSeq] = useState(0)
  const [searchMatches, setSearchMatches] = useState<SearchMatchState>(EMPTY_SEARCH_MATCHES)

  const isMarkdown = !!file && isMarkdownPath(file.path)
  const preview = isMarkdown && mdMode === 'preview'
  const { lines, symbolIndex, highlightedLines, indentGuides, baseSegments } = useReaderSource(preview ? null : file)
  const { foldRanges, foldedLines, visibleLineSet, unfoldRange,
    toggleLineFold, canFoldAny, isAllFolded, toggleFoldAll } = useReaderFolding(file, lines, baseSegments)
  const { visibleCards, lineAccentByLine } = useReaderSegments({ baseSegments, symbolIndex, lines, foldRanges, visibleLineSet, showNotes })
  const activeLinkedKey = hoveredCardKey || codeHoveredSegKey || selectedSegKey
  const activeCardItem = useMemo(
    () => (activeLinkedKey ? visibleCards.find((c) => c.segKey === activeLinkedKey) ?? null : null),
    [activeLinkedKey, visibleCards],
  )

  const {
    splitRef,
    codePaneRef,
    railRef,
    svgRef,
    bracketRef,
    connectorRef,
    dotRef,
    cardElsRef,
    registerCardEl,
    registerBadgeEl,
    connectorGeom,
    scheduleMeasureConnector,
  } = useConnectorGeometry({
    filePath: file?.path, showNotes, visibleCards, hoveredKeyLine, highlightRange, activeCardItem, noteWidth, foldedLines, qaBySeg, openAskKey,
  })
  const scrollQuietUntilRef = useRef(0)
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null)

  const scrollToLine = useCallback(
    (targetLine: number, smooth = true) => {
      unfoldRange(targetLine, targetLine)
      if (smooth) {
        setHighlightRange({ start: targetLine, end: targetLine })
      }
      requestAnimationFrame(() => {
        const pane = codePaneRef.current
        const savedLeft = pane?.scrollLeft ?? 0
        const el = pane?.querySelector<HTMLElement>(`[data-line="${targetLine}"]`)
        el?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center', inline: 'nearest' })
        if (pane && pane.scrollLeft !== savedLeft) pane.scrollLeft = savedLeft
      })
    },
    [unfoldRange],
  )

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

    if (file?.path.endsWith('.go') && target.classList.contains('hljs-title')) {
      const ident = (target.textContent || '').trim()
      if (/^[A-Za-z_]\w{2,}$/.test(ident) && !symbolIndex?.localDefs.has(ident)) {
        e.stopPropagation()
        onClickSymbol('@go-sibling', ident)
        return
      }
    }

    // Clicking any code line scrolls the right marginalia pane directly to its explanation card!
    if (showNotes && visibleCards.length > 0 && !window.getSelection()?.toString()) {
      const row = target.closest<HTMLElement>('.code-line')
      const ln = row ? Number(row.dataset.line) : 0
      if (ln > 0) {
        const hit = visibleCards.find(
          (c) => ln >= c.seg.startLine && ln <= c.seg.endLine,
        )
        if (hit) {
          setSelectedSegKey(hit.segKey)
          cardElsRef.current[hit.segKey]?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
          })
        }
      }
    }
  }

  const renderedMarkdown = useMemo(() => {
    if (!file || !preview) return ''
    return renderMarkdownHtml(file.content)
  }, [file, preview])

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
      const el = mdRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    const cleanPath = href.split('#')[0].split('?')[0].trim()
    if (!cleanPath) return
    const spec =
      cleanPath.startsWith('.') || cleanPath.startsWith('@/') || cleanPath.startsWith('~/')
        ? cleanPath
        : `./${cleanPath}`
    onClickImport(spec)
  }

  useEffect(() => {
    if (mdRef.current) mdRef.current.scrollTop = 0
    handledJumpSeq.current = null
    scrollQuietUntilRef.current = 0
    lastMousePosRef.current = null
    setHighlightRange(null)
    setHoveredCardKey(null)
    setCodeHoveredSegKey(null)
    setSelectedSegKey(null)
    setHoveredKeyLine(null)
    setMdMode('preview')
    setSearchOpen(false)
    setSearchMatches(EMPTY_SEARCH_MATCHES)
  }, [file?.path])

  useEffect(() => {
    const el = codePaneRef.current
    if (!el || preview) return

    let lockedAxis: 'x' | 'y' | null = null
    let lastWheelTs = 0

    const onWheel = (e: globalThis.WheelEvent) => {
      if (e.ctrlKey || e.metaKey || !e.cancelable) return
      if (el.scrollWidth <= el.clientWidth + 1) return

      let dx = e.deltaX
      let dy = e.deltaY
      if (e.shiftKey && dx === 0 && dy !== 0) {
        dx = dy
        dy = 0
      }
      if (dx === 0 && dy === 0) return

      if (e.deltaMode === 1) {
        dx *= 20
        dy *= 20
      } else if (e.deltaMode === 2) {
        dx *= el.clientWidth
        dy *= el.clientHeight
      }

      const now = e.timeStamp || performance.now()
      if (now - lastWheelTs > 140 || lockedAxis === null) {
        lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y'
      } else if (lockedAxis === 'y' && Math.abs(dx) > Math.abs(dy) * 2.4 && Math.abs(dx) > 10) {
        lockedAxis = 'x'
      } else if (lockedAxis === 'x' && Math.abs(dy) > Math.abs(dx) * 2.4 && Math.abs(dy) > 10) {
        lockedAxis = 'y'
      }
      lastWheelTs = now

      e.preventDefault()
      if (lockedAxis === 'y') {
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
        el.scrollTop = Math.max(0, Math.min(maxTop, el.scrollTop + dy))
      } else {
        const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth)
        el.scrollLeft = Math.max(0, Math.min(maxLeft, el.scrollLeft + dx))
      }
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [file?.path, preview])

  useEffect(() => {
    if (isMarkdown && statusKind === 'loading') {
      setMdMode('source')
    }
  }, [isMarkdown, statusKind])

  // Streaming annotations rebuild fold ranges and scrollToLine. Apply each file jump only once.
  useEffect(() => {
    if (!jumpTarget || handledJumpSeq.current === jumpTarget.seq) return
    const targetLine = jumpTarget.line ?? (jumpTarget.symbol ? symbolIndex?.localDefs.get(jumpTarget.symbol) : undefined)
    if (targetLine && targetLine > 0 && targetLine <= lines.length) {
      handledJumpSeq.current = jumpTarget.seq
      scrollToLine(targetLine)
      const card = visibleCards.find(c => targetLine >= c.seg.startLine && targetLine <= c.seg.endLine)
      if (card) {
        setShowNotes(true)
        setSelectedSegKey(card.segKey)
        requestAnimationFrame(() => cardElsRef.current[card.segKey]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
      }
    }
  }, [file?.path, jumpTarget, symbolIndex, scrollToLine, lines.length, visibleCards])

  const handleClickKeyLine = (start: number, end: number) => {
    unfoldRange(start, end)
    const togglingOff =
      highlightRange !== null && highlightRange.start === start && highlightRange.end === end
    setHighlightRange(togglingOff ? null : { start, end })
    if (!togglingOff) {
      requestAnimationFrame(() => {
        const pane = codePaneRef.current
        const savedLeft = pane?.scrollLeft ?? 0
        const el = pane?.querySelector<HTMLElement>(`[data-line="${start}"]`)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
        if (pane && pane.scrollLeft !== savedLeft) pane.scrollLeft = savedLeft
      })
    }
  }

  const hasNotes = Boolean(baseSegments?.length)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (file && !preview) {
          e.preventDefault()
          setSearchOpen(true)
          setSearchFocusSeq((n) => n + 1)
        }
        return
      }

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
        setSelectedSegKey(null)
        setOpenAskKey(null)
        setSearchOpen(false)
        return
      }

      if (e.key === '/' && file) {
        e.preventDefault()
        if (preview) setMdMode('source')
        setSearchOpen(true)
        setSearchFocusSeq((n) => n + 1)
        return
      }

      if (preview) return
      const lower = e.key.toLowerCase()
      if (lower === 'f' && canFoldAny) {
        e.preventDefault()
        toggleFoldAll()
      } else if (lower === 'n' && hasNotes) {
        e.preventDefault()
        setShowNotes((v) => !v)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleFoldAll, canFoldAny, hasNotes, file, preview])

  if (!file) {
    return (
      <main className="reader">
        <div className="empty-state">
          <h2>从左侧任选一个源码文件</h2>
          <p>
            完整源码会立即铺开，并按需调用本地 Ollama 模型在右侧贴上逻辑分区边注；同一文件内容会自动哈希缓存，二次打开秒出结果。
          </p>
        </div>
      </main>
    )
  }

  const reading = getReadingProgress(file)
  const { ann, totalCount, completedCount } = reading

  return (
    <main className={`reader is-file-view ${isDragging ? 'resizing' : ''}`}>
      <div
        className="file-card is-split-card"
        style={{ '--note-width': `${noteWidth}px` } as CSSProperties}
      >
        <div className="file-top-fixed">
          <ReaderHeader file={file} reading={reading}
            actions={{ canGoBack, onGoBack, statusKind, statusText, isBusy, canCancel, onCancel, ollamaReady, recommendedModel, onRunGuide, onRunFull }}
            tools={{ isMarkdown, mdMode, setMdMode, searchOpen, setSearchOpen, setSearchFocusSeq, canFoldAny, isAllFolded, toggleFoldAll, hasNotes, showNotes, setShowNotes }}
          />

          <ReaderOverview ann={ann} cached={file.cached} totalCount={totalCount} completedCount={completedCount} onJump={scrollToLine} />

          <FileSearchBar
            open={searchOpen && !preview}
            focusSeq={searchFocusSeq}
            filePath={file.path}
            offsetForNotes={Boolean(showNotes && hasNotes)}
            lines={lines}
            symbols={symbolIndex?.outline ?? []}
            onActiveMatchChange={setSearchMatches}
            onJumpToLine={scrollToLine}
            onClose={() => setSearchOpen(false)}
          />
        </div>

        {preview ? (
          <article
            ref={mdRef}
            className="md-body is-scrollable-md"
            onClick={handleMarkdownClick}
            dangerouslySetInnerHTML={{ __html: renderedMarkdown }}
          />
        ) : (
          <div
            ref={splitRef}
            className="editor-split"
          >
            <div
              ref={codePaneRef}
              className="continuous-code-pane"
              style={{ '--indent-unit': indentGuides.unit } as CSSProperties}
              onClick={handleCodeClick}
              onScroll={() => {
                scrollQuietUntilRef.current = performance.now() + 140
                if (showNotes && hasNotes) scheduleMeasureConnector()
              }}
              onMouseMove={(e) => {
                if (!showNotes || visibleCards.length === 0) return
                const prevPos = lastMousePosRef.current
                lastMousePosRef.current = { x: e.clientX, y: e.clientY }
                if (
                  performance.now() < scrollQuietUntilRef.current ||
                  (prevPos !== null && prevPos.x === e.clientX && prevPos.y === e.clientY)
                ) {
                  return
                }
                const row = (e.target as HTMLElement).closest<HTMLElement>('.code-line')
                const ln = row ? Number(row.dataset.line) : 0
                if (!ln) {
                  setCodeHoveredSegKey((prev) => (prev === null ? prev : null))
                  return
                }
                const hit = visibleCards.find(
                  (c) => ln >= c.seg.startLine && ln <= c.seg.endLine,
                )
                const nextKey = hit ? hit.segKey : null
                setCodeHoveredSegKey((prev) => (prev === nextKey ? prev : nextKey))
              }}
              onMouseLeave={() => {
                lastMousePosRef.current = null
                setCodeHoveredSegKey(null)
              }}
            >
              <ReaderCodeRows {...{ lines, foldRanges, foldedLines, indentGuides, searchMatches, highlightRange, hoveredKeyLine,
                activeCardItem, lineAccentByLine, highlightedLines, toggleLineFold }} />
            </div>

            {showNotes && hasNotes && (
              <>
                <div
                  className="split-resize-handle"
                  title="左右拖动调整源码与边注宽度"
                  onMouseDown={startResize}
                />
                <aside
                  ref={railRef}
                  className="marginalia-rail"
                  onScroll={scheduleMeasureConnector}
                >
                  {visibleCards.map((item) => {
                    const jumpToStart = () => {
                      setSelectedSegKey(item.segKey)
                      scrollToLine(item.seg.startLine)
                    }
                    const isLinked =
                      hoveredCardKey === item.segKey ||
                      codeHoveredSegKey === item.segKey ||
                      selectedSegKey === item.segKey
                    return (
                      <MarginaliaCard
                        key={item.segKey}
                        seg={item.seg}
                        onAnalyzeSection={(force) => {
                          jumpToStart()
                          onAnalyzeSection(item.seg.startLine, force)
                        }}
                        canAnalyzeSection={canAnalyzeSection}
                        isAnalyzing={analyzingStartLine === item.seg.startLine}
                        segKey={item.segKey}
                        accentColor={item.accentColor}
                        codeFolded={item.codeFolded}
                        isLinkedActive={isLinked}
                        highlightRange={highlightRange}
                        hoveredKeyLine={hoveredKeyLine}
                        qaItems={qaBySeg[item.segKey] || []}
                        isAskOpen={openAskKey === item.segKey}
                        isAsking={askingKey === item.segKey}
                        askInput={askInput}
                        registerCardEl={registerCardEl}
                        registerBadgeEl={registerBadgeEl}
                        onHoverCard={setHoveredCardKey}
                        onHoverKeyLine={setHoveredKeyLine}
                        onJumpToStart={jumpToStart}
                        onClickKeyLine={handleClickKeyLine}
                        onOpenAsk={(k) => {
                          setSelectedSegKey(k)
                          setOpenAskKey(k)
                          setAskInput('')
                        }}
                        onCancelAsk={cancelAsk}
                        onAskInputChange={setAskInput}
                        onSubmitAsk={(e, s, k) => void handleSubmitAsk(e, s, k)}
                      />
                    )
                  })}
                </aside>
              </>
            )}

            {connectorGeom && (
              <svg
                ref={svgRef}
                className={`guide-svg is-${connectorGeom.kind}`}
                style={{ '--conn-color': connectorGeom.color } as CSSProperties}
                width={connectorGeom.width}
                height={connectorGeom.height}
                viewBox={`0 0 ${connectorGeom.width} ${connectorGeom.height}`}
                aria-hidden="true"
              >
                <path ref={bracketRef} className="guide-bracket" d={connectorGeom.bracketPath} />
                <path ref={connectorRef} className="guide-connector" d={connectorGeom.connectorPath} />
                <circle ref={dotRef} className="guide-dot" cx={connectorGeom.dotX} cy={connectorGeom.dotY} r="2.6" />
              </svg>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
