import type { MouseEvent, ReactNode, WheelEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { computeArchitectureLayout, type DiagramInput } from '../lib/archLayout'

interface ArchitectureDiagramProps {
  repoName: string
  diagram: DiagramInput
  badge?: string
  mode?: 'directory' | 'neighbors' | 'direct'
  children?: ReactNode
  selectedModule?: string
  onSelectModule?: (moduleId: string) => void
}

const FONT_SANS = "'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"
const FONT_MONO = "'Geist Mono', 'SF Mono', ui-monospace, Menlo, monospace"

export function ArchitectureDiagram({ repoName, diagram, badge, mode, children, selectedModule, onSelectModule }: ArchitectureDiagramProps) {
  const directory = mode === 'directory' || mode === 'neighbors'
  const layout = useMemo(() => computeArchitectureLayout(diagram, mode === 'direct' || mode === 'neighbors' ? 3 : 5), [diagram, mode])

  const moduleByNode = useMemo(() => new Map(diagram.layers.flatMap(l => l.nodes.map(n => [n.id, n.moduleId] as const))), [diagram])

  const [hovered, setHovered] = useState('')
  const [focused, setFocused] = useState('')
  const selected = selectedModule ? layout.nodes.find(n => moduleByNode.get(n.id) === selectedModule)?.id : undefined
  const highlight = hovered || focused || selected
  const neighbors = new Set<string>()
  for (const edge of layout.edges) {
    if (edge.from === highlight) neighbors.add(edge.to)
    if (edge.to === highlight) neighbors.add(edge.from)
  }
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const dragStartRef = useRef({ x: 0, y: 0, ox: 0, oy: 0 })

  useEffect(() => {
    setHovered('')
    setFocused('')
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
    setHovered('')
    setFocused('')
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }

  const select = (moduleId: string) => {
    setHovered('')
    setFocused('')
    if (!directory) setFullscreen(false)
    onSelectModule?.(moduleId)
  }

  const svgElement = (
    <svg
      role={onSelectModule ? 'group' : 'img'}
      aria-labelledby="repo-arch-title repo-arch-desc"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      className="arch-svg"
    >
      <title id="repo-arch-title">{repoName + ' 全局架构图'}</title>
      <desc id="repo-arch-desc">
        {repoName} 当前展示 {layout.nodes.length} 个{directory ? '目录分组' : '模块'}、{layout.edges.length} 组引用。箭头指向被引用方，虚线仅表示类型引用。
      </desc>
      <defs>
        <marker id="arch-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <polygon points="0 0, 8 3, 0 6" fill="#64748b" />
        </marker>
        <marker id="arch-arrow-accent" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
          <polygon points="0 0, 8 3, 0 6" fill="#4f46e5" />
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
        const accent = e.from === highlight || e.to === highlight
        const stroke = accent ? '#4f46e5' : '#64748b'
        const strokeWidth = accent ? 2 : e.dashed ? 1.1 : 1.25
        const marker = accent ? 'url(#arch-arrow-accent)' : 'url(#arch-arrow)'
        return (
          <g key={e.key} opacity={!highlight || accent ? 1 : 0.12}>
            <title>{e.title}</title>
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
          </g>
        )
      })}

      {/* Paint masks after every connector so later strokes cannot cross text. */}
      {layout.edges.map(({ key, from, to, label }) => {
        if (!label) return null
        const accent = from === highlight || to === highlight
        return (
          <g key={key + '-label'} opacity={!highlight || accent ? 1 : 0.12} pointerEvents="none">
            <rect x={label.maskX} y={label.maskY} width={label.maskW} height={label.maskH} rx={2} fill="#ffffff" />
            <text x={label.textX} y={label.textY} fill={accent ? '#4f46e5' : '#475569'}
              fontSize={11.5} fontWeight={500} fontFamily={FONT_SANS} textAnchor="middle">
              {label.text}
            </text>
          </g>
        )
      })}

      {/* 4. Node boxes (drawn LAST so connections sit cleanly behind) */}
      {layout.nodes.map((n) => {
        const cx = n.x + n.w / 2
        const hasSub = Boolean(n.sublabel)
        const active = n.id === highlight
        const linked = neighbors.has(n.id)
        return (
          <g key={n.id}
            className={moduleByNode.get(n.id) && onSelectModule ? 'arch-module-link' : undefined}
            role={moduleByNode.get(n.id) && onSelectModule ? 'button' : undefined}
            tabIndex={moduleByNode.get(n.id) && onSelectModule ? 0 : undefined}
            aria-label={moduleByNode.get(n.id) && onSelectModule ? '查看' + n.label + (directory ? '下的模块' : '的模块职责') : undefined}
            aria-current={selected === n.id ? 'true' : undefined}
            onMouseEnter={() => setHovered(n.id)}
            onMouseLeave={() => setHovered('')}
            onFocus={() => setFocused(n.id)}
            onBlur={() => setFocused('')}
            onMouseDown={e => { if (moduleByNode.get(n.id)) e.stopPropagation() }}
            onClick={() => {
              const moduleId = moduleByNode.get(n.id)
              if (moduleId && onSelectModule) { select(moduleId) }
            }}
            onKeyDown={e => {
              const moduleId = moduleByNode.get(n.id)
              if (moduleId && onSelectModule && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault()
                select(moduleId)
              }
            }}>
            <title>{[n.label, n.sublabel].filter(Boolean).join(' · ')}</title>
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={6}
              fill={active ? '#eef2ff' : '#ffffff'}
              stroke={active ? '#4f46e5' : linked ? '#818cf8' : 'rgba(15, 23, 42, 0.22)'}
              strokeWidth={active ? 2 : linked ? 1.5 : 1}
            />
            <text
              x={cx}
              y={hasSub ? n.y + 27 : n.y + 36}
              fill={active ? '#312e81' : '#0f172a'}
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
                fill={active ? '#4f46e5' : '#64748b'}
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
        <div className="arch-toolbar-left">
          <span className="arch-toolbar-title">{mode === 'direct' ? '模块关系图' : '全局架构图'}</span>
          {badge && <span className="atlas-mode-badge">{badge}</span>}
        </div>
        <div className="arch-controls">
          {selected && <button type="button" className="arch-ctrl-btn arch-clear" onClick={() => onSelectModule?.('')}>清除选中</button>}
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

      {children}
      <p className="arch-guide">
        {mode === 'directory' ? '仅汇总本层分组间的引用。点击目录展开，点击单个模块查看直接引用。'
          : mode === 'neighbors' ? '本层关系较多，仅显示所选分组在本层的直接引用。点击节点继续展开。'
          : mode === 'direct' ? '仅显示当前模块与本页相邻模块的直接引用。点击节点定位职责卡片。'
          : onSelectModule ? '悬停或聚焦查看直接引用，点击定位职责卡片。' : ''}
        箭头指向被引用方，虚线仅表示类型引用。{!mode && '按引用深度分层，循环引用放在同层，层级不代表执行顺序。'}
      </p>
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
