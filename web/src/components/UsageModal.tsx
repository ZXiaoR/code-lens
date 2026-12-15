import { useEffect, useState } from 'react'
import { fetchUsage } from '../api/client'
import { formatDuration } from '../lib/format'
import type { UsageResponse } from '../types'

interface UsageModalProps {
  open: boolean
  onClose: () => void
  onOpenFile: (relPath: string, targetLine?: number) => void
  rootDir: string
  repoName?: string
  clearingCache?: boolean
  clearDisabled?: boolean
  cacheNotice?: string
  onClearCache?: () => void
  onTodayTokens?: (tokens: number) => void
}

export function UsageModal({
  open,
  onClose,
  onOpenFile,
  rootDir,
  repoName,
  clearingCache = false,
  clearDisabled = false,
  cacheNotice = '',
  onClearCache,
  onTodayTokens,
}: UsageModalProps) {
  const [data, setData] = useState<UsageResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expandedPrompt, setExpandedPrompt] = useState<Set<number>>(new Set())

  useEffect(() => {
    if (!open || clearingCache) return
    let active = true
    setData(null)
    setError(null)
    setExpandedPrompt(new Set())
    fetchUsage()
      .then(result => {
        if (!active) return
        setData(result)
        onTodayTokens?.(result.todayTokens)
      })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : String(err)) })
    return () => { active = false }
  }, [open, clearingCache, rootDir, onTodayTokens])

  if (!open) return null

  const providerSummary =
    data && Object.keys(data.byProvider).length > 0
      ? Object.entries(data.byProvider)
          .map(([k, v]) => `${k}: ${v.toLocaleString()}`)
          .join(' · ')
      : '暂无记录'

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal">
        <div className="modal-head">
          <h3>用量与缓存管理</h3>
          <div className="modal-head-actions">
            {onClearCache && (
              <button
                type="button"
                className="btn btn-clear-cache"
                disabled={clearDisabled}
                title={clearDisabled && !clearingCache ? '请等待当前分析完成或先停止生成' : '清除当前项目的分析缓存、全部用量记录和统计'}
                onClick={onClearCache}
              >
                {clearingCache ? '清除中…' : `清除项目缓存${repoName ? ` (${repoName})` : ''}`}
              </button>
            )}
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="modal-body">
          {onClearCache && <p className="usage-cache-notice">清除项目缓存会永久删除当前项目的全部用量记录，包括提示词、源码片段和追问，并重新计算统计。没有路径标识的旧记录按项目名删除，同名项目的旧记录也会被清除。</p>}
          {cacheNotice && <p className="usage-cache-notice" role="status">{cacheNotice}</p>}
          {error && <p style={{ color: '#e11d48' }}>读取失败: {error}</p>}
          {!error && !data && <p>加载中...</p>}
          {data && !clearingCache && (
            <>
              <div className="usage-stats">
                <div className="stat-box">
                  <div className="stat-label">今日消耗（所有项目）</div>
                  <div className="stat-val">{data.todayTokens.toLocaleString()} tokens</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">累计消耗（所有项目）</div>
                  <div className="stat-val">{data.totalTokens.toLocaleString()} tokens</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">分模型统计</div>
                  <div className="stat-val small">{providerSummary}</div>
                </div>
              </div>

              <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
                所有项目共 {data.totalCalls.toLocaleString()} 条用量记录，显示最近 200 条。今日按本机日期统计。
              </p>
              <div className="usage-list">
                {data.entries.length === 0 ? (
                  <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
                    还没有调用记录，完成一次文件分析、导览生成或追问后会显示记录。
                  </p>
                ) : (
                  data.entries.map((entry, idx) => {
                    const u = entry.usage
                    const approx = u?.estimated ? '~' : ''
                    const sec = formatDuration(entry.elapsedMs)
                    const timeStr = entry.ts
                      ? new Date(entry.ts).toLocaleString('zh-CN', { hour12: false })
                      : ''
                    const isPromptOpen = expandedPrompt.has(idx)
                    // Older usage records stored project-level labels in the path field.
                    const projectLabel = !entry.repoKey && /^(?:\((?:全局架构导览|项目架构图)\)$|\((?:模块导览|源码主线)\) )/.test(entry.path)
                    const legacy = !entry.repoKey && typeof entry.path === 'string' && entry.path.match(/^(.+) \(追问 L(\d+)-L\d+\)$/)
                    const file = legacy ? legacy[1] : entry.path
                    const line = legacy ? Number(legacy[2]) : entry.startLine
                    const label = entry.startLine ? `${file} (追问 L${entry.startLine}-L${entry.endLine})` : entry.path
                    const otherRepo = (data.currentRepo && data.currentRepo.rootDir !== rootDir) ||
                      (entry.repoKey ? entry.repoKey !== data.currentRepo?.key : entry.repo && entry.repo !== repoName)

                    return (
                      <div key={`${entry.ts}-${idx}`} className="usage-row">
                        <div className="usage-row-top">
                          {projectLabel || otherRepo ? (
                            <strong>{otherRepo && `${entry.repo} / `}{label}</strong>
                          ) : <button
                            type="button"
                            className="usage-file"
                            onClick={() => {
                              onClose()
                              onOpenFile(file, line)
                            }}
                          >
                            {label}
                          </button>}
                          <div className="usage-meta">
                            <span>{entry.provider}</span>
                            <span>
                              {approx}
                              {(u?.input || 0).toLocaleString()} in / {approx}
                              {(u?.output || 0).toLocaleString()} out
                            </span>
                            {sec && <span>{sec}</span>}
                            <span>{timeStr}</span>
                            {entry.prompt && (
                              <button
                                type="button"
                                className="prompt-toggle"
                                onClick={() =>
                                  setExpandedPrompt((prev) => {
                                    const next = new Set(prev)
                                    if (next.has(idx)) next.delete(idx)
                                    else next.add(idx)
                                    return next
                                  })
                                }
                              >
                                {isPromptOpen ? '收起提示词' : '看提示词'}
                              </button>
                            )}
                          </div>
                        </div>
                        {entry.prompt && isPromptOpen && (
                          <pre className="prompt-pre">{entry.prompt}</pre>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
