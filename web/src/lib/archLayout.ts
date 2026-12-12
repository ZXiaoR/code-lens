import type { RepoDiagram } from '../../../shared/api.js'

export type DiagramInput = RepoDiagram
export type DiagramLayerInput = RepoDiagram['layers'][number]
export type DiagramNodeInput = DiagramLayerInput['nodes'][number]
export type DiagramEdgeInput = RepoDiagram['edges'][number]

export interface LayoutZone {
  name: string
  x: number
  y: number
  w: number
  h: number
  labelMaskX: number
  labelMaskY: number
  labelMaskW: number
  labelMaskH: number
  labelX: number
  labelY: number
}

export interface LayoutNode {
  id: string
  label: string
  sublabel: string
  layerIdx: number
  colIdx: number
  x: number
  y: number
  w: number
  h: number
}

export interface LayoutEdgeLabel {
  text: string
  maskX: number
  maskY: number
  maskW: number
  maskH: number
  textX: number
  textY: number
}

export interface LayoutEdge {
  key: string
  from: string
  to: string
  title: string
  isLine: boolean
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  d?: string
  dashed: boolean
  label?: LayoutEdgeLabel
}

export interface ComputedArchLayout {
  width: number
  height: number
  zones: LayoutZone[]
  nodes: LayoutNode[]
  edges: LayoutEdge[]
}

function snap4(n: number): number {
  return Math.round(n / 4) * 4
}

function snapUp4(n: number): number {
  return Math.ceil(n / 4) * 4
}

function isWideChar(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6)
  )
}

export function measureTextPx(text: string, fontSize: number, isMono = false): number {
  let em = 0
  const narrow = isMono ? 0.62 : 0.6
  for (const ch of text) {
    const cp = ch.codePointAt(0) || 0
    em += isWideChar(cp) ? 1.0 : narrow
  }
  return Math.ceil(em * fontSize)
}

function simplifyOrthogonal(pts: [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const p of pts) {
    if (out.length > 0) {
      const last = out[out.length - 1]
      if (last[0] === p[0] && last[1] === p[1]) continue
    }
    if (out.length >= 2) {
      const a = out[out.length - 2]
      const b = out[out.length - 1]
      const sameX = a[0] === b[0] && b[0] === p[0]
      const sameY = a[1] === b[1] && b[1] === p[1]
      if (sameX || sameY) {
        out[out.length - 1] = p
        continue
      }
    }
    out.push(p)
  }
  return out
}

function buildRoundedOrthogonalPath(rawPts: [number, number][], radius = 8): string {
  const pts = simplifyOrthogonal(rawPts)
  if (pts.length < 2) return ''
  if (pts.length === 2) {
    return `M ${pts[0][0]},${pts[0][1]} L ${pts[1][0]},${pts[1][1]}`
  }

  const cmds: string[] = [`M ${pts[0][0]},${pts[0][1]}`]
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]
    const cur = pts[i]
    const next = pts[i + 1]

    const dx1 = cur[0] - prev[0]
    const dy1 = cur[1] - prev[1]
    const len1 = Math.abs(dx1) + Math.abs(dy1)
    const ux1 = dx1 === 0 ? 0 : dx1 > 0 ? 1 : -1
    const uy1 = dy1 === 0 ? 0 : dy1 > 0 ? 1 : -1

    const dx2 = next[0] - cur[0]
    const dy2 = next[1] - cur[1]
    const len2 = Math.abs(dx2) + Math.abs(dy2)
    const ux2 = dx2 === 0 ? 0 : dx2 > 0 ? 1 : -1
    const uy2 = dy2 === 0 ? 0 : dy2 > 0 ? 1 : -1

    const r = Math.max(0, Math.min(radius, Math.floor(len1 / 2), Math.floor(len2 / 2)))
    const enterX = cur[0] - ux1 * r
    const enterY = cur[1] - uy1 * r
    const exitX = cur[0] + ux2 * r
    const exitY = cur[1] + uy2 * r

    cmds.push(`L ${enterX},${enterY}`)
    if (r > 0) {
      cmds.push(`Q ${cur[0]},${cur[1]} ${exitX},${exitY}`)
    }
  }

  const end = pts[pts.length - 1]
  cmds.push(`L ${end[0]},${end[1]}`)
  return cmds.join(' ')
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  pad = 4,
): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  )
}

// Non-overlapping intervals can share the same horizontal or vertical lane.
type Lanes = [number, number][][]
function reserveLane(lanes: Lanes, start: number, end: number) {
  let index = lanes.findIndex(lane => lane.every(([a, b]) => b < start || a > end))
  if (index < 0) index = lanes.push([]) - 1
  lanes[index].push([start, end])
  return index
}

// Keep independent applications in a consistent left-to-right order at every depth.
function componentOrder(diagram: DiagramInput) {
  const neighbors = new Map(diagram.layers.flatMap(l => l.nodes.map(n => [n.id, [] as string[]] as const)))
  for (const { from, to } of diagram.edges) {
    if (!neighbors.has(from) || !neighbors.has(to)) continue
    neighbors.get(from)!.push(to)
    neighbors.get(to)!.push(from)
  }
  const order = new Map<string, number>()
  for (const id of neighbors.keys()) {
    if (order.has(id)) continue
    const rank = order.size
    const queue = new Set([id])
    for (const node of queue) {
      order.set(node, rank)
      for (const next of neighbors.get(node)!) queue.add(next)
    }
  }
  return order
}

export function computeArchitectureLayout(diagram: DiagramInput, columns: 3 | 5 = 5): ComputedArchLayout {
  const NODE_H = 64
  const order = componentOrder(diagram)
  // A visual row is a routing surface, not another dependency depth.
  const rows = diagram.layers.flatMap(layer => {
    const nodes = [...layer.nodes].sort((a, b) => order.get(a.id)! - order.get(b.id)!)
    const count = Math.ceil(nodes.length / columns)
    return Array.from({ length: count }, (_, i) => ({
      name: layer.name, continuation: i > 0,
      nodes: nodes.slice(Math.ceil(i * nodes.length / count), Math.ceil((i + 1) * nodes.length / count)),
    }))
  })
  // Reserve horizontal space only in the gap used by a lateral edge.
  const positions = new Map(rows.flatMap((l, row) => l.nodes.map((n, col) => [n.id, { row, col }] as const)))
  const gaps = rows.map(row => row.nodes.map(() => 32))
  for (const edge of diagram.edges) {
    const a = positions.get(edge.from)
    const b = positions.get(edge.to)
    if (a && b && a.row === b.row && Math.abs(a.col - b.col) === 1 && edge.label) {
      const col = Math.min(a.col, b.col)
      gaps[a.row][col] = Math.max(gaps[a.row][col], snapUp4(measureTextPx(edge.label, 11.5) + 32))
    }
  }
  const ZONE_PAD_X = 32
  const ZONE_TOP_PAD = 40
  const ZONE_BOT_PAD = 24
  const MARGIN_X = 24
  const MARGIN_TOP = 20
  const MARGIN_BOT = 20

  // 1. Measure node widths on a 4px grid
  const measuredLayers = rows.map((layer, lIdx) => {
    const nodes = layer.nodes.map((n, cIdx) => {
      const sub = (n.sublabel || '').trim()
      const labelW = measureTextPx(n.label, 13, false)
      const subW = sub ? measureTextPx(sub, 10.5, true) : 0
      const w = snapUp4(Math.max(176, Math.max(labelW, subW) + 44))
      return {
        id: n.id,
        label: n.label,
        sublabel: sub,
        layerIdx: lIdx,
        colIdx: cIdx,
        w,
        h: NODE_H,
        x: 0,
        y: 0,
      }
    })
    const rowW = nodes.reduce((sum, item, i) => sum + item.w + (i ? gaps[lIdx][i - 1] : 0), 0)
    return { ...layer, nodes, rowW, gaps: gaps[lIdx] }
  })

  const maxRowW = measuredLayers.reduce((m, l) => Math.max(m, l.rowW), 0)
  const zoneW = snapUp4(Math.max(680, maxRowW + ZONE_PAD_X * 2))
  let zoneX = MARGIN_X

  // Position nodes horizontally inside each layer (4px grid)
  const nodeMap = new Map<string, LayoutNode>()
  for (const layer of measuredLayers) {
    let curX = snap4(zoneX + (zoneW - layer.rowW) / 2)
    for (const n of layer.nodes) {
      n.x = curX
      curX += n.w + layer.gaps[n.colIdx]
      nodeMap.set(n.id, n)
    }
  }

  // 2. Classify edges and count horizontal routing lanes needed per inter-layer channel
  // Channel `c` sits below layer `c` (for c = 0 .. layers.length - 1, where last channel is bottom u-bend space)
  const validEdges = diagram.edges.filter((e) => {
    const s = nodeMap.get(e.from)
    const t = nodeMap.get(e.to)
    return Boolean(s && t && s.id !== t.id)
  })

  type EdgePlan = {
    raw: DiagramEdgeInput
    src: LayoutNode
    dst: LayoutNode
    kind: 'adjDown' | 'adjUp' | 'sameAdj' | 'sameSkip' | 'skip'
    srcChannel?: number
    dstChannel?: number
    srcLane?: number
    dstLane?: number
    bypassIdx?: number
    left?: boolean
  }

  const channels = measuredLayers.map((): Lanes => [])
  // A lane can be reused by disjoint spans, including their entry/exit channels.
  const leftLanes: Lanes = []
  const rightLanes: Lanes = []
  const plans: EdgePlan[] = []

  for (const e of validEdges) {
    const src = nodeMap.get(e.from)!
    const dst = nodeMap.get(e.to)!
    const dLayer = dst.layerIdx - src.layerIdx

    if (dLayer === 0 && Math.abs(dst.colIdx - src.colIdx) === 1) {
      plans.push({ raw: e, src, dst, kind: 'sameAdj' })
    } else if (Math.abs(dLayer) <= 1) {
      const ch = Math.min(src.layerIdx, dst.layerIdx)
      const lane = reserveLane(channels[ch], Math.min(src.x, dst.x), Math.max(src.x + src.w, dst.x + dst.w))
      const kind = dLayer === 0 ? 'sameSkip' : dLayer > 0 ? 'adjDown' : 'adjUp'
      plans.push({ raw: e, src, dst, kind, srcChannel: ch, srcLane: lane })
    } else {
      const srcCh = dLayer > 0 ? src.layerIdx : src.layerIdx - 1
      const dstCh = dLayer > 0 ? dst.layerIdx - 1 : dst.layerIdx
      const left = src.x + src.w / 2 + dst.x + dst.w / 2 < zoneX * 2 + zoneW
      const laneToSide = (ch: number, node: LayoutNode) => left
        ? reserveLane(channels[ch], 0, node.x + node.w)
        : reserveLane(channels[ch], node.x, Infinity)
      const bIdx = reserveLane(left ? leftLanes : rightLanes, Math.min(srcCh, dstCh), Math.max(srcCh, dstCh))
      plans.push({
        raw: e,
        src,
        dst,
        kind: 'skip',
        srcChannel: srcCh,
        dstChannel: dstCh,
        srcLane: laneToSide(srcCh, src),
        dstLane: laneToSide(dstCh, dst),
        bypassIdx: bIdx,
        left,
      })
    }
  }

  // 3. Assign Y coordinates to zones, nodes, and channels
  const channelTops: number[] = []
  const zones: LayoutZone[] = []
  const leftExtra = leftLanes.length * 20
  zoneX += leftExtra

  let curY = MARGIN_TOP
  for (let lIdx = 0; lIdx < measuredLayers.length; lIdx++) {
    const layer = measuredLayers[lIdx]
    const zY = curY
    const nodeY = zY + (layer.continuation ? 0 : ZONE_TOP_PAD)
    for (const n of layer.nodes) {
      n.x += leftExtra
      n.y = nodeY
    }

    curY = nodeY + NODE_H + ZONE_BOT_PAD
    const eyebrowW = snapUp4(measureTextPx(layer.name, 12, false) + 20)
    if (layer.continuation) {
      const zone = zones[zones.length - 1]
      zone.h = curY - zone.y
    } else zones.push({
      name: layer.name,
      x: zoneX,
      y: zY,
      w: zoneW,
      h: curY - zY,
      labelMaskX: zoneX + 16,
      labelMaskY: zY + 8,
      labelMaskW: eyebrowW,
      labelMaskH: 16,
      labelX: zoneX + 16 + eyebrowW / 2,
      labelY: zY + 20,
    })

    const lanes = channels[lIdx].length
    const isLast = lIdx === measuredLayers.length - 1
    const chH = isLast
      ? lanes > 0
        ? snapUp4(32 + lanes * 24)
        : 0
      : snapUp4(Math.max(measuredLayers[lIdx + 1].continuation ? 12 : 48, (lanes ? 32 : 0) + lanes * 24))
    channelTops.push(curY)
    curY += chH
  }

  const rightExtra = rightLanes.length * 20
  const totalWidth = snapUp4(zoneX + zoneW + MARGIN_X + rightExtra)
  const totalHeight = snapUp4(curY + MARGIN_BOT)

  // 4. Fan attach points per node edge (top / bottom / left / right)
  type PortReq = { planIdx: number; role: 'src' | 'dst'; sortKey: number }
  const topPorts = new Map<string, PortReq[]>()
  const botPorts = new Map<string, PortReq[]>()
  const leftPorts = new Map<string, PortReq[]>()
  const rightPorts = new Map<string, PortReq[]>()

  const pushPort = (map: Map<string, PortReq[]>, nodeId: string, req: PortReq) => {
    const arr = map.get(nodeId) || []
    arr.push(req)
    map.set(nodeId, arr)
  }

  plans.forEach((p, idx) => {
    const srcCenter = p.src.x + p.src.w / 2
    const dstCenter = p.dst.x + p.dst.w / 2
    if (p.kind === 'adjDown') {
      pushPort(botPorts, p.src.id, { planIdx: idx, role: 'src', sortKey: dstCenter })
      pushPort(topPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey: srcCenter })
    } else if (p.kind === 'adjUp') {
      pushPort(topPorts, p.src.id, { planIdx: idx, role: 'src', sortKey: dstCenter })
      pushPort(botPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey: srcCenter })
    } else if (p.kind === 'sameAdj') {
      if (p.dst.x > p.src.x) {
        pushPort(rightPorts, p.src.id, { planIdx: idx, role: 'src', sortKey: idx })
        pushPort(leftPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey: idx })
      } else {
        pushPort(leftPorts, p.src.id, { planIdx: idx, role: 'src', sortKey: idx })
        pushPort(rightPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey: idx })
      }
    } else if (p.kind === 'sameSkip') {
      pushPort(botPorts, p.src.id, { planIdx: idx, role: 'src', sortKey: dstCenter })
      pushPort(botPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey: srcCenter })
    } else {
      const down = p.src.layerIdx < p.dst.layerIdx
      const sortKey = (p.left ? -1 : 1) * (99999 + p.bypassIdx!)
      pushPort(down ? botPorts : topPorts, p.src.id, { planIdx: idx, role: 'src', sortKey })
      pushPort(down ? topPorts : botPorts, p.dst.id, { planIdx: idx, role: 'dst', sortKey })
    }
  })

  const srcCoord = new Array<[number, number]>(plans.length)
  const dstCoord = new Array<[number, number]>(plans.length)
  const channelUsedX = channels.map(() => new Set<number>())

  const claimChannelX = (ch: number, preferredX: number, minX: number, maxX: number): number => {
    const used = channelUsedX[ch]
    // Search the entire face on the 4px grid before reducing port spacing.
    for (const spacing of [12, 8, 4]) {
      for (let delta = 0; delta <= maxX - minX; delta += 4) {
        for (const x of [preferredX + delta, preferredX - delta]) {
          if (x < minX || x > maxX || used.has(x)) continue
          if (spacing >= 8 && (used.has(x - 4) || used.has(x + 4))) continue
          if (spacing === 12 && (used.has(x - 8) || used.has(x + 8))) continue
          used.add(x)
          return x
        }
      }
    }
    return preferredX
  }

  const assignHorizEdgePorts = (map: Map<string, PortReq[]>, isTop: boolean) => {
    for (const [nodeId, list] of map.entries()) {
      const node = nodeMap.get(nodeId)!
      list.sort((a, b) => a.sortKey - b.sortKey)
      const cornerMargin = 16
      const minX = node.x + 12
      const maxX = node.x + node.w - 12
      const span = Math.max(16, node.w - cornerMargin * 2)
      const y = isTop ? node.y : node.y + node.h
      const ch = isTop ? Math.max(0, node.layerIdx - 1) : node.layerIdx
      list.forEach((req, i) => {
        const rawX = snap4(node.x + cornerMargin + (span * (i + 1)) / (list.length + 1))
        const px = claimChannelX(ch, rawX, minX, maxX)
        if (req.role === 'src') srcCoord[req.planIdx] = [px, y]
        else dstCoord[req.planIdx] = [px, y]
      })
    }
  }

  const assignVertEdgePorts = (map: Map<string, PortReq[]>, isLeft: boolean) => {
    for (const [nodeId, list] of map.entries()) {
      const node = nodeMap.get(nodeId)!
      const cornerMargin = 12
      const span = Math.max(16, node.h - cornerMargin * 2)
      const x = isLeft ? node.x : node.x + node.w
      list.forEach((req, i) => {
        const py = snap4(node.y + (list.length === 2 ? 24 + i * 28 : cornerMargin + (span * (i + 1)) / (list.length + 1)))
        if (req.role === 'src') srcCoord[req.planIdx] = [x, py]
        else dstCoord[req.planIdx] = [x, py]
      })
    }
  }

  assignHorizEdgePorts(topPorts, true)
  assignHorizEdgePorts(botPorts, false)
  assignVertEdgePorts(leftPorts, true)
  assignVertEdgePorts(rightPorts, false)

  // 5. Build orthogonal paths + collision-checked label masks
  const allNodes = measuredLayers.flatMap((l) => l.nodes)
  const placedMasks: { x: number; y: number; w: number; h: number }[] = []
  const edges: LayoutEdge[] = []

  const laneYOf = (chIdx: number, laneIdx: number) =>
    snap4(channelTops[chIdx] + 24 + laneIdx * 24)

  plans.forEach((p, idx) => {
    const [x1, y1] = srcCoord[idx]
    const [x2, y2] = dstCoord[idx]
    const dashed = Boolean(p.raw.dashed)

    let pts: [number, number][]
    let labelAnchor: { mode: 'aboveHoriz' | 'besideVert'; cx: number; y: number } | null = null

    if (p.kind === 'sameAdj') {
      if (y1 === y2) {
        pts = [
          [x1, y1],
          [x2, y2],
        ]
        labelAnchor = { mode: 'aboveHoriz', cx: (x1 + x2) / 2, y: y1 }
      } else {
        const midX = snap4((x1 + x2) / 2)
        pts = [
          [x1, y1],
          [midX, y1],
          [midX, y2],
          [x2, y2],
        ]
      }
    } else if (p.kind === 'adjDown' || p.kind === 'adjUp') {
      const ly = laneYOf(p.srcChannel!, p.srcLane!)
      if (x1 === x2) {
        pts = [
          [x1, y1],
          [x2, y2],
        ]
        labelAnchor = { mode: 'besideVert', cx: x1, y: (y1 + y2) / 2 }
      } else {
        pts = [
          [x1, y1],
          [x1, ly],
          [x2, ly],
          [x2, y2],
        ]
        labelAnchor =
          Math.abs(x2 - x1) >= 88
            ? { mode: 'aboveHoriz', cx: (x1 + x2) / 2, y: ly }
            : { mode: 'besideVert', cx: x1, y: (y1 + ly) / 2 }
      }
    } else if (p.kind === 'sameSkip') {
      const ly = laneYOf(p.srcChannel!, p.srcLane!)
      pts = [
        [x1, y1],
        [x1, ly],
        [x2, ly],
        [x2, y2],
      ]
      labelAnchor = { mode: 'aboveHoriz', cx: (x1 + x2) / 2, y: ly }
    } else {
      const margin = 24 + p.bypassIdx! * 20
      const bx = p.left ? zoneX - margin : zoneX + zoneW + margin
      const ly1 = laneYOf(p.srcChannel!, p.srcLane!)
      const ly2 = laneYOf(p.dstChannel!, p.dstLane!)
      pts = [
        [x1, y1],
        [x1, ly1],
        [bx, ly1],
        [bx, ly2],
        [x2, ly2],
        [x2, y2],
      ]
      // Long margins carry several parallel lines. Prefer a horizontal run.
      const [x, y] = Math.abs(x1 - bx) >= Math.abs(x2 - bx) ? [x1, ly1] : [x2, ly2]
      labelAnchor = Math.abs(x - bx) > measureTextPx(p.raw.label || '', 11.5) + 36
        ? { mode: 'aboveHoriz', cx: (x + bx) / 2, y }
        : { mode: 'besideVert', cx: bx, y: (ly1 + ly2) / 2 }
    }

    const simplified = simplifyOrthogonal(pts)
    const isLine = simplified.length === 2

    let edgeLabel: LayoutEdgeLabel | undefined
    const labelText = (p.raw.label || '').trim()
    if (labelText) {
      const maskW = snapUp4(measureTextPx(labelText, 11.5, false) + 16)
      const maskH = 16
      // Try the preferred segment first, then other points on this same edge.
      // Do not let a displaced count obscure a node or another count.
      const tryLabel = (x: number, y: number) => {
        const maskX = snap4(x)
        const maskY = snap4(y)
        const rect = { x: maskX, y: maskY, w: maskW, h: maskH }
        if (maskX < 4 || maskY < 4 || maskY + maskH > totalHeight - 4) return
        if (allNodes.some(n => rectsOverlap(rect, n, 4)) || placedMasks.some(m => rectsOverlap(rect, m, 4))) return
        if (zones.some(z => rectsOverlap(rect, { x: z.labelMaskX, y: z.labelMaskY, w: z.labelMaskW, h: z.labelMaskH }))) return
        placedMasks.push(rect)
        edgeLabel = { text: labelText, maskX, maskY, maskW, maskH, textX: maskX + maskW / 2, textY: maskY + 12 }
      }
      if (labelAnchor?.mode === 'aboveHoriz') tryLabel(labelAnchor.cx - maskW / 2, labelAnchor.y - 6 - maskH)
      else if (labelAnchor) tryLabel(labelAnchor.cx + 8, labelAnchor.y - maskH / 2)
      for (let i = 1; !edgeLabel && i < simplified.length; i++) {
        const [ax, ay] = simplified[i - 1]
        const [bx, by] = simplified[i]
        for (const fraction of [0.5, 0.25, 0.75]) {
          const x = ax + (bx - ax) * fraction
          const y = ay + (by - ay) * fraction
          if (ax === bx && Math.min(Math.abs(y - ay), Math.abs(y - by)) >= 12) {
            tryLabel(x + 8, y - maskH / 2)
            if (!edgeLabel) tryLabel(x - maskW - 8, y - maskH / 2)
          } else if (ay === by && Math.min(Math.abs(x - ax), Math.abs(x - bx)) >= maskW / 2) {
            tryLabel(x - maskW / 2, y - 6 - maskH)
            if (!edgeLabel) tryLabel(x - maskW / 2, y + 8)
          }
          if (edgeLabel) break
        }
      }
    }

    edges.push({
      from: p.src.id,
      to: p.dst.id,
      title: [p.src.label + ' → ' + p.dst.label, labelText].filter(Boolean).join(' · '),
      key: `${p.src.id}->${p.dst.id}-${idx}`,
      isLine,
      x1: isLine ? simplified[0][0] : undefined,
      y1: isLine ? simplified[0][1] : undefined,
      x2: isLine ? simplified[1][0] : undefined,
      y2: isLine ? simplified[1][1] : undefined,
      d: isLine ? undefined : buildRoundedOrthogonalPath(simplified, 8),
      dashed,
      label: edgeLabel,
    })
  })

  return {
    // A long type-only label may extend past the last bypass lane.
    width: placedMasks.reduce((w, mask) => Math.max(w, mask.x + mask.w + 16), totalWidth),
    height: totalHeight,
    zones,
    nodes: allNodes,
    edges,
  }
}
