import type { HomeAtlasResponse } from '../types'
import { LanguageStrip } from './RepositoryFacts'

interface RepoAtlasProps {
  data: HomeAtlasResponse | null
  cacheNotice?: string
  error?: string
}

export function RepoAtlas({ data, cacheNotice = '', error = '' }: RepoAtlasProps) {
  if (!data) {
    return (
      <main className="reader">
        <div className="empty-state">
          {error ? <p role="alert">{error}</p> : <h2>正在读取项目概览…</h2>}
        </div>
      </main>
    )
  }

  const { staticInfo } = data
  const facts = staticInfo.facts
  const overviewText = staticInfo.summary || ''
  const stack = staticInfo.stack || []
  const showOverviewCard = Boolean(overviewText || facts?.extensions?.length)

  return (
    <main className="reader">
      <div className="atlas-wrap">
        <header className="atlas-head">
          <div className="atlas-head-left">
            <h1 className="atlas-title">{staticInfo.repoName}</h1>
            <div className="atlas-meta">
              {typeof staticInfo.totalCodeFiles === 'number' && (
                <span>{staticInfo.totalCodeFiles} 个源码文件</span>
              )}
              {stack.map((s) => (
                <span key={s} className="atlas-chip">
                  {s}
                </span>
              ))}
            </div>
          </div>
        </header>

        {error && <div className="atlas-error" role="alert">{error}</div>}
        {cacheNotice && <div className="atlas-count" role="status">{cacheNotice}</div>}

        {showOverviewCard && (
          <section className="atlas-card atlas-overview">
            {overviewText && (
              <>
                <div className="atlas-overview-head">
                  <span className="atlas-overview-label">项目定位</span>
                </div>
                <p className="atlas-tagline">{overviewText}</p>
              </>
            )}

            {facts && facts.extensions.length > 0 && (
              <LanguageStrip extensions={facts.extensions} totalCodeFiles={staticInfo.totalCodeFiles} />
            )}
          </section>
        )}
      </div>
    </main>
  )
}
