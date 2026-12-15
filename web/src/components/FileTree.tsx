import { useEffect, useMemo, useRef, useState } from 'react'
import { getFileVisual, type FileIconKind } from '../lib/fileIcons'
import type { TreeNode } from '../types'
import { SymbolResults, type Open } from './FactControls'

interface FileTreeProps {
  tree: TreeNode[]
  repoHash?: string
  repoKey?: string
  activePath: string | null
  cachedPaths: Set<string>
  analyzingPaths: Set<string>
  expandedDirs: Set<string>
  onToggleDir: (dirPath: string) => void
  onCollapseAll: () => void
  onSelectFile: Open
}

interface FilteredNode extends TreeNode {
  _forceOpen?: boolean
  children?: FilteredNode[]
}

function filterTree(nodes: TreeNode[], query: string): FilteredNode[] {
  if (!query) return nodes
  const lower = query.toLowerCase()
  const out: FilteredNode[] = []
  for (const n of nodes) {
    if (n.type === 'file') {
      if (n.path.toLowerCase().includes(lower)) out.push(n)
    } else {
      const kids = filterTree(n.children || [], query)
      if (kids.length > 0) out.push({ ...n, children: kids, _forceOpen: true })
    }
  }
  return out
}

function FileTypeIcon({ kind, color }: { kind: FileIconKind; color: string }) {
  if (kind === 'config') {
    return (
      <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
        <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.35" />
        <path
          d="M8 2.2V3.8M8 12.2V13.8M2.2 8H3.8M12.2 8H13.8M3.9 3.9L5.1 5.1M10.9 10.9L12.1 12.1M12.1 3.9L10.9 5.1M5.1 10.9L3.9 12.1"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (kind === 'docker') {
    return (
      <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
        <rect x="2.5" y="6.5" width="3" height="2.6" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
        <rect x="6.5" y="6.5" width="3" height="2.6" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
        <rect x="6.5" y="3.2" width="3" height="2.6" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
        <path d="M2 10.5H13.5C13 12.4 11.2 13.5 8 13.5C4.6 13.5 2.5 12.3 2 10.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'data') {
    return (
      <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
        <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" stroke="currentColor" strokeWidth="1.3" />
        <path d="M3.2 4.2V11.8C3.2 12.8 5.35 13.6 8 13.6C10.65 13.6 12.8 12.8 12.8 11.8V4.2" stroke="currentColor" strokeWidth="1.3" />
        <path d="M3.2 8C3.2 9 5.35 9.8 8 9.8C10.65 9.8 12.8 9 12.8 8" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    )
  }
  if (kind === 'shell') {
    return (
      <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.3" />
        <path d="M4.8 6.2L7 8L4.8 9.8M8.4 9.8H11.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'doc') {
    return (
      <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
        <path d="M3.5 2.5H10L12.5 5V13.5H3.5V2.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        <path d="M5.8 7.2H10.2M5.8 9.8H9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg className="tree-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color }} aria-hidden="true">
      <path d="M3.8 2.5H9.5L12.5 5.5V13.5H3.8V2.5Z" fill="currentColor" fillOpacity="0.1" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M9.5 2.5V5.5H12.5" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  )
}

function TreeBranch({
  nodes,
  activePath,
  cachedPaths,
  analyzingPaths,
  expandedDirs,
  onToggleDir,
  onSelectFile,
}: {
  nodes: FilteredNode[]
  activePath: string | null
  cachedPaths: Set<string>
  analyzingPaths: Set<string>
  expandedDirs: Set<string>
  onToggleDir: (dirPath: string) => void
  onSelectFile: (relPath: string) => void
}) {
  return (
    <>
      {nodes.map((n) => {
        if (n.type === 'dir') {
          const isOpen = Boolean(n._forceOpen) || expandedDirs.has(n.path)
          return (
            <div key={n.path}>
              <button
                type="button"
                className={`tree-dir-btn ${isOpen ? 'is-open' : ''}`}
                aria-expanded={isOpen}
                onClick={() => onToggleDir(n.path)}
              >
                <svg
                  className="tree-chevron"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M6 4.2L10 8L6 11.8"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <svg
                  className="tree-folder-icon"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  {isOpen ? (
                    <path
                      d="M2 4.5C2 3.67 2.67 3 3.5 3H6.2L7.5 4.5H12.5C13.33 4.5 14 5.17 14 6V6.5H3.8L2.4 12.2C2.15 11.9 2 11.5 2 11V4.5ZM3.6 12.5L4.8 7.5H14.2L13 12.5H3.6Z"
                      fill="currentColor"
                      opacity="0.22"
                      stroke="currentColor"
                      strokeWidth="1.15"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <path
                      d="M2 4.5C2 3.67 2.67 3 3.5 3H6.2L7.5 4.5H12.5C13.33 4.5 14 5.17 14 6V11.5C14 12.33 13.33 13 12.5 13H3.5C2.67 13 2 12.33 2 11.5V4.5Z"
                      fill="currentColor"
                      opacity="0.16"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinejoin="round"
                    />
                  )}
                </svg>
                <span className="tree-dir-name">{n.name}</span>
              </button>
              {isOpen && n.children && (
                <div className="tree-children">
                  <TreeBranch
                    nodes={n.children}
                    activePath={activePath}
                    cachedPaths={cachedPaths}
                    analyzingPaths={analyzingPaths}
                    expandedDirs={expandedDirs}
                    onToggleDir={onToggleDir}
                    onSelectFile={onSelectFile}
                  />
                </div>
              )}
            </div>
          )
        }

        const isActive = activePath === n.path
        const isAnalyzing = analyzingPaths.has(n.path)
        const isCached = cachedPaths.has(n.path)
        const visual = getFileVisual(n.name)
        return (
          <button
            key={n.path}
            type="button"
            className={`tree-file-btn ${isActive ? 'active' : ''} ${visual.isConfig ? 'is-config' : ''}`}
            title={n.path}
            onClick={() => onSelectFile(n.path)}
          >
            <FileTypeIcon kind={visual.kind} color={visual.color} />
            <span className="tree-file-name">{n.name}</span>
            {isAnalyzing ? (
              <span className="analyzing-dot" title="后台解读中..." />
            ) : (
              isCached && <span className="cached-dot" title="已缓存" />
            )}
          </button>
        )
      })}
    </>
  )
}

export function FileTree({
  tree,
  repoHash,
  repoKey,
  activePath,
  cachedPaths,
  analyzingPaths,
  expandedDirs,
  onToggleDir,
  onCollapseAll,
  onSelectFile,
}: FileTreeProps) {
  const [search, setSearch] = useState('')
  const query = search.trim()
  const treeRef = useRef<HTMLDivElement>(null)
  const filtered = useMemo(() => filterTree(tree, query), [tree, query])
  const searching = !!query
  const searchLabel = repoHash ? '搜索文件、函数、类或类型' : '搜索文件'

  useEffect(() => {
    const activeEl = treeRef.current?.querySelector('.tree-file-btn.active')
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' })
  }, [activePath, searching])

  return (
    <aside className="sidebar">
      <div className="search-box">
        <input
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        {!query && <button
          type="button"
          className="tree-collapse-btn"
          disabled={expandedDirs.size === 0}
          title="折叠全部目录"
          aria-label="折叠全部目录"
          onClick={onCollapseAll}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M5 3.5L8 6.5L11 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M5 12.5L8 9.5L11 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>}
      </div>
      <div ref={treeRef} className="tree">
        {filtered.length > 0 && <div className="tree-files">
          {query && <h3>文件</h3>}
          <TreeBranch
            nodes={filtered}
            activePath={activePath}
            cachedPaths={cachedPaths}
            analyzingPaths={analyzingPaths}
            expandedDirs={expandedDirs}
            onToggleDir={onToggleDir}
            onSelectFile={onSelectFile}
          />
        </div>}
        {repoHash && searching && <SymbolResults key={JSON.stringify([repoHash, query])}
          hash={repoHash} repoKey={repoKey} query={query} hasFiles={filtered.length > 0} open={onSelectFile} />}
        {query && !repoHash && !filtered.length && <p role="status">没有匹配的文件</p>}
      </div>
    </aside>
  )
}
