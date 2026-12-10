import type { MouseEvent, WheelEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { computeArchitectureLayout, type DiagramInput } from '../lib/archLayout'

interface ArchitectureDiagramProps {
  repoName: string
  diagram: DiagramInput
}

const FONT_SANS = "'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"
const FONT_MONO = "'Geist Mono', 'SF Mono', ui-monospace, Menlo, monospace"

export function ArchitectureDiagram({ repoName, diagram }: ArchitectureDiagramProps) {
  const layout = useMemo(() => computeArchitectureLayout(diagram), [diagram])

  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const dragStartRef = useRef({ x: 0, y: 0, ox: 0, oy: 0 })

  useEffect(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [diagram])

  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen])

  const clampScale = (next: number) => Math.min(2.4, Math.max(0.55, Number(next.toFixed(2))))

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    // On inline page view, only hijack wheel when Ctrl/Cmd is held so normal page scroll stays smooth
    if (!fullscreen && !e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const delta = e.deltaY < 0 ? 0.12 : -0.12
    setScale((s) => clampScale(s + delta))
  }

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    setDragging(true)
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
  }

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!dragging) return
    setOffset({
      x: dragStartRef.current.ox + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.oy + (e.clientY - dragStartRef.current.y),
    })
  }

  const stopDrag = () => setDragging(false)

  const resetView = () => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }

  const svgElement = (
    <svg
      role="img"
      aria-labelledby="repo-arch-title repo-arch-desc"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      className="arch-svg"
    >
      <title id="repo-arch-title">{repoName} 全局分层架构图</title>
      <desc id="repo-arch-desc">
        {repoName} 自顶向下的模块分层与调用流向架构图，共 {layout.zones.length} 层、{layout.nodes.length} 个核心模块。
      </desc>
      <defs>
        <marker id="arch-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <polygon points="0 0, 8 3, 0 6" fill="#64748b" />
        </marker>
        <marker id="arch-arrow-accent" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <polygon points="0 0, 8 3, 0 6" fill="#4f46e5" />
        </marker>
        <marker id="arch-arrow-link" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <polygon points="0 0, 8 3, 0 6" fill="#2563eb" />
        </marker>
      </defs>

      {/* 1. Paper background */}
      <rect width="100%" height="100%" fill="#ffffff" />

      {/* 2. Layer zones */}
      {layout.zones.map((z, idx) => (
        <g key={`zone-${idx}`}>
          <rect
            x={z.x}
            y={z.y}
            width={z.w}
            height={z.h}
            rx={8}
            fill="rgba(15, 23, 42, 0.02)"
            stroke="rgba(15, 23, 42, 0.10)"
            strokeWidth={1}
          />
          <rect
            x={z.labelMaskX}
            y={z.labelMaskY}
            width={z.labelMaskW}
            height={z.labelMaskH}
            rx={2}
            fill="#ffffff"
          />
          <text
            x={z.labelX}
            y={z.labelY}
            fill="#64748b"
            fontSize={12}
            fontWeight={500}
            fontFamily={FONT_SANS}
            textAnchor="middle"
          >
            {z.name}
          </text>
        </g>
      ))}

      {/* 3. Orthogonal connectors & masked labels (drawn BEFORE boxes) */}
      {layout.edges.map((e) => {
        const stroke = e.accent ? '#4f46e5' : '#64748b'
        const strokeWidth = e.dashed ? 1.1 : e.accent ? 1.5 : 1.25
        const marker = e.accent ? 'url(#arch-arrow-accent)' : 'url(#arch-arrow)'
        return (
          <g key={e.key}>
            {e.isLine ? (
              <line
                x1={e.x1}
                y1={e.y1}
                x2={e.x2}
                y2={e.y2}
                stroke={stroke}
                strokeWidth={strokeWidth}
                strokeDasharray={e.dashed ? '5,4' : undefined}
                markerEnd={marker}
              />
            ) : (
              <path
                d={e.d}
                fill="none"
                stroke={stroke}
                strokeWidth={strokeWidth}
                strokeDasharray={e.dashed ? '5,4' : undefined}
                markerEnd={marker}
              />
            )}
            {e.label && (
              <>
                <rect
                  x={e.label.maskX}
                  y={e.label.maskY}
                  width={e.label.maskW}
                  height={e.label.maskH}
                  rx={2}
                  fill="#ffffff"
                />
                <text
                  x={e.label.textX}
                  y={e.label.textY}
                  fill={e.accent ? '#4f46e5' : '#64748b'}
                  fontSize={11.5}
                  fontWeight={500}
                  fontFamily={FONT_SANS}
                  textAnchor="middle"
                >
                  {e.label.text}
                </text>
              </>
            )}
          </g>
        )
      })}

      {/* 4. Node boxes (drawn LAST so connections sit cleanly behind) */}
      {layout.nodes.map((n) => {
        const cx = n.x + n.w / 2
        const hasSub = Boolean(n.sublabel)
        return (
          <g key={n.id}>
            <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={6} fill="#ffffff" />
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={6}
              fill={n.focal ? '#eef2ff' : '#ffffff'}
              stroke={n.focal ? '#4f46e5' : 'rgba(15, 23, 42, 0.18)'}
              strokeWidth={n.focal ? 1.5 : 1}
            />
            <text
              x={cx}
              y={hasSub ? n.y + 27 : n.y + 36}
              fill={n.focal ? '#312e81' : '#0f172a'}
              fontSize={13}
              fontWeight={600}
              fontFamily={FONT_SANS}
              textAnchor="middle"
            >
              {n.label}
            </text>
            {hasSub && (
              <text
                x={cx}
                y={n.y + 46}
                fill={n.focal ? '#4f46e5' : '#64748b'}
                fontSize={10.5}
                fontFamily={FONT_MONO}
                textAnchor="middle"
              >
                {n.sublabel}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )

  const body = (
    <div className={`arch-card ${fullscreen ? 'is-fullscreen' : ''}`}>
      <div className="arch-toolbar">
        <span className="arch-toolbar-title">全局架构图</span>
        <div className="arch-controls">
          <button
            type="button"
            className="arch-ctrl-btn"
            title="缩小"
            aria-label="缩小"
            onClick={() => setScale((s) => clampScale(s - 0.15))}
          >
            −
          </button>
          <button
            type="button"
            className="arch-zoom-readout"
            title="重置缩放与位置"
            onClick={resetView}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="arch-ctrl-btn"
            title="放大"
            aria-label="放大"
            onClick={() => setScale((s) => clampScale(s + 0.15))}
          >
            +
          </button>
          <button
            type="button"
            className="arch-ctrl-btn"
            title={fullscreen ? '退出全屏 (Esc)' : '全屏查看架构图'}
            aria-label={fullscreen ? '退出全屏' : '全屏查看'}
            onClick={() => setFullscreen((v) => !v)}
          >
            {fullscreen ? '×' : '⤢'}
          </button>
        </div>
      </div>

      <div
        className={`arch-viewport ${dragging ? 'is-dragging' : ''}`}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDrag}
        onMouseLeave={stopDrag}
      >
        <div
          className="arch-stage"
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
        >
          {svgElement}
        </div>
      </div>
    </div>
  )

  if (fullscreen) {
    return (
      <div
        className="modal-backdrop arch-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) setFullscreen(false)
        }}
      >
        {body}
      </div>
    )
  }

  return body
}
