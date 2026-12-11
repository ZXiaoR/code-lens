import type { CSSProperties, FormEvent, MouseEvent, ReactNode } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { askAboutBlock } from '../api/client'
import { computeFoldRanges, getTopLevelFoldStarts } from '../lib/foldRanges'
import { formatDuration } from '../lib/format'
import { applySearchMarksToHtml, detectLanguage, highlightCodeLine } from '../lib/highlight'
import { computeFileIndentGuides } from '../lib/indentGuides'
import { isMarkdownPath, renderMarkdownHtml } from '../lib/markdown'
import { extractFileSymbols, linkifySymbolsInHtml } from '../lib/symbolJump'
import type { CodeSegment, FileAnnotation, FileResponse, ParentGroupInfo } from '../types'
import { EMPTY_SEARCH_MATCHES, FileSearchBar, type SearchMatchState } from './FileSearchBar'
import { MarginaliaCard, type HoveredKeyLine, type QaItem } from './MarginaliaCard'

interface CodeReaderProps {
  file: FileResponse | null
  provider: string
  ollamaReady: boolean
  recommendedModel: string
  isBusy: boolean
  statusText: string
  statusKind: '' | 'cached' | 'loading' | 'error'
  canCancel?: boolean
  onCancel?: () => void
  onRunGuide: (force?: boolean) => void
  onRunFull: (force?: boolean) => void
  onAnalyzeSection: (startLine: number, force?: boolean) => void
  canAnalyzeSection: boolean
  analyzingStartLine?: number
  canGoBack: boolean
  onGoBack: () => void
  onClickImport: (spec: string) => void
  onClickSymbol: (spec: string, symbol: string) => void
  jumpTarget?: { symbol: string; seq: number } | null
  onAddTokens: (tokens: number) => void
}

interface ConnectorGeom {
  width: number
  height: number
  color: string
  bracketPath: string
  connectorPath: string
  dotX: number
  dotY: number
  kind: 'pinned' | 'preview' | 'card'
}

interface VisibleCardItem {
  seg: CodeSegment
  segKey: string
  accentColor: string
  firstVisibleLine: number
  lastVisibleLine: number
  codeFolded: boolean
}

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

const CodeLineRow = memo(function CodeLineRow({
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

const ACCENT_CYCLE = ['#4f46e5', '#0284c7', '#059669', '#d97706', '#7c3aed']

function formatUsage(ann: FileAnnotation, isCached: boolean): string {
  const u = ann.usage
  const prefix = isCached ? '缓存命中 (0 tokens)' : '本次生成'
  if (!u) return `${prefix} · ${ann.provider}`
  const approx = u.estimated ? '~' : ''
  const dur = formatDuration(ann.elapsedMs)
  const sec = dur ? ` · ${dur}` : ''
  return `${prefix} · ${ann.provider} · ${approx}${u.input.toLocaleString()} in / ${approx}${u.output.toLocaleString()} out${sec}`
}

function buildCrossScrollConnector(
  splitEl: HTMLDivElement,
  railEl: HTMLElement,
  targetEl: HTMLElement,
  firstLineEl: HTMLElement,
  lastLineEl: HTMLElement,
  kind: ConnectorGeom['kind'],
  color: string,
  anchorAtCardHeader = false,
): ConnectorGeom | null {
  const splitRect = splitEl.getBoundingClientRect()
  const railRect = railEl.getBoundingClientRect()
  const firstRect = firstLineEl.getBoundingClientRect()
  const lastRect = lastLineEl.getBoundingClientRect()
  const targetRect = targetEl.getBoundingClientRect()

  const rawTop = firstRect.top - splitRect.top
  const rawBottom = lastRect.bottom - splitRect.top
  const targetY = anchorAtCardHeader
    ? targetRect.top - splitRect.top + 17
    : (targetRect.top + targetRect.bottom) / 2 - splitRect.top

  // Hide connector cleanly if either side has scrolled completely out of the visible split viewport
  if (
    rawBottom < 8 ||
    rawTop > splitRect.height - 8 ||
    targetY < 6 ||
    targetY > splitRect.height - 6
  ) {
    return null
  }

  const codeTop = Math.max(4, rawTop)
  const codeBottom = Math.min(splitRect.height - 4, rawBottom)
  const dividerX = railRect.left - splitRect.left
  const bracketX = dividerX - 3
  const endX = Math.max(dividerX + 4, targetRect.left - splitRect.left - 2)

  const bTop = codeTop + 2
  const bBot = Math.max(bTop + 4, codeBottom - 2)
  const bracketPath = `M ${bracketX - 5} ${bTop} L ${bracketX} ${bTop} L ${bracketX} ${bBot} L ${bracketX - 5} ${bBot}`

  const attachY = anchorAtCardHeader
    ? Math.min(bBot - 2, Math.max(bTop + 2, targetY))
    : (codeTop + codeBottom) / 2

  let connectorPath: string
  const dy = targetY - attachY
  if (Math.abs(dy) < 1.5) {
    connectorPath = `M ${bracketX} ${targetY} L ${endX} ${targetY}`
  } else {
    const dir = dy > 0 ? 1 : -1
    const elbowX = dividerX + Math.max(3, Math.min(7, (endX - dividerX) * 0.45))
    const r = Math.max(
      0,
      Math.min(6, Math.abs(dy) / 2, Math.abs(elbowX - bracketX), Math.abs(endX - elbowX)),
    )
    connectorPath = [
      `M ${bracketX} ${attachY}`,
      `L ${elbowX - r} ${attachY}`,
      `Q ${elbowX} ${attachY} ${elbowX} ${attachY + dir * r}`,
      `L ${elbowX} ${targetY - dir * r}`,
      `Q ${elbowX} ${targetY} ${elbowX + r} ${targetY}`,
      `L ${endX} ${targetY}`,
    ].join(' ')
  }

  return {
    width: splitRect.width,
    height: splitRect.height,
    color,
    bracketPath,
    connectorPath,
    dotX: endX,
    dotY: targetY,
    kind,
  }
}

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
  const readerRef = useRef<HTMLElement>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const codePaneRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLElement>(null)
  const mdRef = useRef<HTMLElement>(null)
  const refreshMenuRef = useRef<HTMLDivElement>(null)
  const cardElsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const badgeElsRef = useRef<Record<string, HTMLButtonElement | null>>({})
  const rafRef = useRef<number>(0)

  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false)
  const [showNotes, setShowNotes] = useState(true)
  const [noteWidth, setNoteWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('code-lens:noteWidth'))
    return Number.isFinite(saved) && saved >= 240 && saved <= 680 ? saved : 370
  })
  const [isDragging, setIsDragging] = useState(false)
  const [foldedLines, setFoldedLines] = useState<Set<number>>(new Set())
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null)
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null)
  const [codeHoveredSegKey, setCodeHoveredSegKey] = useState<string | null>(null)
  const [selectedSegKey, setSelectedSegKey] = useState<string | null>(null)
  const [hoveredKeyLine, setHoveredKeyLine] = useState<HoveredKeyLine | null>(null)
  const [connectorGeom, setConnectorGeom] = useState<ConnectorGeom | null>(null)

  const [openAskKey, setOpenAskKey] = useState<string | null>(null)
  const [askInput, setAskInput] = useState('')
  const [askingKey, setAskingKey] = useState<string | null>(null)
  const [qaBySeg, setQaBySeg] = useState<Record<string, QaItem[]>>({})
  const [mdMode, setMdMode] = useState<'preview' | 'source'>('preview')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusSeq, setSearchFocusSeq] = useState(0)
  const [searchMatches, setSearchMatches] = useState<SearchMatchState>(EMPTY_SEARCH_MATCHES)

  const registerCardEl = useCallback((key: string, el: HTMLDivElement | null) => {
    cardElsRef.current[key] = el
  }, [])

  const registerBadgeEl = useCallback((key: string, el: HTMLButtonElement | null) => {
    badgeElsRef.current[key] = el
  }, [])

  const startResize = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = noteWidth
    setIsDragging(true)

    const onMove = (ev: globalThis.MouseEvent) => {
      const delta = startX - ev.clientX
      const next = Math.max(240, Math.min(680, startW + delta))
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
    () => (file ? extractFileSymbols(file.content, file.outline) : null),
    [file?.content, file?.outline],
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

  const baseSegments = file?.annotation?.segments ?? file?.skeleton?.segments

  const foldRanges = useMemo(() => {
    const base =
      file?.foldRanges && file.foldRanges.length > 0
        ? new Map<number, number>(file.foldRanges)
        : computeFoldRanges(lines)
    if (baseSegments) {
      for (const seg of baseSegments) {
        if (seg.category === 'setup' && seg.startLine === 1 && seg.endLine > 2 && !base.has(1)) {
          base.set(1, seg.endLine)
        }
      }
    }
    return base
  }, [lines, file?.foldRanges, baseSegments])

  const topLevelFoldStarts = useMemo(() => getTopLevelFoldStarts(foldRanges), [foldRanges])

  const enrichedSegments = useMemo(() => {
    const rawSegs = baseSegments
    if (!rawSegs || rawSegs.length === 0) return []
    const enriched: CodeSegment[] = rawSegs.map((s) => ({ ...s }))
    if (symbolIndex) {
      for (const sym of symbolIndex.outline) {
        if (sym.kind !== 'fn' && sym.kind !== 'class') continue
        const rawLine = lines[sym.line - 1] || ''
        if (/^\s/.test(rawLine)) continue
        const bodyEnd = foldRanges.get(sym.line)
        if (!bodyEnd || bodyEnd <= sym.line) continue

        const idxs: number[] = []
        for (let i = 0; i < enriched.length; i++) {
          const s = enriched[i]
          if (s.parentGroup) continue
          if (s.endLine >= sym.line && s.startLine <= bodyEnd) {
            idxs.push(i)
          }
        }
        if (idxs.length >= 2) {
          const gStart = enriched[idxs[0]].startLine
          const gEnd = enriched[idxs[idxs.length - 1]].endLine
          const gid = `auto-${sym.line}-${bodyEnd}`
          const gKind: ParentGroupInfo['kind'] = sym.kind === 'class' ? 'class' : 'function'
          idxs.forEach((segIdx, partIdx) => {
            enriched[segIdx].parentGroup = {
              id: gid,
              symbol: sym.name,
              kind: gKind,
              startLine: gStart,
              endLine: gEnd,
              partIndex: partIdx + 1,
              partCount: idxs.length,
            }
          })
        }
      }
    }
    return enriched
  }, [baseSegments, symbolIndex, lines, foldRanges])

  const visibleLineSet = useMemo(() => {
    const set = new Set<number>()
    let hiddenUntil = 0
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1
      if (ln <= hiddenUntil) continue
      set.add(ln)
      const foldEnd = foldRanges.get(ln)
      if (foldEnd && foldEnd > ln && foldedLines.has(ln)) {
        hiddenUntil = Math.max(hiddenUntil, foldEnd)
      }
    }
    return set
  }, [lines.length, foldRanges, foldedLines])

  const visibleCards = useMemo<VisibleCardItem[]>(() => {
    const out: VisibleCardItem[] = []
    let prevNonTrivialColor = ''
    let cycleIdx = 0

    for (const seg of enrichedSegments) {
      let firstVisibleNonBlank = 0
      let lastVisibleNonBlank = 0
      let visibleNonBlankCount = 0

      const maxLine = Math.min(lines.length, seg.endLine)
      for (let ln = Math.max(1, seg.startLine); ln <= maxLine; ln++) {
        if (!visibleLineSet.has(ln)) continue
        if ((lines[ln - 1] || '').trim().length > 0) {
          if (firstVisibleNonBlank === 0) firstVisibleNonBlank = ln
          lastVisibleNonBlank = ln
          visibleNonBlankCount++
        }
      }

      if (visibleNonBlankCount === 0) continue

      let accentColor = '#94a3b8'
      if (seg.importance !== 'trivial') {
        const preferred =
          seg.color && seg.color !== '#94a3b8'
            ? seg.color
            : ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
        if (preferred === prevNonTrivialColor) {
          cycleIdx++
          let candidate = ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
          if (candidate === prevNonTrivialColor) {
            cycleIdx++
            candidate = ACCENT_CYCLE[cycleIdx % ACCENT_CYCLE.length]
          }
          accentColor = candidate
        } else {
          accentColor = preferred
        }
        prevNonTrivialColor = accentColor
        cycleIdx++
      }

      const segLen = seg.endLine - seg.startLine + 1
      const tailFolded = !visibleLineSet.has(maxLine)
      const codeFolded = tailFolded && visibleNonBlankCount <= 3 && segLen > 4

      out.push({
        seg,
        segKey: `${seg.startLine}-${seg.endLine}`,
        accentColor,
        firstVisibleLine: firstVisibleNonBlank,
        lastVisibleLine: lastVisibleNonBlank,
        codeFolded,
      })
    }
    return out
  }, [enrichedSegments, visibleLineSet, lines])

  // Map each line number -> its segment's accent color so left code lines carry a native 120fps right-edge color bar
  const lineAccentByLine = useMemo(() => {
    const map = new Map<number, { segKey: string; color: string }>()
    for (const item of visibleCards) {
      if (item.seg.importance === 'trivial' && !item.seg.pending) continue
      for (let ln = item.seg.startLine; ln <= item.seg.endLine; ln++) {
        map.set(ln, { segKey: item.segKey, color: item.accentColor })
      }
    }
    return map
  }, [visibleCards])

  const activeLinkedKey = hoveredCardKey || codeHoveredSegKey || selectedSegKey
  const activeCardItem = useMemo(
    () => (activeLinkedKey ? visibleCards.find((c) => c.segKey === activeLinkedKey) ?? null : null),
    [activeLinkedKey, visibleCards],
  )

  const unfoldRange = useCallback(
    (startLine: number, endLine: number) => {
      setFoldedLines((prev) => {
        if (prev.size === 0) return prev
        let changed = false
        const next = new Set(prev)
        for (const fStart of prev) {
          const fEnd = foldRanges.get(fStart)
          if (fEnd && fStart <= endLine && fEnd >= startLine) {
            next.delete(fStart)
            changed = true
          }
        }
        return changed ? next : prev
      })
    },
    [foldRanges],
  )

  const scrollToLine = useCallback(
    (targetLine: number, smooth = true) => {
      unfoldRange(targetLine, targetLine)
      if (smooth) {
        setHighlightRange({ start: targetLine, end: targetLine })
      }
      requestAnimationFrame(() => {
        const el = codePaneRef.current?.querySelector<HTMLElement>(`[data-line="${targetLine}"]`)
        el?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' })
      })
    },
    [unfoldRange],
  )

  const measureConnector = useCallback(() => {
    const splitEl = splitRef.current
    const codePaneEl = codePaneRef.current
    const railEl = railRef.current
    if (!splitEl || !codePaneEl || !railEl || !showNotes || visibleCards.length === 0) {
      setConnectorGeom(null)
      return
    }

    const findVisibleLineEl = (start: number, end: number): [HTMLElement, HTMLElement] | null => {
      let firstEl: HTMLElement | null = null
      let lastEl: HTMLElement | null = null
      for (let ln = start; ln <= end; ln++) {
        const el = codePaneEl.querySelector<HTMLElement>(`[data-line="${ln}"]`)
        if (el) {
          if (!firstEl) firstEl = el
          lastEl = el
        }
      }
      return firstEl && lastEl ? [firstEl, lastEl] : null
    }

    if (hoveredKeyLine) {
      const badgeEl = badgeElsRef.current[`${hoveredKeyLine.segKey}:${hoveredKeyLine.idx}`]
      const pair = findVisibleLineEl(hoveredKeyLine.startLine, hoveredKeyLine.endLine)
      const owner = visibleCards.find((c) => c.segKey === hoveredKeyLine.segKey)
      if (badgeEl && pair) {
        setConnectorGeom(
          buildCrossScrollConnector(
            splitEl,
            railEl,
            badgeEl,
            pair[0],
            pair[1],
            'preview',
            owner?.accentColor || '#4f46e5',
          ),
        )
        return
      }
    }

    if (highlightRange) {
      for (const item of visibleCards) {
        if (item.codeFolded) continue
        const kls = item.seg.keyLines || []
        const klIdx = kls.findIndex(
          (kl) => kl.startLine === highlightRange.start && kl.endLine === highlightRange.end,
        )
        if (klIdx >= 0) {
          const badgeEl = badgeElsRef.current[`${item.segKey}:${klIdx}`]
          const pair = findVisibleLineEl(highlightRange.start, highlightRange.end)
          if (badgeEl && pair) {
            setConnectorGeom(
              buildCrossScrollConnector(
                splitEl,
                railEl,
                badgeEl,
                pair[0],
                pair[1],
                'pinned',
                '#d97706',
              ),
            )
            return
          }
        }
      }
    }

    if (activeCardItem) {
      const cardEl = cardElsRef.current[activeCardItem.segKey]
      const pair = findVisibleLineEl(
        activeCardItem.firstVisibleLine,
        activeCardItem.lastVisibleLine,
      )
      if (cardEl && pair) {
        setConnectorGeom(
          buildCrossScrollConnector(
            splitEl,
            railEl,
            cardEl,
            pair[0],
            pair[1],
            'card',
            activeCardItem.accentColor,
            true,
          ),
        )
        return
      }
    }

    setConnectorGeom(null)
  }, [showNotes, visibleCards, hoveredKeyLine, highlightRange, activeCardItem])

  const scheduleMeasureConnector = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      measureConnector()
    })
  }, [measureConnector])

  useLayoutEffect(() => {
    measureConnector()
  }, [measureConnector, noteWidth, foldedLines, qaBySeg, openAskKey])

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [])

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
    if (codePaneRef.current) codePaneRef.current.scrollTop = 0
    if (railRef.current) railRef.current.scrollTop = 0
    if (mdRef.current) mdRef.current.scrollTop = 0
    cardElsRef.current = {}
    badgeElsRef.current = {}
    setFoldedLines(new Set())
    setHighlightRange(null)
    setHoveredCardKey(null)
    setCodeHoveredSegKey(null)
    setSelectedSegKey(null)
    setHoveredKeyLine(null)
    setConnectorGeom(null)
    setOpenAskKey(null)
    setAskInput('')
    setQaBySeg({})
    setMdMode('preview')
    setSearchOpen(false)
    setRefreshMenuOpen(false)
    setSearchMatches(EMPTY_SEARCH_MATCHES)
  }, [file?.path])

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
  }, [jumpTarget, symbolIndex, scrollToLine])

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

  const handleClickKeyLine = (start: number, end: number) => {
    unfoldRange(start, end)
    const togglingOff =
      highlightRange !== null && highlightRange.start === start && highlightRange.end === end
    setHighlightRange(togglingOff ? null : { start, end })
    if (!togglingOff) {
      requestAnimationFrame(() => {
        const el = codePaneRef.current?.querySelector<HTMLElement>(`[data-line="${start}"]`)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    }
  }

  const toggleLineFold = useCallback((startLine: number) => {
    setFoldedLines((prev) => {
      const next = new Set(prev)
      if (next.has(startLine)) next.delete(startLine)
      else next.add(startLine)
      return next
    })
  }, [])

  const ann = file?.annotation ?? null
  const hasNotes = enrichedSegments.length > 0
  const canFoldAny = topLevelFoldStarts.length > 0
  const isAllFolded =
    topLevelFoldStarts.length > 0 && topLevelFoldStarts.every((ln) => foldedLines.has(ln))

  const toggleFoldAll = () => {
    if (topLevelFoldStarts.length === 0) return
    if (isAllFolded) setFoldedLines(new Set())
    else setFoldedLines(new Set(topLevelFoldStarts))
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (file && (!isMarkdown || mdMode === 'source')) {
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
        if (isMarkdown && mdMode === 'preview') setMdMode('source')
        setSearchOpen(true)
        setSearchFocusSeq((n) => n + 1)
        return
      }

      const lower = e.key.toLowerCase()
      if (lower === 'f' && canFoldAny) {
        e.preventDefault()
        setFoldedLines((prev) =>
          topLevelFoldStarts.every((ln) => prev.has(ln))
            ? new Set()
            : new Set(topLevelFoldStarts),
        )
      } else if (lower === 'n' && hasNotes) {
        e.preventDefault()
        setShowNotes((v) => !v)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [topLevelFoldStarts, canFoldAny, hasNotes, file, isMarkdown, mdMode])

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

  const hasGuide = Boolean(ann?.summary || ann?.flow)
  const totalCount =
    ann?.totalCount ??
    file.skeleton?.totalCount ??
    enrichedSegments.filter((s) => s.pending).length
  const completedCount = ann?.completedCount ?? 0
  const isFullComplete =
    Boolean(ann?.complete && ann?.overviewKind === 'full') ||
    (hasGuide && totalCount === 0)
  const modelDisabledHint = `请先准备本地模型 (ollama pull ${recommendedModel})`

  return (
    <main ref={readerRef} className={`reader is-file-view ${isDragging ? 'resizing' : ''}`}>
      <div
        className="file-card is-split-card"
        style={{ '--note-width': `${noteWidth}px` } as CSSProperties}
      >
        <div className="file-top-fixed">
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
                              : completedCount > 0
                                ? `从断点继续精读剩余 ${Math.max(0, totalCount - completedCount)} 段`
                                : `逐段精读全部 ${totalCount} 段（支持随时暂停）`
                          }
                          onClick={() => onRunFull(false)}
                        >
                          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z" fill="currentColor" />
                          </svg>
                          <span>
                            {completedCount > 0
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

          {(ann?.summary || ann?.flow) && (
            <div className="file-overview">
              <div className="reading-progress">
                <span>
                  {ann.overviewKind === 'quick' ? '文件导览' : '全文概览'}
                  {totalCount > 0 && ` · 已精读 ${completedCount}/${totalCount} 段`}
                </span>
                <span className="reading-usage-meta">{formatUsage(ann, file.cached)}</span>
              </div>
              {ann.summary && <div className="file-summary">{ann.summary}</div>}
              {ann.flow && <div className="file-flow">主流程：{ann.flow}</div>}
              {Boolean(ann.guideEvidence?.length) && ann.overviewKind === 'quick' && (
                <div className="guide-evidence">代表源码：{ann.guideEvidence?.map((item) => (
                  <button type="button" key={item.startLine} className="tool-btn" onClick={() => scrollToLine(item.startLine, true)}>
                    {item.symbol || '段落'} · L{item.startLine}
                  </button>
                ))}</div>
              )}
            </div>
          )}

          <FileSearchBar
            open={searchOpen && (!isMarkdown || mdMode === 'source')}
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

        {isMarkdown && mdMode === 'preview' ? (
          <article
            ref={mdRef}
            className="md-body is-scrollable-md"
            onClick={handleMarkdownClick}
            dangerouslySetInnerHTML={{ __html: renderedMarkdown }}
          />
        ) : (
          <div
            ref={splitRef}
            className={`editor-split ${showNotes && hasNotes ? 'with-notes' : 'code-only'}`}
          >
            <div
              ref={codePaneRef}
              className="continuous-code-pane"
              style={{ '--indent-unit': indentGuides.unit } as CSSProperties}
              onClick={handleCodeClick}
              onScroll={scheduleMeasureConnector}
              onMouseMove={(e) => {
                if (!showNotes || visibleCards.length === 0) return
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
              onMouseLeave={() => setCodeHoveredSegKey(null)}
            >
              {(() => {
                const rows: ReactNode[] = []
                let hiddenUntil = 0
                for (let i = 0; i < lines.length; i++) {
                  const lineNum = i + 1
                  if (lineNum <= hiddenUntil) continue

                  const foldEnd = foldRanges.get(lineNum)
                  const canFoldLine = foldEnd !== undefined && foldEnd > lineNum
                  const isLineFolded = Boolean(canFoldLine && foldedLines.has(lineNum))
                  if (isLineFolded && foldEnd) {
                    hiddenUntil = Math.max(hiddenUntil, foldEnd)
                  }

                  const levelCount = indentGuides.levels[i] ?? 0
                  const isSearchActive = searchMatches.activeLine === lineNum
                  let isSearchMatch =
                    !isSearchActive && searchMatches.matchedLines.has(lineNum)
                  if (
                    !isSearchActive &&
                    !isSearchMatch &&
                    isLineFolded &&
                    foldEnd &&
                    searchMatches.matchedLines.size > 0
                  ) {
                    for (let ln = lineNum + 1; ln <= foldEnd; ln++) {
                      if (searchMatches.matchedLines.has(ln)) {
                        isSearchMatch = true
                        break
                      }
                    }
                  }
                  const isHighlighted =
                    highlightRange !== null &&
                    lineNum >= highlightRange.start &&
                    lineNum <= highlightRange.end
                  const isPreviewed =
                    !isHighlighted &&
                    hoveredKeyLine !== null &&
                    lineNum >= hoveredKeyLine.startLine &&
                    lineNum <= hoveredKeyLine.endLine
                  const isCardScope =
                    !isHighlighted &&
                    !isPreviewed &&
                    activeCardItem !== null &&
                    lineNum >= activeCardItem.firstVisibleLine &&
                    lineNum <= activeCardItem.lastVisibleLine

                  const rowClass = isSearchActive
                    ? 'search-active'
                    : isSearchMatch
                      ? 'search-match'
                      : isHighlighted
                        ? 'line-highlight'
                        : isPreviewed
                          ? 'line-preview'
                          : isCardScope
                            ? 'line-card-scope'
                            : ''

                  const lineAccent = showNotes && hasNotes ? lineAccentByLine.get(lineNum) : undefined
                  const lineRanges = searchMatches.rangesByLine.get(lineNum)
                  const baseHtml = highlightedLines[i] ?? ''
                  const rowHtml = lineRanges ? applySearchMarksToHtml(baseHtml, lineRanges) : baseHtml

                  rows.push(
                    <CodeLineRow
                      key={lineNum}
                      lineNum={lineNum}
                      html={rowHtml}
                      indentSpanCh={levelCount * indentGuides.unit}
                      canFold={canFoldLine}
                      isFolded={isLineFolded}
                      foldedHiddenCount={foldEnd ? foldEnd - lineNum : 0}
                      rowClass={rowClass}
                      accentColor={lineAccent?.color}
                      onToggleFold={toggleLineFold}
                    />,
                  )
                }
                return rows
              })()}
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
                    const isLinked =
                      hoveredCardKey === item.segKey ||
                      codeHoveredSegKey === item.segKey ||
                      selectedSegKey === item.segKey
                    return (
                      <MarginaliaCard
                        key={item.segKey}
                        seg={item.seg}
                        onAnalyzeSection={(force) => onAnalyzeSection(item.seg.startLine, force)}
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
                        onJumpToStart={(ln) => {
                          setSelectedSegKey(item.segKey)
                          scrollToLine(ln, true)
                        }}
                        onClickKeyLine={handleClickKeyLine}
                        onOpenAsk={(k) => {
                          setSelectedSegKey(k)
                          setOpenAskKey(k)
                          setAskInput('')
                        }}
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
                className={`guide-svg is-${connectorGeom.kind}`}
                style={{ '--conn-color': connectorGeom.color } as CSSProperties}
                width={connectorGeom.width}
                height={connectorGeom.height}
                viewBox={`0 0 ${connectorGeom.width} ${connectorGeom.height}`}
                aria-hidden="true"
              >
                <path className="guide-bracket" d={connectorGeom.bracketPath} />
                <path className="guide-connector" d={connectorGeom.connectorPath} />
                <circle className="guide-dot" cx={connectorGeom.dotX} cy={connectorGeom.dotY} r="2.6" />
              </svg>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
