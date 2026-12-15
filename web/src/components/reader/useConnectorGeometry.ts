import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { HoveredKeyLine, QaItem } from '../MarginaliaCard'
import type { HighlightRange, VisibleCardItem } from './types'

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

export function useConnectorGeometry({ filePath, showNotes, visibleCards, hoveredKeyLine, highlightRange, activeCardItem,
  noteWidth, foldedLines, qaBySeg, openAskKey }: {
  filePath?: string; showNotes: boolean; visibleCards: VisibleCardItem[]; hoveredKeyLine: HoveredKeyLine | null
  highlightRange: HighlightRange | null; activeCardItem: VisibleCardItem | null; noteWidth: number
  foldedLines: Set<number>; qaBySeg: Record<string, QaItem[]>; openAskKey: string | null
}) {
  const splitRef = useRef<HTMLDivElement>(null)
  const codePaneRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const bracketRef = useRef<SVGPathElement>(null)
  const connectorRef = useRef<SVGPathElement>(null)
  const dotRef = useRef<SVGCircleElement>(null)
  const [connectorGeom, setConnectorGeom] = useState<ConnectorGeom | null>(null)
  const liveGeomRef = useRef<ConnectorGeom | null>(null)
  const cardElsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const badgeElsRef = useRef<Record<string, HTMLButtonElement | null>>({})

  const registerCardEl = useCallback((key: string, el: HTMLDivElement | null) => {
    cardElsRef.current[key] = el
  }, [])

  const registerBadgeEl = useCallback((key: string, el: HTMLButtonElement | null) => {
    badgeElsRef.current[key] = el
  }, [])

  const applyGeomToDom = useCallback((geom: ConnectorGeom) => {
    const svgEl = svgRef.current
    if (!svgEl) return
    svgEl.setAttribute('width', String(geom.width))
    svgEl.setAttribute('height', String(geom.height))
    svgEl.setAttribute('viewBox', `0 0 ${geom.width} ${geom.height}`)
    bracketRef.current?.setAttribute('d', geom.bracketPath)
    connectorRef.current?.setAttribute('d', geom.connectorPath)
    dotRef.current?.setAttribute('cx', String(geom.dotX))
    dotRef.current?.setAttribute('cy', String(geom.dotY))
  }, [])

  const commitGeom = useCallback((next: ConnectorGeom | null, syncOnlyWhenSameKind = false) => {
    const prev = liveGeomRef.current
    liveGeomRef.current = next
    if (
      syncOnlyWhenSameKind &&
      prev !== null &&
      next !== null &&
      prev.kind === next.kind &&
      prev.color === next.color &&
      svgRef.current !== null
    ) {
      applyGeomToDom(next)
      return
    }
    if (prev === null && next === null) return
    setConnectorGeom(next)
    if (next) applyGeomToDom(next)
  }, [applyGeomToDom])

  const measureConnector = useCallback((fromScroll = false) => {
    const splitEl = splitRef.current
    const codePaneEl = codePaneRef.current
    const railEl = railRef.current
    if (!splitEl || !codePaneEl || !railEl || !showNotes || visibleCards.length === 0) {
      commitGeom(null)
      return
    }

    const findVisibleLineEl = (start: number, end: number): [HTMLElement, HTMLElement] | null => {
      let firstEl: HTMLElement | null = null
      let firstLn = start
      for (let ln = start; ln <= end; ln++) {
        const el = codePaneEl.querySelector<HTMLElement>(`[data-line="${ln}"]`)
        if (el) {
          firstEl = el
          firstLn = ln
          break
        }
      }
      if (!firstEl) return null
      if (firstLn === end) return [firstEl, firstEl]
      for (let ln = end; ln > firstLn; ln--) {
        const el = codePaneEl.querySelector<HTMLElement>(`[data-line="${ln}"]`)
        if (el) return [firstEl, el]
      }
      return [firstEl, firstEl]
    }

    if (hoveredKeyLine) {
      const badgeEl = badgeElsRef.current[`${hoveredKeyLine.segKey}:${hoveredKeyLine.idx}`]
      const pair = findVisibleLineEl(hoveredKeyLine.startLine, hoveredKeyLine.endLine)
      const owner = visibleCards.find((c) => c.segKey === hoveredKeyLine.segKey)
      if (badgeEl && pair) {
        commitGeom(
          buildCrossScrollConnector(
            splitEl,
            railEl,
            badgeEl,
            pair[0],
            pair[1],
            'preview',
            owner?.accentColor || '#4f46e5',
          ),
          fromScroll,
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
            commitGeom(
              buildCrossScrollConnector(
                splitEl,
                railEl,
                badgeEl,
                pair[0],
                pair[1],
                'pinned',
                '#d97706',
              ),
              fromScroll,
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
        commitGeom(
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
          fromScroll,
        )
        return
      }
    }

    commitGeom(null)
  }, [showNotes, visibleCards, hoveredKeyLine, highlightRange, activeCardItem, commitGeom])

  const scheduleMeasureConnector = useCallback(() => {
    measureConnector(true)
  }, [measureConnector])

  useLayoutEffect(() => {
    measureConnector(false)
  }, [measureConnector, noteWidth, foldedLines, qaBySeg, openAskKey])

  useEffect(() => {
    if (codePaneRef.current) codePaneRef.current.scrollTop = 0
    if (railRef.current) railRef.current.scrollTop = 0
    cardElsRef.current = {}
    badgeElsRef.current = {}
    liveGeomRef.current = null
    setConnectorGeom(null)
  }, [filePath])
  return {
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
  }
}
