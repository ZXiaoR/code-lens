import { useEffect, useRef, useState } from 'react'
import type { OllamaStatus, RecentRepoItem } from '../types'
import { RepoSwitcher } from './RepoSwitcher'

interface TopBarProps {
  rootDir: string
  repoName: string
  recentRepos: RecentRepoItem[]
  onSwitchRepo: (targetPath: string) => Promise<void>
  sessionTokens: number
  cacheHits: number
  autoAnalyze: boolean
  onToggleAutoAnalyze: (v: boolean) => void
  provider: string
  availableProviders: string[]
  ollamaStatus: OllamaStatus
  recommendedModel: string
  onRecheckOllama: () => void
  onChangeProvider: (p: string) => void
  canAnalyze: boolean
  isBusy: boolean
  isCustomPrompt: boolean
  onAnalyze: () => void
  onReanalyze: () => void
  onOpenUsage: () => void
  onOpenPrompts: () => void
  onGoHome: () => void
  isHome: boolean
}

export function TopBar({
  rootDir,
  repoName,
  recentRepos,
  onSwitchRepo,
  sessionTokens,
  cacheHits,
  autoAnalyze,
  onToggleAutoAnalyze,
  provider,
  availableProviders,
  ollamaStatus,
  recommendedModel,
  onRecheckOllama,
  onChangeProvider,
  canAnalyze,
  isBusy,
  isCustomPrompt,
  onAnalyze,
  onReanalyze,
  onOpenUsage,
  onOpenPrompts,
  onGoHome,
  isHome,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.7" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </span>
        <span className="brand-name">Code Lens</span>
        <span className="brand-sep" aria-hidden="true">/</span>
        <button
          type="button"
          className={`repo-name-btn ${isHome ? 'is-active' : ''}`}
          title="返回全局导览与精读路线"
          onClick={onGoHome}
        >
          {repoName || '...'}
        </button>
        <RepoSwitcher
          rootDir={rootDir}
          recentRepos={recentRepos}
          onSwitchRepo={onSwitchRepo}
        />
      </div>

      <div className="controls">
        <button
          type="button"
          className="usage-btn"
          title="今日累计消耗 · 点击查看全部历史与提示词"
          onClick={onOpenUsage}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2 10.5L5.5 7L8.5 9.5L14 4"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>{sessionTokens.toLocaleString()} tokens</span>
          {cacheHits > 0 && <span className="hit-chip">{cacheHits}</span>}
        </button>

        <button
          type="button"
          className={`prompt-btn ${isCustomPrompt ? 'is-custom' : ''}`}
          title={isCustomPrompt ? '提示词设置（已自定义）' : '提示词设置'}
          onClick={onOpenPrompts}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
            <circle cx="5.5" cy="4.5" r="1.5" fill="#ffffff" stroke="currentColor" strokeWidth="1.45" />
            <circle cx="10.5" cy="8" r="1.5" fill="#ffffff" stroke="currentColor" strokeWidth="1.45" />
            <circle cx="6.5" cy="11.5" r="1.5" fill="#ffffff" stroke="currentColor" strokeWidth="1.45" />
          </svg>
          <span>提示词</span>
          {isCustomPrompt && <span className="prompt-dot" />}
        </button>

        <span className="ctrl-sep" aria-hidden="true" />

        <button
          type="button"
          role="switch"
          aria-checked={autoAnalyze}
          className={`switch-btn ${autoAnalyze ? 'is-on' : ''}`}
          title={autoAnalyze ? '已开启：打开文件自动解读' : '已关闭：打开文件不自动解读'}
          onClick={() => onToggleAutoAnalyze(!autoAnalyze)}
        >
          <span className="switch-track">
            <span className="switch-thumb" />
          </span>
          <span className="switch-label">自动</span>
        </button>

        <div ref={dropdownRef} className="model-dropdown">
          <button
            type="button"
            className={`model-trigger ${menuOpen ? 'is-open' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            title={
              ollamaStatus === 'ready'
                ? '切换本地 Ollama 模型'
                : ollamaStatus === 'no_models'
                  ? `尚未安装本地模型，请运行 ollama pull ${recommendedModel}`
                  : '未连接到本地 Ollama (127.0.0.1:11434)'
            }
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className={`model-dot status-${ollamaStatus}`} aria-hidden="true" />
            <span className="model-current">
              {ollamaStatus === 'ready'
                ? provider
                : ollamaStatus === 'no_models'
                  ? '未安装模型'
                  : 'Ollama 未连接'}
            </span>
            <svg
              className="select-chevron"
              width="11"
              height="11"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.5 6.5L8 10L11.5 6.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>

          {menuOpen && (
            <div className="model-menu" role="listbox" aria-label="本地模型列表">
              {ollamaStatus === 'ready' ? (
                <>
                  {availableProviders.map((p) => {
                    const selected = p === provider
                    return (
                      <button
                        key={p}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`model-option ${selected ? 'is-selected' : ''}`}
                        onClick={() => {
                          setMenuOpen(false)
                          if (p !== provider) onChangeProvider(p)
                        }}
                      >
                        <span className="model-option-name">{p}</span>
                        {selected && (
                          <svg
                            className="model-check"
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M3.5 8.5L6.5 11.5L12.5 4.8"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </button>
                    )
                  })}
                  <button
                    type="button"
                    className="model-refresh-btn"
                    onClick={() => {
                      onRecheckOllama()
                      setMenuOpen(false)
                    }}
                  >
                    ↻ 刷新模型列表
                  </button>
                </>
              ) : (
                <div className="model-empty-hint">
                  <div className="model-empty-title">
                    {ollamaStatus === 'offline' ? '本地 Ollama 服务未启动' : '本地暂无已拉取模型'}
                  </div>
                  <code className="model-empty-cmd">
                    {ollamaStatus === 'offline' ? 'ollama serve' : `ollama pull ${recommendedModel}`}
                  </code>
                  <button
                    type="button"
                    className="model-refresh-btn"
                    onClick={() => {
                      onRecheckOllama()
                      setMenuOpen(false)
                    }}
                  >
                    ↻ 重新检测
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="action-group">
          <button
            type="button"
            className="btn-run"
            disabled={!canAnalyze || isBusy || ollamaStatus !== 'ready'}
            title={
              ollamaStatus !== 'ready'
                ? `请先准备本地模型 (ollama pull ${recommendedModel})`
                : '解读当前文件'
            }
            onClick={onAnalyze}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 1.8L9.6 6.4L14.2 8L9.6 9.6L8 14.2L6.4 9.6L1.8 8L6.4 6.4L8 1.8Z"
                fill="currentColor"
              />
            </svg>
            <span>{isBusy ? '解读中' : '解读'}</span>
          </button>
          <button
            type="button"
            className="btn-icon"
            disabled={!canAnalyze || isBusy || ollamaStatus !== 'ready'}
            title={
              ollamaStatus !== 'ready'
                ? `请先准备本地模型 (ollama pull ${recommendedModel})`
                : '强制重算（忽略缓存）'
            }
            aria-label="强制重算"
            onClick={onReanalyze}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2.5V5.5H10.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  )
}
