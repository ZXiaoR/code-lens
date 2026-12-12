import { useMemo, useRef, useState } from 'react'
import type { ArchitectureLevel, RepoAtlasData, RepoDiagram } from '../types'
import { ArchitectureDiagram } from './ArchitectureDiagram'

// Page by neighbour, not by edge. Both directions of a reciprocal relationship
// must remain visible together, even for a hub with hundreds of importers.
const pageSize = 6
export function directReferences(diagram: RepoDiagram, path: string, page: number, unit = '模块') {
  const nodes = diagram.layers.flatMap(layer => layer.nodes)
  const center = nodes.find(n => n.moduleId === path)!
  const outgoing = new Set<string>()
  const incoming = new Set<string>()
  for (const edge of diagram.edges) {
    if (edge.from === center.id) outgoing.add(edge.to)
    if (edge.to === center.id) incoming.add(edge.from)
  }
  const ids = [...new Set([...outgoing, ...incoming])]
  const visible = new Set(ids.slice(page * pageSize, (page + 1) * pageSize))
  const peers = nodes.filter(n => visible.has(n.id))
  const layers = [
    { name: '引用当前' + unit, nodes: peers.filter(n => !outgoing.has(n.id)) },
    { name: '当前' + unit, nodes: [center] },
    { name: '当前' + unit + '引用（含双向）', nodes: peers.filter(n => outgoing.has(n.id)) },
  ].filter(layer => layer.nodes.length)
  const edges = diagram.edges.filter(e => (e.from === center.id && visible.has(e.to))
    || (e.to === center.id && visible.has(e.from)))
  return { diagram: { layers, edges }, total: ids.length, pages: Math.ceil(ids.length / pageSize) }
}

interface Props {
  repoName: string
  diagram: RepoDiagram
  overview: ArchitectureLevel
  groupRoles?: RepoAtlasData['groupRoles']
  selectedModule: string
  onSelectModule: (path: string) => void
}

// A directory can own direct files with the same path as the directory itself.
// Keep the directory trail separate from the selected leaf's module identity.
function moduleTrail(root: ArchitectureLevel, id: string) {
  const trail: string[] = []
  let group = root.groups.find(g => g.members.includes(id))
  while (group?.children) {
    trail.push(group.path)
    group = group.children.groups.find(g => g.members.includes(id))
  }
  return trail
}

export function ArchitectureExplorer({ repoName, diagram, overview, groupRoles, selectedModule, onSelectModule }: Props) {
  const [trail, setTrail] = useState<string[]>([])
  const [path, setPath] = useState('')
  const [modulePage, setModulePage] = useState(0)
  const [query, setQuery] = useState('')
  const [views, setViews] = useState(new Map<string, { center: string; page: number }>())
  const controls = useRef<HTMLDivElement>(null)
  const dir = trail.at(-1) || ''
  const level = trail.reduce((parent, id) => parent.groups.find(g => g.path === id)!.children!, overview)
  const { groups, directories, neighborhood } = level
  const members = useMemo(() => overview.groups.flatMap(g => g.members), [overview])
  const term = query.trim().toLowerCase()
  const options = term ? members.filter(id => id.toLowerCase().includes(term)) : groups.flatMap(g => g.members)
  const dense = !path && neighborhood
  // Older servers supplied neither diagram for a flat workspace.
  const leaf = path || (!directories && !neighborhood ? groups[0].members[0] : '')
  const center = views.get(dir)?.center || neighborhood?.layers[0].nodes[0].moduleId || groups[0].path
  const page = dense ? views.get(dir)?.page ?? 0 : modulePage
  const setPage = (next: number) => {
    if (dense) setViews(prev => new Map(prev).set(dir, { center, page: next }))
    else setModulePage(next)
  }
  const local = useMemo(() => leaf ? directReferences(diagram, leaf, page)
    : dense ? directReferences(dense, center, page, '分组') : null, [diagram, leaf, page, dense, center])
  const reset = () => {
    setModulePage(0)
    setQuery('')
    onSelectModule('')
  }
  const visit = (ancestors: string[], module = '') => {
    setTrail(ancestors)
    setPath(module)
    reset()
    if (controls.current && controls.current.getBoundingClientRect().top < 0) {
      controls.current.closest('.arch-card')?.scrollIntoView?.({ block: 'start' })
    }
  }
  const openModule = (id: string) => visit(moduleTrail(overview, id), id)
  const enter = (id: string) => {
    const group = groups.find(g => g.path === id)
    if (!group) return
    if (group.children) visit([...trail, id])
    else visit(trail, group.members[0])
  }
  const focusGroup = (id: string) => {
    setViews(prev => new Map(prev).set(dir, { center: id, page: 0 }))
    reset()
  }
  const context = leaf ? '直接引用' : dense ? '同级引用' : dir ? '目录内部' : '目录总览'
  const role = !leaf && trail.length === 1 && groupRoles?.find(g => g.path === dir)?.role
  const currentName = (id: string) => id === dir ? '直属文件' : dir ? id.slice(dir.length + 1) : id
  return (
    <ArchitectureDiagram repoName={repoName} diagram={local?.diagram ?? directories!}
      mode={leaf ? 'direct' : dense ? 'neighbors' : 'directory'} badge={context}
      selectedModule={leaf ? selectedModule : undefined} onSelectModule={leaf ? onSelectModule : enter}>
      <div className="arch-explorer" ref={controls}>
        {(trail.length > 0 || path) && (
          <nav className="arch-crumbs" aria-label="架构图路径">
            <button type="button" onClick={() => visit([])}>返回总览</button>
            {trail.map((id, i) => (
              <button type="button" key={id} title={id}
                aria-current={!path && i === trail.length - 1 ? 'location' : undefined}
                onClick={() => visit(trail.slice(0, i + 1))}>
                {i === 0 ? id : id.slice(trail[i - 1].length + 1)}
              </button>
            ))}
            {path && <strong title={path}>{path === '.' ? '根目录文件' : currentName(path)}</strong>}
          </nav>
        )}
        {role && <p className="arch-group-role"><span className="atlas-mode-badge is-model">分组解读</span> {role}</p>}
        <input type="search" aria-label="筛选模块路径" placeholder="搜索全仓模块" value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && options.length === 1) openModule(options[0]) }} />
        <select aria-label="查看模块直接引用" value={term ? '' : leaf}
          onChange={e => openModule(e.target.value)}>
          <option value="" disabled>{term ? (options.length ? options.length + ' 个匹配模块' : '未找到模块') : '选择模块查看直接引用'}</option>
          {options.map(id => <option key={id} value={id}>{id === '.' ? '根目录文件' : id}</option>)}
        </select>
        {!leaf && <span>{dir ? '本层 ' + groups.length + ' 个分组' : '全仓 ' + members.length + ' 个模块 · ' + diagram.edges.length + ' 组引用'}</span>}
        {dense && <div className="arch-level">
          <span>同级关系</span>
          <select aria-label="切换同级分组" value={center} onChange={e => focusGroup(e.target.value)}>
            {groups.map(g => <option key={g.path} value={g.path}>{currentName(g.path)} · {g.members.length} 个模块</option>)}
          </select>
          <button type="button" onClick={() => enter(center)}>
            {groups.find(g => g.path === center)?.children ? '展开目录' : '查看模块'}
          </button>
        </div>}
        {local && <span aria-live="polite">{local.total} 个相邻{dense ? '分组' : '模块'}</span>}
        {local && local.pages > 1 && <>
          <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page + 1} / {local.pages}</span>
          <button type="button" disabled={page + 1 >= local.pages} onClick={() => setPage(page + 1)}>下一页</button>
        </>}
      </div>
    </ArchitectureDiagram>
  )
}
