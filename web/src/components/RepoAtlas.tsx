import { useMemo } from 'react'
import type { DiagramInput } from '../lib/archLayout'
import type { AtlasResponse } from '../types'
import { ArchitectureDiagram } from './ArchitectureDiagram'

interface RepoAtlasProps {
  data: AtlasResponse | null
  cachedPaths: Set<string>
  canUseModel: boolean
  generating: boolean
  error: string
  onGenerate: (force: boolean) => void
  onSelectFile: (relPath: string) => void
}

export function RepoAtlas({
  data,
  cachedPaths,
  canUseModel,
  generating,
  error,
  onGenerate,
  onSelectFile,
}: RepoAtlasProps) {
  if (!data) {
    return (
      <main className="reader">
        <div className="empty-state">
          <h2>正在扫描仓库结构...</h2>
        </div>
      </main>
    )
  }

  const { staticInfo, atlas } = data

  const resolvedDiagram = useMemo<DiagramInput | null>(() => {
    if (!atlas) return null
    if (atlas.diagram && atlas.diagram.layers.length > 0) return atlas.diagram
    if (atlas.modules.length === 0) return null
    // Client fallback for legacy cached atlas entries without `diagram`
    const half = Math.ceil(atlas.modules.length / 2)
    const top = atlas.modules.slice(0, half).slice(0, 4)
    const bot = atlas.modules.slice(half).slice(0, 4)
    const layers = [
      {
        name: '入口与核心层',
        nodes: top.map((m, i) => ({
          id: `fb${i + 1}`,
          label: m.name.slice(0, 14),
          sublabel: m.keyFiles[0] || '',
          focal: i === 0,
        })),
      },
    ]
    if (bot.length > 0) {
      layers.push({
        name: '服务与支撑层',
        nodes: bot.map((m, i) => ({
          id: `fb${half + i + 1}`,
          label: m.name.slice(0, 14),
          sublabel: m.keyFiles[0] || '',
          focal: false,
        })),
      })
    }
    const edges =
      bot.length > 0
        ? bot.map((_, i) => ({ from: 'fb1', to: `fb${half + i + 1}`, label: '' }))
        : []
    return { layers, edges }
  }, [atlas])

  return (
    <main className="reader">
      <div className="atlas-wrap">
        <header className="atlas-head">
          <div className="atlas-head-left">
            <h1 className="atlas-title">{staticInfo.repoName}</h1>
            <div className="atlas-meta">
              <span>{staticInfo.totalCodeFiles} 源码</span>
              {staticInfo.stack.map((s) => (
                <span key={s} className="atlas-chip">
                  {s}
                </span>
              ))}
            </div>
          </div>
          <div className="atlas-head-right">
            {atlas ? (
              <>
                <span className="status-pill cached">
                  {atlas.provider}
                  {atlas.elapsedMs ? ` · ${(atlas.elapsedMs / 1000).toFixed(1)}s` : ''}
                </span>
                <button
                  type="button"
                  className="btn-icon"
                  disabled={generating || !canUseModel}
                  title={canUseModel ? '重新生成全局路线' : '请先启动 Ollama 并拉取模型'}
                  aria-label="重新生成全局路线"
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
                disabled={generating || !canUseModel}
                title={canUseModel ? '调用本地模型生成全局精读路线' : '请先启动 Ollama 并拉取本地模型'}
                onClick={() => onGenerate(false)}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z"
                    fill="currentColor"
                  />
                </svg>
                <span>{generating ? '生成中...' : '生成全局路线'}</span>
              </button>
            )}
          </div>
        </header>

        {error && <div className="atlas-error">{error}</div>}

        {atlas && (
          <>
            <section className="atlas-card atlas-overview">
              <p className="atlas-tagline">{atlas.tagline}</p>
              {atlas.architectureFlow && (
                <div className="atlas-flow">{atlas.architectureFlow}</div>
              )}
            </section>

            {resolvedDiagram && (
              <ArchitectureDiagram repoName={staticInfo.repoName} diagram={resolvedDiagram} />
            )}

            {atlas.readingPath.length > 0 && (
              <section className="atlas-section">
                <div className="atlas-section-head">
                  <h2>精读路线</h2>
                  <span className="atlas-count" title="已分析 / 总步骤">
                    已分析 {atlas.readingPath.filter((s) => cachedPaths.has(s.path)).length} /{' '}
                    {atlas.readingPath.length}
                  </span>
                </div>
                <ol className="route-list">
                  {atlas.readingPath.map((step, idx) => {
                    const done = cachedPaths.has(step.path)
                    return (
                      <li key={`${step.path}-${idx}`}>
                        <button
                          type="button"
                          className={`route-card ${done ? 'is-done' : ''}`}
                          onClick={() => onSelectFile(step.path)}
                        >
                          <span className="route-num">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <div className="route-main">
                            <div className="route-top">
                              <span className="route-title">{step.title}</span>
                              <span className="route-path">{step.path}</span>
                            </div>
                            {step.focus && <p className="route-focus">{step.focus}</p>}
                          </div>
                          {done && <span className="cached-dot" title="已分析" />}
                        </button>
                      </li>
                    )
                  })}
                </ol>
              </section>
            )}

            {atlas.modules.length > 0 && (
              <section className="atlas-section">
                <div className="atlas-section-head">
                  <h2>架构模块</h2>
                </div>
                <div className="module-grid">
                  {atlas.modules.map((m, idx) => (
                    <div key={idx} className="atlas-card module-card">
                      <div className="module-name">{m.name}</div>
                      <p className="module-role">{m.role}</p>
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
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        <section className="atlas-static-grid">
          {staticInfo.entrypoints.length > 0 && (
            <div className="atlas-card">
              <div className="static-title">入口文件</div>
              <div className="static-list">
                {staticInfo.entrypoints.map((e) => (
                  <button
                    key={e.path}
                    type="button"
                    className="static-row"
                    onClick={() => onSelectFile(e.path)}
                  >
                    <span className="static-path">{e.path}</span>
                    {cachedPaths.has(e.path) && <span className="cached-dot" />}
                  </button>
                ))}
              </div>
            </div>
          )}

          {staticInfo.topHubs.length > 0 && (
            <div className="atlas-card">
              <div className="static-title">核心被引用</div>
              <div className="static-list">
                {staticInfo.topHubs.map((h) => (
                  <button
                    key={h.path}
                    type="button"
                    className="static-row"
                    onClick={() => onSelectFile(h.path)}
                  >
                    <span className="static-path">{h.path}</span>
                    <span className="hub-count">×{h.inboundCount}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {staticInfo.moduleEdges.length > 0 && (
          <section className="atlas-card atlas-edges">
            <div className="static-title">模块依赖</div>
            <div className="edge-list">
              {staticInfo.moduleEdges.map((e, i) => (
                <span key={i} className="edge-chip">
                  {e.from} → {e.to}
                  <span className="edge-n">{e.count}</span>
                </span>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  )
}
