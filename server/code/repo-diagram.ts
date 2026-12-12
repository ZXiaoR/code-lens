import type { ArchitectureLevel, RepoDiagram, RepoModuleEdge, RepoStaticModule } from '../../shared/api.js'

/** Condense cycles for ranking only. Both directions survive in the displayed graph. */
export function dependencyDepths(graph: Map<string, string[]>) {
  const order = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const component = new Map<string, number>()
  let count = 0
  function visit(node: string) {
    const position = order.size
    order.set(node, position)
    low.set(node, position)
    stack.push(node)
    for (const to of graph.get(node)!) {
      if (!order.has(to)) {
        visit(to)
        low.set(node, Math.min(low.get(node)!, low.get(to)!))
      } else if (!component.has(to)) {
        low.set(node, Math.min(low.get(node)!, order.get(to)!))
      }
    }
    if (low.get(node) !== position) return
    let member: string
    do {
      member = stack.pop()!
      component.set(member, count)
    } while (member !== node)
    count++
  }
  for (const node of graph.keys()) if (!order.has(node)) visit(node)

  // Tarjan emits sinks first. The reverse order propagates longest paths from importers.
  const dag = Array.from({ length: count }, () => new Set<number>())
  for (const [from, targets] of graph) {
    const source = component.get(from)!
    for (const to of targets) {
      const target = component.get(to)!
      if (source !== target) dag[source].add(target)
    }
  }
  const depth = Array<number>(count).fill(0)
  for (let i = count - 1; i >= 0; i--) {
    for (const j of dag[i]) depth[j] = Math.max(depth[j], depth[i] + 1)
  }
  return (node: string) => depth[component.get(node)!]
}

type DiagramModule = Pick<RepoStaticModule, 'path' | 'name'> &
  (Pick<RepoStaticModule, 'paths' | 'codeCount'> | { memberCount: number })

export function buildModuleDiagram(modules: DiagramModule[], references: RepoModuleEdge[]): RepoDiagram | null {
  if (modules.length < 2) return null
  const graph = new Map(modules.map(m => [m.path, [] as string[]]))
  const connected = new Set<string>()
  const ids = new Map(modules.map((m, i) => [m.path, 'sm' + (i + 1)]))
  const edges: RepoDiagram['edges'] = []
  for (const { from, to, kinds, count } of references) {
    if (from === to || !graph.has(from) || !graph.has(to)) continue
    graph.get(from)!.push(to)
    connected.add(from)
    connected.add(to)
    const typeOnly = kinds.length === 1 && kinds[0] === 'type_import'
    const label = typeOnly ? '类型引用' : kinds.length === 1 && kinds[0] === 'dynamic_import' ? '动态导入' : '引用'
    edges.push({ from: ids.get(from)!, to: ids.get(to)!, label: label + ' × ' + count, dashed: typeOnly })
  }
  const depth = dependencyDepths(graph)
  const rows = new Map<number, DiagramModule[]>()
  for (const mod of modules) {
    const level = connected.has(mod.path) ? depth(mod.path) : Infinity
    if (!rows.has(level)) rows.set(level, [])
    rows.get(level)!.push(mod)
  }
  const layers: RepoDiagram['layers'] = []
  for (const [level, row] of [...rows].sort(([a], [b]) => a - b)) {
    const name = level === Infinity ? ('memberCount' in row[0] ? '未识别到跨目录引用' : '未识别到跨模块引用') : '引用深度 ' + level
    layers.push({ name, nodes: row.map(m => ({
      id: ids.get(m.path)!,
      moduleId: m.path,
      label: m.name,
      sublabel: 'memberCount' in m ? (m.memberCount === 1 ? '查看直接引用' : m.memberCount + ' 个模块 · 展开')
        : m.paths && m.paths.length > 1 ? m.paths.length + ' 个路径 · ' + m.codeCount + ' 个文件'
        : m.paths?.[0] && m.paths[0] !== m.path ? m.paths[0]
        : m.path === m.name || m.path === '.' ? m.codeCount + ' 个文件' : m.path,
    })) })
  }
  return { layers, edges }
}

/** A separate projection for navigation only. Never contract the source graph or model input. */
export function architectureOverview(modules: RepoStaticModule[], edges: RepoModuleEdge[]): ArchitectureLevel | undefined {
  if (modules.length < 2 || (modules.length <= 24 && edges.length <= 60)) return
  return directoryLevel(modules.map(m => m.path), edges, '')
}

// Split where paths first diverge. A module owning a directory's direct files
// can coexist with descendants, so its full path remains a separate leaf.
function directoryLevel(paths: string[], edges: RepoModuleEdge[], parent: string): ArchitectureLevel {
  const parts = paths.map(path => path.split('/'))
  let level = parent ? parent.split('/').length : 0
  while (parts[0][level] && parts.every(p => p[level] === parts[0][level])) level++
  const owners = new Map<string, string>()
  const buckets = new Map<string, { members: string[]; internal: RepoModuleEdge[] }>()
  for (const [i, path] of paths.entries()) {
    const dir = parts[i].slice(0, level + 1).join('/')
    if (!buckets.has(dir)) buckets.set(dir, { members: [], internal: [] })
    buckets.get(dir)!.members.push(path)
    owners.set(path, dir)
  }

  // Each edge contributes once, at its endpoints' first divergent level.
  const pairs = new Map<string, RepoModuleEdge>()
  for (const edge of edges) {
    const from = owners.get(edge.from)
    const to = owners.get(edge.to)
    if (!from || !to) continue
    if (from === to) {
      buckets.get(from)!.internal.push(edge)
      continue
    }
    const key = from + '\0' + to
    const pair = pairs.get(key)
    if (!pair) pairs.set(key, { ...edge, from, to, examples: [] })
    else {
      pair.count += edge.count
      pair.kinds = [...new Set([...pair.kinds, ...edge.kinds])]
    }
  }
  const groups = [...buckets].map(([path, { members, internal }]) => ({
    path, members,
    children: members.length > 1 ? directoryLevel(members, internal, path) : undefined,
  }))
  const nodes = groups.map(({ path, members }) => ({
    path, memberCount: members.length,
    name: path === '.' ? '根目录文件' : path === parent ? '直属文件' : parent ? path.slice(parent.length + 1) : path,
  }))
  const diagram = buildModuleDiagram(nodes, [...pairs.values()])
  if (diagram && (groups.length > 12 || pairs.size > 24)) {
    return { groups, directories: null, neighborhood: diagram }
  }
  return { groups, directories: diagram }
}
