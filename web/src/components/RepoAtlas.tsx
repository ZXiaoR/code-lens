import { useEffect, useRef, useState } from 'react'
import { formatDuration } from '../lib/format'
import type { AtlasResponse, ReferenceKind, RepoModuleEdge } from '../types'
import { ArchitectureDiagram } from './ArchitectureDiagram'
import { ModuleGuidePanel } from './ModuleGuidePanel'
import { ArchitectureExplorer } from './ArchitectureExplorer'

interface RepoAtlasProps {
  data: AtlasResponse | null
  cachedPaths: Set<string>
  canUseModel: boolean
  generating: boolean
  guidePath: string
  onGenerateModule: (path: string, force: boolean) => void
  clearingCache: boolean
  fileBusy: boolean
  cacheNotice: string
  onClearCache: () => void
  error: string
  onCancel: () => void
  onGenerate: (force: boolean) => void
  onSelectFile: (relPath: string, targetLine?: number) => void
}

const kindNames: Record<ReferenceKind, string> = {
  import: '导入', type_import: '类型引用', re_export: '重导出',
  dynamic_import: '动态导入', require: 'require', module: '模块声明',
}

function ModulePaths({ paths, fallback }: { paths?: string[]; fallback?: string }) {
  if (!paths || paths.length < 2) {
    const label = paths?.[0] || fallback
    return label && label !== '.' ? <code className="module-path-tag">{label}</code> : null
  }
  return (
    <details className="module-paths">
      <summary>包含 {paths.length} 个路径</summary>
      <div>{paths.map(path => <code className="module-path-tag" key={path}>{path}</code>)}</div>
    </details>
  )
}

function ReferenceDetails({ edges, names, open }: {
  names: Map<string, string>
  edges: RepoModuleEdge[]
  open: RepoAtlasProps['onSelectFile']
}) {
  if (!edges.some(edge => edge.examples?.length)) return null
  return (
    <details className="module-references">
      <summary>查看引用依据</summary>
      {edges.map(edge => (
        <div key={edge.to}>
          <strong>{names.get(edge.to) || edge.to} · {edge.count} 条引用</strong>
          {edge.examples.map((example, i) => (
            <button type="button" key={i} onClick={() => open(example.from, example.line)}>
              <code>{example.from}:{example.line}</code>
              <span>{kindNames[example.kind]}{example.target === 'package' ? '包' : ''} → {example.to}</span>
            </button>
          ))}
        </div>
      ))}
    </details>
  )
}

function shortDepName(dep: string): string {
  const parts = dep.split('/')
  return parts[parts.length - 1] || dep
}

export function RepoAtlas({
  data,
  cachedPaths,
  canUseModel,
  generating,
  guidePath,
  onGenerateModule,
  clearingCache,
  fileBusy,
  cacheNotice,
  onClearCache,
  error,
  onGenerate,
  onCancel,
  onSelectFile,
}: RepoAtlasProps) {
  const moduleCards = useRef(new Map<string, HTMLDivElement>())
  const [selectedModule, setSelectedModule] = useState('')
  const [cardPage, setCardPage] = useState(0)
  const [showEntries, setShowEntries] = useState(false)
  const pageSize = 12
  const selectModule = (id: string) => {
    setSelectedModule(id)
    if (!id) return
    if (data?.staticInfo.architectureOverview) {
      const index = (data.atlas?.modules.length ? data.atlas.modules : data.staticInfo.coreModules || [])
        .findIndex(m => m.path === id)
      if (index >= 0) setCardPage(Math.floor(index / pageSize))
    }
    requestAnimationFrame(() => {
      const card = moduleCards.current.get(id)
      card?.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' })
      card?.focus({ preventScroll: true })
    })
  }

  useEffect(() => {
    setSelectedModule('')
    setCardPage(0)
    setShowEntries(false)
  }, [data?.staticInfo.repoHash])

  if (!data) {
    return (
      <main className="reader">
        <div className="empty-state">
          {error ? <p role="alert">{error}</p> : <h2>正在读取项目概览…</h2>}
        </div>
      </main>
    )
  }

  const { staticInfo, atlas } = data
  const diagram = staticInfo.staticDiagram === undefined ? atlas?.diagram : staticInfo.staticDiagram
  const scan = staticInfo.importScan
  const refs = staticInfo.referenceStats
  const exclusions = scan && [
    scan.tests && `${scan.tests} 个测试文件`,
    scan.unsupported && `${scan.unsupported} 个暂不支持导入分析的文件`,
    scan.oversized && `${scan.oversized} 个超大文件`,
    scan.unreadable && `${scan.unreadable} 个无法读取的文件`,
  ].filter(Boolean).join('、')
  const overviewText = atlas?.tagline || staticInfo.summary || ''
  const flowText = atlas?.architectureFlow || staticInfo.architectureFlow || ''
  const hasModelModules = Boolean(atlas?.modules?.length)
  const staticCoreModules = staticInfo.coreModules || []
  const hasModules = staticCoreModules.length > 0
  const overview = staticInfo.architectureOverview
  const moduleCount = hasModelModules ? atlas!.modules.length : staticCoreModules.length
  const pages = Math.ceil(moduleCount / pageSize)
  const page = Math.min(cardPage, Math.max(0, pages - 1))
  const cards = <T,>(items: T[]) => overview ? items.slice(page * pageSize, (page + 1) * pageSize) : items
  const pager = overview && pages > 1 && (
    <div className="arch-pager">
      <button type="button" disabled={!page} onClick={() => { setSelectedModule(''); setCardPage(page - 1) }}>上一组</button>
      <span>{page + 1} / {pages} · 共 {moduleCount} 个模块</span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => { setSelectedModule(''); setCardPage(page + 1) }}>下一组</button>
    </div>
  )
  const moduleGuides = new Map(data.moduleGuides?.map(g => [g.path, g]))
  const guidePanel = (path: string) => (
    <ModuleGuidePanel key={staticInfo.repoHash + ':' + path} guide={moduleGuides.get(path)}
      pending={generating && guidePath === path} error={guidePath === path ? error : ''}
      disabled={generating || !canUseModel || clearingCache}
      onGenerate={force => onGenerateModule(path, force)} onCancel={onCancel} onOpen={onSelectFile} />
  )
  const moduleNames = new Map((hasModelModules ? atlas!.modules : staticCoreModules).map(m => [m.path || m.name, m.name]))

  return (
    <main className="reader">
      <div className="atlas-wrap">
        <header className="atlas-head">
          <div className="atlas-head-left">
            <h1 className="atlas-title">{staticInfo.repoName}</h1>
            <div className="atlas-meta">
              <span>{staticInfo.totalCodeFiles} 个源码文件</span>
              {staticInfo.stack.map((s) => (
                <span key={s} className="atlas-chip">
                  {s}
                </span>
              ))}
            </div>
          </div>
          <div className="atlas-head-right">
            <button
              type="button"
              className="btn-run atlas-clear-cache"
              disabled={clearingCache || generating || fileBusy}
              title={generating || fileBusy ? '请等待分析完成或先停止生成' : '清除当前项目所有模型的导览和文件分析缓存，保留设置与用量记录'}
              onClick={onClearCache}
            >
              {clearingCache ? '清除中…' : '清除项目缓存'}
            </button>
            {generating && (
              <button type="button" className="btn-run" onClick={onCancel}>
                {guidePath ? '停止模块分析 · ' + guidePath : '停止生成'}
              </button>
            )}
            {hasModules && (atlas ? (
              <>
                <span className="status-pill cached">
                  {atlas.provider}
                  {atlas.elapsedMs ? ` · ${formatDuration(atlas.elapsedMs)}` : ''}
                </span>
                <button
                  type="button"
                  className="btn-icon"
                  disabled={clearingCache || generating || !canUseModel}
                  title={canUseModel ? '重新生成全局架构导览' : '请先启动 Ollama 并拉取模型'}
                  aria-label="重新生成全局架构导览"
                  onClick={() => onGenerate(true)}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2.5V5.5H10.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn-run"
                disabled={clearingCache || generating || !canUseModel}
                title={
                  canUseModel
                    ? overview ? '解读代表性顶层分组与协作关系，保留静态模块卡片' : '结合文档和源码节选解释项目定位、模块职责及引用关系'
                    : '请先启动 Ollama 并拉取本地模型'
                }
                onClick={() => onGenerate(false)}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z"
                    fill="currentColor"
                  />
                </svg>
                <span>{generating && !guidePath ? '生成中...' : '生成全局导览'}</span>
              </button>
            ))}
          </div>
        </header>

        {error && <div className="atlas-error" role="alert">{error}</div>}
        {cacheNotice && <div className="atlas-count" role="status">{cacheNotice}</div>}

        {/* 1. 项目是什么（静态简介兜底 / 模型深度定位） */}
        {(overviewText || flowText) && (
          <section className="atlas-card atlas-overview">
            <div className="atlas-overview-head">
              <span className="atlas-overview-label">项目定位</span>
              <span className={`atlas-mode-badge ${atlas ? 'is-model' : ''}`}>
                {atlas?.partial ? '部分使用静态信息' : atlas?.groupRoles ? '模型分层导览' : atlas ? '模型深度导览' : '本地静态扫描'}
              </span>
            </div>
            {atlas?.partial && <div className="atlas-count" role="status">部分解读未通过校验，已保留对应的静态内容。本次结果未缓存，可重新生成。</div>}
            {overviewText && <p className="atlas-tagline">{overviewText}</p>}
            {overview && atlas?.groupRoles && (
              <details className="atlas-group-roles">
                <summary>顶层分组职责 · 已解读 {atlas.groupRoles.length} / {overview.groups.length} 个分组</summary>
                <dl>{atlas.groupRoles.map(({ path, role }) => (
                  <div key={path}><dt>{path === '.' ? '根目录文件' : path}</dt><dd>{role}</dd></div>
                ))}</dl>
              </details>
            )}
            {flowText && <div className="atlas-flow">{flowText}</div>}
            {Boolean(atlas?.collaborations?.length) && (
              <div className="atlas-collaborations">
                <strong>模块协作</strong>
                {atlas?.collaborations?.map(({ from, to, reason, example }) => (
                  <div key={JSON.stringify([from, to])}>
                    <strong>{moduleNames.get(from) || from} → {moduleNames.get(to) || to}</strong>
                    <span>{reason}</span>
                    <button type="button" className="file-pill" onClick={() => onSelectFile(example.from, example.line)}>
                      {kindNames[example.kind]}{example.target === 'package' ? '包' : ''} · {example.from}:{example.line}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {scan && staticInfo.totalCodeFiles > 0 && (
              <div className="atlas-count">
                已扫描 {scan.scanned} 个文件的导入语句{exclusions && `，跳过 ${exclusions}`}
                {refs && <div>仓内文件引用 {refs.fileEdges} 条 · 包级引用 {refs.packageEdges} 条 · 外部或未解析 {refs.unmatched} 处</div>}
              </div>
            )}
            {staticInfo.entrypoints.length > 0 && (
              <div className="module-files">
                <span className="module-deps-label">候选入口</span>
                {staticInfo.entrypoints.slice(0, overview && !showEntries ? 3 : undefined).map(({ path, hint }) => (
                  <button key={path} type="button" className="file-pill" onClick={() => onSelectFile(path)}>
                    {cachedPaths.has(path) && <span className="cached-dot" />}
                    {hint && <span className="entry-hint">{hint}</span>}
                    <span>{path}</span>
                  </button>
                ))}
                {overview && staticInfo.entrypoints.length > 3 && (
                  <button className="file-pill" type="button" aria-expanded={showEntries} onClick={() => setShowEntries(!showEntries)}>
                    {showEntries ? '收起入口' : '另有 ' + (staticInfo.entrypoints.length - 3) + ' 个入口'}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* 2. 静态依赖与模块职责共用模块标识 */}
        {diagram && diagram.layers.length > 0 && (
          overview ? <ArchitectureExplorer key={staticInfo.repoHash} repoName={staticInfo.repoName}
            diagram={diagram} overview={overview} groupRoles={atlas?.groupRoles}
            selectedModule={selectedModule} onSelectModule={selectModule} /> :
          <ArchitectureDiagram
            repoName={staticInfo.repoName}
            diagram={diagram}
            selectedModule={selectedModule}
            onSelectModule={selectModule}
            badge="仓内静态引用"
          />
        )}

        {/* 3. 核心模块职责（静态子包与核心目录职责 / 模型模块深度解读） */}
        {hasModelModules ? (
          <section className="atlas-section">
            <div className="atlas-section-head">
              <h2>核心模块职责</h2>
              {pager || <span className="atlas-count">共 {atlas!.modules.length} 个核心模块</span>}
            </div>
            <div className="module-grid">
              {cards(atlas!.modules).map((m, idx) => (
                <div key={m.id || idx} tabIndex={-1}
                  ref={el => { const id = m.id || m.path || m.name; if (el) moduleCards.current.set(id, el); else moduleCards.current.delete(id) }}
                  className={`atlas-card module-card ${selectedModule === (m.id || m.path || m.name) ? 'is-selected' : ''}`}>

                  <div className="module-card-top">
                    <div className="module-name">{m.name}</div>
                    {m.staticFallback && <span className="atlas-mode-badge">静态信息</span>}
                  </div>
                  <ModulePaths paths={m.paths} fallback={m.path} />
                  <p className="module-role">{m.role || '可生成全局导览，结合源码解释此模块的职责。'}</p>
                  {(m.input || m.output) && <dl className="module-contract">
                    {m.input && <><dt>接收</dt><dd>{m.input}</dd></>}
                    {m.output && <><dt>提供</dt><dd>{m.output}</dd></>}
                  </dl>}
                  {(m.evidence || m.entryReason) && (
                    <div className="module-entry-reason">
                      {m.entryReason}
                      {m.evidence && <button type="button" className="file-pill"
                        onClick={() => onSelectFile(m.evidence!.file, m.evidence!.line)}>
                        {m.evidence.file}:{m.evidence.line}
                      </button>}
                    </div>
                  )}
                  <ReferenceDetails names={moduleNames} edges={staticInfo.moduleEdges.filter(e => e.from === m.path)} open={onSelectFile} />
                  {m.keyFiles.length > 0 && (
                    <div className="module-files">
                      {m.keyFiles.map((f) => (
                        <button
                          key={f}
                          type="button"
                          className="file-pill"
                          onClick={() => onSelectFile(f)}
                        >
                          {cachedPaths.has(f) && <span className="cached-dot" />}
                          <span>{f}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {m.path && guidePanel(m.path)}
                </div>
              ))}
            </div>
          </section>
        ) : (
          hasModules && (
            <section className="atlas-section">
              <div className="atlas-section-head">
                <h2>核心模块职责{atlas?.groupRoles && <span className="atlas-mode-badge">静态分析</span>}</h2>
                {pager || <span className="atlas-count">根据包清单和目录结构初步识别</span>}
              </div>
              <div className="module-grid">
                {cards(staticCoreModules).map((m) => (
                  <div key={m.path} tabIndex={-1}
                    ref={el => { if (el) moduleCards.current.set(m.path, el); else moduleCards.current.delete(m.path) }}
                    className={`atlas-card module-card ${selectedModule === m.path ? 'is-selected' : ''}`}>

                    <div className="module-card-top">
                      <div className="module-title-wrap">
                        <span className="module-name">{m.name}</span>
                        {(m.path !== m.name || (m.paths && (m.paths.length > 1 || m.paths[0] !== m.path))) && (
                          <ModulePaths paths={m.paths} fallback={m.path} />
                        )}
                      </div>
                      <span className="module-file-count">
                        {m.codeCount} 源码
                      </span>
                    </div>
                    <p className="module-role">{m.role || '可生成全局导览，结合源码解释此模块的职责。'}</p>
                    {m.deps.length > 0 && (
                      <div className="module-deps">
                        <span className="module-deps-label">内部依赖</span>
                        {m.deps.map((dep) => (
                          <span key={dep} className="module-dep-chip" title={dep}>
                            {moduleNames.get(dep) || shortDepName(dep)}
                          </span>
                        ))}
                      </div>
                    )}
                    <ReferenceDetails names={moduleNames} edges={staticInfo.moduleEdges.filter(e => e.from === m.path)} open={onSelectFile} />
                    {m.keyFiles.length > 0 && (
                      <div className="module-files">
                        {m.keyFiles.map((f) => (
                          <button
                            key={f}
                            type="button"
                            className="file-pill"
                            onClick={() => onSelectFile(f)}
                          >
                            {cachedPaths.has(f) && <span className="cached-dot" />}
                            <span>{f}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {m.path && guidePanel(m.path)}
                  </div>
                ))}
              </div>
            </section>
          )
        )}

        {!hasModules && !hasModelModules && (
          <p className="atlas-count">暂未识别到可分析的源码模块，可从左侧文件树打开文件。</p>
        )}
      </div>
    </main>
  )
}
