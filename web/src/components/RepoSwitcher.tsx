import type { FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import { browseDirs } from '../api/client'
import type { BrowseDirsResponse, RecentRepoItem } from '../types'

interface RepoSwitcherProps {
  rootDir: string
  recentRepos: RecentRepoItem[]
  onSwitchRepo: (targetPath: string) => Promise<void>
}

function shortenParent(fullPath: string): string {
  const idx = fullPath.lastIndexOf('/')
  const parent = idx > 0 ? fullPath.slice(0, idx) : fullPath
  return parent.replace(/^\/Users\/[^/]+/, '~')
}

export function RepoSwitcher({ rootDir, recentRepos, onSwitchRepo }: RepoSwitcherProps) {
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  const [dirData, setDirData] = useState<BrowseDirsResponse | null>(null)
  const [pathInput, setPathInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
        setBrowsing(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        setBrowsing(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const loadDir = async (dir?: string) => {
    setErr('')
    try {
      const res = await browseDirs(dir)
      setDirData(res)
      setPathInput(res.currentDir)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSelect = async (targetPath: string) => {
    if (!targetPath.trim() || busy) return
    if (targetPath === rootDir) {
      setOpen(false)
      setBrowsing(false)
      return
    }
    setBusy(true)
    setErr('')
    try {
      await onSwitchRepo(targetPath.trim())
      setOpen(false)
      setBrowsing(false)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleSubmitPath = (e: FormEvent) => {
    e.preventDefault()
    void handleSelect(pathInput)
  }

  return (
    <div ref={wrapRef} className="repo-switcher">
      <button
        type="button"
        className={`repo-switch-trigger ${open ? 'is-open' : ''}`}
        title="切换本地项目"
        aria-label="切换本地项目"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setBrowsing(false)
          setErr('')
        }}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4.5 6.5L8 10L11.5 6.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div className="repo-popover">
          {recentRepos.length > 0 && !browsing && (
            <div className="repo-recent-list">
              {recentRepos.map((r) => {
                const active = r.path === rootDir
                return (
                  <button
                    key={r.path}
                    type="button"
                    className={`repo-item ${active ? 'is-active' : ''}`}
                    disabled={busy}
                    onClick={() => void handleSelect(r.path)}
                  >
                    <div className="repo-item-main">
                      <span className="repo-item-name">{r.name}</span>
                      <span className="repo-item-dir">{shortenParent(r.path)}</span>
                    </div>
                    {active && (
                      <svg className="model-check" width="13" height="13" viewBox="0 0 16 16" fill="none">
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
            </div>
          )}

          {browsing ? (
            <div className="repo-browser">
              <form className="repo-path-form" onSubmit={handleSubmitPath}>
                <input
                  type="text"
                  className="repo-path-input"
                  placeholder="/path/to/repo 或 ~/..."
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                />
                <button type="submit" className="btn-run repo-open-btn" disabled={busy || !pathInput.trim()}>
                  打开
                </button>
              </form>

              {dirData && (
                <div className="repo-dir-list">
                  {dirData.parentDir && (
                    <button
                      type="button"
                      className="repo-dir-row is-up"
                      onClick={() => void loadDir(dirData.parentDir!)}
                    >
                      <span>↑ ..</span>
                      <span className="repo-item-dir">{shortenParent(dirData.currentDir)}</span>
                    </button>
                  )}
                  {dirData.subdirs.map((d) => (
                    <div key={d.path} className="repo-dir-entry">
                      <button
                        type="button"
                        className="repo-dir-nav"
                        title="进入子目录"
                        onClick={() => void loadDir(d.path)}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M2 4.5C2 3.67 2.67 3 3.5 3H6.2L7.5 4.5H12.5C13.33 4.5 14 5.17 14 6V11.5C14 12.33 13.33 13 12.5 13H3.5C2.67 13 2 12.33 2 11.5V4.5Z"
                            fill="currentColor"
                            fillOpacity="0.16"
                            stroke="currentColor"
                            strokeWidth="1.2"
                          />
                        </svg>
                        <span>{d.name}</span>
                      </button>
                      <button
                        type="button"
                        className="repo-dir-pick"
                        disabled={busy}
                        onClick={() => void handleSelect(d.path)}
                      >
                        选择
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {recentRepos.length > 0 && (
                <button
                  type="button"
                  className="repo-browse-toggle"
                  onClick={() => setBrowsing(false)}
                >
                  ← 最近项目
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="repo-browse-toggle"
              onClick={() => {
                setBrowsing(true)
                void loadDir()
              }}
            >
              浏览其他目录...
            </button>
          )}

          {err && <div className="repo-switch-err">{err}</div>}
        </div>
      )}
    </div>
  )
}
