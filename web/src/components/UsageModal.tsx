import { useEffect, useState } from 'react'
import { fetchUsage } from '../api/client'
import { formatDuration } from '../lib/format'
import type { UsageResponse } from '../types'

interface UsageModalProps {
  open: boolean
  onClose: () => void
  onOpenFile: (relPath: string) => void
  repoName?: string
  clearingCache?: boolean
  clearDisabled?: boolean
  cacheNotice?: string
  onClearCache?: () => void
}

export function UsageModal({
  open,
  onClose,
  onOpenFile,
  repoName,
  clearingCache = false,
  clearDisabled = false,
  cacheNotice = '',
  onClearCache,
}: UsageModalProps) {
  const [data, setData] = useState<UsageResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expandedPrompt, setExpandedPrompt] = useState<Set<number>>(new Set())

  useEffect(() => {
    if (!open) return
    setData(null)
    setError(null)
    setExpandedPrompt(new Set())
    fetchUsage()
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
  }, [open])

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
                title={clearDisabled && !clearingCache ? '请等待当前分析完成或先停止生成' : '清除当前项目所有模型的导览和文件分析缓存，保留设置与用量记录'}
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
          {cacheNotice && <p className="usage-cache-notice" role="status">{cacheNotice}</p>}
          {error && <p style={{ color: '#e11d48' }}>读取失败: {error}</p>}
          {!error && !data && <p>加载中...</p>}
          {data && (
            <>
              <div className="usage-stats">
                <div className="stat-box">
                  <div className="stat-label">今日消耗</div>
                  <div className="stat-val">{data.todayTokens.toLocaleString()} tokens</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">累计消耗（全部记录）</div>
                  <div className="stat-val">{data.totalTokens.toLocaleString()} tokens</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">分模型统计</div>
                  <div className="stat-val small">{providerSummary}</div>
                </div>
              </div>

              <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
                共 {data.totalCalls.toLocaleString()} 次调用，下方显示最近 200 条记录；今日按本机日期统计。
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
                    const projectLabel = /^(?:\((?:全局架构导览|项目架构图)\)$|\((?:模块导览|源码主线)\) )/.test(entry.path)

                    return (
                      <div key={`${entry.ts}-${idx}`} className="usage-row">
                        <div className="usage-row-top">
                          {projectLabel ? (
                            <strong>{entry.path}</strong>
                          ) : <button
                            type="button"
                            className="usage-file"
                            onClick={() => {
                              onClose()
                              onOpenFile(entry.path)
                            }}
                          >
                            {entry.path}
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
