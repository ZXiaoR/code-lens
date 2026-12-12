import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  analyzeFileStream,
  clearProjectCache,
  type AnalysisMode,
  fetchAtlas,
  fetchFile,
  fetchMeta,
  fetchPrompts,
  fetchTree,
  fetchUsage,
  generateAtlas,
  generateModuleGuide,
  resolveImport,
  resolveSymbol,
  switchRepo,
} from './api/client'
import { CodeReader } from './components/CodeReader'
import { FileTree } from './components/FileTree'
import { OllamaSetupBanner } from './components/OllamaSetupBanner'
import { PromptModal } from './components/PromptModal'
import { RepoAtlas } from './components/RepoAtlas'
import { TopBar } from './components/TopBar'
import { UsageModal } from './components/UsageModal'
import type {
  AtlasResponse,
  FileAnnotation,
  FileResponse,
  OllamaStatus,
  RecentRepoItem,
  TreeNode,
} from './types'

interface LiveJob {
  path: string
  model: string
  statusText: string
  annotation?: FileAnnotation
  mode?: AnalysisMode
  targetStartLine?: number
}

function makeJobKey(model: string, relPath: string): string {
  return `${model}::${relPath}`
}

export function App() {
  const [rootDir, setRootDir] = useState('')
  const [repoName, setRepoName] = useState('')
  const [recentRepos, setRecentRepos] = useState<RecentRepoItem[]>([])
  const [provider, setProvider] = useState('qwen3:14b')
  const [availableProviders, setAvailableProviders] = useState<string[]>([])
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>('ready')
  const [recommendedModel, setRecommendedModel] = useState('qwen3:14b')
  const [recheckingOllama, setRecheckingOllama] = useState(false)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [cachedPaths, setCachedPaths] = useState<Set<string>>(new Set())
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())

  const [currentFile, setCurrentFile] = useState<FileResponse | null>(null)
  const [fileHistory, setFileHistory] = useState<string[]>([])
  const [runningJobs, setRunningJobs] = useState<Record<string, LiveJob>>({})
  const [errorStatus, setErrorStatus] = useState<{ path: string; text: string } | null>(null)

  const [sessionTokens, setSessionTokens] = useState(0)
  const [cacheHits, setCacheHits] = useState(0)
  const [usageModalOpen, setUsageModalOpen] = useState(false)
  const [promptModalOpen, setPromptModalOpen] = useState(false)
  const [isCustomPrompt, setIsCustomPrompt] = useState(false)
  const [atlasData, setAtlasData] = useState<AtlasResponse | null>(null)
  const [atlasGenerating, setAtlasGenerating] = useState(false)
  const [guidePath, setGuidePath] = useState('')
  const [clearingCache, setClearingCache] = useState(false)
  const [cacheNotice, setCacheNotice] = useState('')
  const [atlasError, setAtlasError] = useState('')
  const [jumpTarget, setJumpTarget] = useState<{ symbol?: string; line?: number; seq: number } | null>(null)
  const fileRequestRef = useRef(0)
  const atlasLoadRef = useRef(0)
  const treeLoadRef = useRef(0)

  const currentPathRef = useRef<string | null>(null)
  currentPathRef.current = currentFile?.path ?? null
  const providerRef = useRef(provider)
  providerRef.current = provider
  const atlasControllerRef = useRef<AbortController | null>(null)
  const jobControllersRef = useRef<Map<string, AbortController>>(new Map())

  const cancelAtlas = useCallback(() => {
    atlasControllerRef.current?.abort()
    atlasControllerRef.current = null
    setAtlasGenerating(false)
    setGuidePath('')
  }, [])

  useEffect(() => () => {
    fileRequestRef.current++
    atlasLoadRef.current++
    treeLoadRef.current++
    atlasControllerRef.current?.abort()
    jobControllersRef.current.forEach((controller) => controller.abort())
  }, [])

  const loadTree = useCallback(async (model: string) => {
    const request = ++treeLoadRef.current
    const res = await fetchTree(model)
    if (request !== treeLoadRef.current) return
    setTree(res.tree)
    setCachedPaths(new Set(res.cachedPaths))
  }, [])

  const loadAtlas = useCallback(async (model: string) => {
    const request = ++atlasLoadRef.current
    const treeRequest = ++treeLoadRef.current
    setAtlasError('')
    try {
      const { fileTree, ...res } = await fetchAtlas(model, true)
      if (request !== atlasLoadRef.current) return
      if (fileTree && treeRequest === treeLoadRef.current) {
        setTree(fileTree.tree)
        setCachedPaths(new Set(fileTree.cachedPaths))
      }
      setAtlasData(res)
      if (!fileTree && treeRequest === treeLoadRef.current) await loadTree(model)
    } catch (error) {
      if (request !== atlasLoadRef.current) return
      setAtlasError(error instanceof Error ? error.message : String(error))
      if (treeRequest === treeLoadRef.current) await loadTree(model).catch(() => {})
    }
  }, [loadTree])

  useEffect(() => {
    if (!cacheNotice) return
    const timer = window.setTimeout(() => setCacheNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [cacheNotice])

  const handleClearCache = async () => {
    if (clearingCache || atlasControllerRef.current || jobControllersRef.current.size) return
    const request = ++atlasLoadRef.current
    setClearingCache(true)
    setCacheNotice('')
    setAtlasError('')
    try {
      const { removed } = await clearProjectCache(rootDir)
      if (request !== atlasLoadRef.current) return
      setCachedPaths(new Set())
      setCacheHits(0)
      setAtlasData(prev => prev && { ...prev, moduleGuides: [], atlas: null, cached: false })
      setCacheNotice(removed ? `已清除当前项目的 ${removed} 项缓存` : '当前项目暂无可清除的缓存')
      await loadAtlas(providerRef.current)
    } catch (error) {
      if (request === atlasLoadRef.current) setAtlasError(error instanceof Error ? error.message : String(error))
    } finally {
      setClearingCache(false)
    }
  }

  const handleGenerateAtlas = useCallback(
    async (force: boolean, modulePath = '') => {
      if (atlasControllerRef.current) return
      const repoHash = atlasData?.staticInfo.repoHash
      if (modulePath && !repoHash) return
      const controller = new AbortController()
      atlasControllerRef.current = controller
      setGuidePath(modulePath)
      setAtlasGenerating(true)
      setAtlasError('')
      try {
        if (modulePath && repoHash) {
          const { guide, cached } = await generateModuleGuide({
            repoHash, path: modulePath, provider: providerRef.current, force,
          }, controller.signal)
          if (controller.signal.aborted || guide.provider !== providerRef.current) return
          setAtlasData(prev => prev?.staticInfo.repoHash === repoHash ? {
            ...prev, moduleGuides: [...(prev.moduleGuides || []).filter(g => g.path !== modulePath), guide],
          } : prev)
          if (cached) setCacheHits(n => n + 1)
          else setSessionTokens(n => n + guide.usage.total)
          return
        }
        const res = await generateAtlas(providerRef.current, force, controller.signal)
        if (controller.signal.aborted) return
        setAtlasData(res)
        if (!res.cached && res.atlas?.usage?.total) {
          setSessionTokens((n) => n + (res.atlas?.usage?.total || 0))
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const message = err instanceof Error ? err.message : String(err)
          setAtlasError(modulePath ? modulePath + ' · ' + message : message)
        }
      } finally {
        if (atlasControllerRef.current === controller) {
          atlasControllerRef.current = null
          setAtlasGenerating(false)
        }
      }
    },
    [atlasData?.staticInfo.repoHash],
  )

  const refreshMeta = useCallback(
    async (reloadData = false) => {
      setRecheckingOllama(true)
      try {
        const meta = await fetchMeta()
        setRootDir(meta.rootDir)
        setRepoName(meta.repoName)
        setRecentRepos(meta.recentRepos || [])
        setOllamaStatus(meta.ollamaStatus || (meta.availableProviders.length ? 'ready' : 'no_models'))
        if (meta.recommendedModel) setRecommendedModel(meta.recommendedModel)
        setAvailableProviders(meta.availableProviders)
        setProvider(meta.defaultProvider)
        if (reloadData) {
          await loadAtlas(meta.defaultProvider)
        }
      } finally {
        setRecheckingOllama(false)
      }
    },
    [loadAtlas],
  )

  useEffect(() => {
    void refreshMeta(true)
    fetchUsage()
      .then((u) => {
        if (u.todayTokens > 0) setSessionTokens(u.todayTokens)
      })
      .catch(() => {})
      fetchPrompts()
      .then((p) => setIsCustomPrompt(p.isCustom))
      .catch(() => {})
  }, [refreshMeta])

  const cancelAnalysis = useCallback((targetPath: string, model: string) => {
    const key = makeJobKey(model, targetPath)
    const ac = jobControllersRef.current.get(key)
    if (ac) {
      ac.abort()
      jobControllersRef.current.delete(key)
    }
    setRunningJobs((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const runAnalysis = useCallback(
    async (targetPath: string, model: string, force: boolean, mode: AnalysisMode = 'overview', targetStartLine?: number) => {
      const key = makeJobKey(model, targetPath)
      // Only cancel an existing job for this exact file+model; other files keep running in background
      jobControllersRef.current.get(key)?.abort()
      const ac = new AbortController()
      jobControllersRef.current.set(key, ac)

      setErrorStatus((prev) => (prev?.path === targetPath ? null : prev))
      setRunningJobs((prev) => ({
        ...prev,
        [key]: {
          path: targetPath,
          model, mode, targetStartLine,
          statusText: mode === 'overview' ? `正在准备文件导览 (${model})...` : `正在准备精读 (${model})...`,
        },
      }))

      let reportedTokens = 0
      try {
        await analyzeFileStream(targetPath, model, force, {
          signal: ac.signal, mode, targetStartLine,
          onEvent: (evt) => {
            if (ac.signal.aborted || jobControllersRef.current.get(key) !== ac) return
            if ('annotation' in evt && evt.annotation) {
              const annotation = evt.annotation
              if (currentPathRef.current === targetPath && providerRef.current === model) {
                setCurrentFile((prev) => prev?.path === targetPath ? { ...prev, annotation } : prev)
              }
              if (!(evt.type === 'done' && evt.cached)) {
                const total = annotation.usage?.total || 0
                if (total > reportedTokens) {
                  const delta = total - reportedTokens
                  setSessionTokens((value) => value + delta)
                }
                reportedTokens = total
              }
            }
            if (evt.type === 'init') {
              const initAnn = evt.annotation
              setRunningJobs((prev) => ({
                ...prev,
                [key]: {
                  path: targetPath,
                  model, mode, targetStartLine,
                  statusText: mode === 'overview' ? '正在生成文件导览...' :
                    mode === 'section' ? `正在精读 L${targetStartLine} 起的代码段...` :
                    `正在精读 · 剩余 ${evt.totalBatches} 批...`,
                  annotation: initAnn,
                },
              }))
            } else if (evt.type === 'queued') {
              setRunningJobs((prev) => {
                const cur = prev[key]
                if (!cur) return prev
                return {
                  ...prev,
                  [key]: {
                    ...cur,
                    statusText: `排队等待前序文件完成 (前方 ${evt.position} 个)...`,
                  },
                }
              })
            } else if (evt.type === 'summarizing') {
              setRunningJobs((prev) => {
                const cur = prev[key]
                return cur ? { ...prev, [key]: { ...cur, statusText: evt.kind === 'quick' ? '正在生成文件导览...' : '正在汇总全文概览...' } } : prev
              })
            } else if (evt.type === 'overview') {
              setRunningJobs((prev) => {
                const cur = prev[key]
                if (!cur) return prev
                return {
                  ...prev,
                  [key]: {
                    ...cur,
                    statusText: `文件概览已生成 · 正在保存缓存...`,
                    annotation: evt.annotation || (cur.annotation
                      ? {
                          ...cur.annotation,
                          summary: evt.summary,
                          flow: evt.flow,
                          segments: evt.segments ?? cur.annotation.segments,
                        }
                      : cur.annotation),
                  },
                }
              })
            } else if (evt.type === 'batch') {
              setRunningJobs((prev) => {
                const cur = prev[key]
                if (!cur) return prev
                return {
                  ...prev,
                  [key]: {
                    ...cur,
                    statusText:
                      evt.batchIndex < evt.totalBatches
                        ? `正在精读 ${evt.batchIndex}/${evt.totalBatches} 批`
                        : mode === 'section' ? '本段精读已保存' : '段落已读完 · 正在汇总全文概览...',
                    annotation: evt.annotation || (cur.annotation
                      ? { ...cur.annotation, segments: evt.segments }
                      : cur.annotation),
                  },
                }
              })
            } else if (evt.type === 'done') {
              if (providerRef.current === model) {
                setCachedPaths((prev) => new Set(prev).add(targetPath))
              }
              if (evt.cached) {
                setCacheHits((n) => n + 1)
              }
              if (currentPathRef.current === targetPath && providerRef.current === model) {
                setCurrentFile((prev) =>
                  prev && prev.path === targetPath
                    ? { ...prev, cached: evt.cached, annotation: evt.annotation }
                    : prev,
                )
              }
            }
          },
        })
      } catch (err) {
        if (ac.signal.aborted || (err as Error)?.name === 'AbortError') return
        if (currentPathRef.current === targetPath) {
          setErrorStatus({
            path: targetPath,
            text: `分析失败: ${err instanceof Error ? err.message : String(err)}`,
          })
        }
      } finally {
        if (jobControllersRef.current.get(key) === ac) {
          jobControllersRef.current.delete(key)
          setRunningJobs((prev) => {
            if (!(key in prev)) return prev
            const next = { ...prev }
            delete next[key]
            return next
          })
        }
      }
    },
    [],
  )

  const openFile = useCallback(
    async (
      relPath: string,
      opts: { recordHistory?: boolean; model?: string; targetSymbol?: string; targetLine?: number } = {},
    ) => {
      const request = ++fileRequestRef.current
      const model = opts.model ?? provider
      const recordHistory = opts.recordHistory ?? true

      if (recordHistory && currentPathRef.current && currentPathRef.current !== relPath) {
        const prevPath = currentPathRef.current
        setFileHistory((h) => [...h.slice(-29), prevPath])
      }

      setErrorStatus(null)
      try {
        const data = await fetchFile(relPath, model)
        if (request !== fileRequestRef.current) return false
        setCurrentFile(data)
        if (opts.targetSymbol || opts.targetLine) {
          setJumpTarget({ symbol: opts.targetSymbol, line: opts.targetLine, seq: request })
        } else {
          setJumpTarget(null)
        }
        setExpandedDirs((prev) => {
          const next = new Set(prev)
          const parts = relPath.split('/')
          for (let i = 1; i < parts.length; i++) {
            next.add(parts.slice(0, i).join('/'))
          }
          return next
        })
        if (data.cached && data.annotation) {
          setCachedPaths((prev) => new Set(prev).add(relPath))
          setCacheHits((n) => n + 1)
        }
        return true
      } catch (err) {
        if (request !== fileRequestRef.current) return false
        setErrorStatus({
          path: relPath,
          text: `读取失败: ${err instanceof Error ? err.message : String(err)}`,
        })
        return false
      }
    },
    [provider],
  )

  const handleToggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }, [])

  const handleSwitchRepo = useCallback(
    async (targetPath: string) => {
      fileRequestRef.current++
      atlasLoadRef.current++
      cancelAtlas()
      const res = await switchRepo(targetPath)
      cancelAtlas()
      jobControllersRef.current.forEach((controller) => controller.abort())
      jobControllersRef.current.clear()
      setRunningJobs({})
      setRootDir(res.rootDir)
      setRepoName(res.repoName)
      setRecentRepos(res.recentRepos || [])
      setCurrentFile(null)
      setFileHistory([])
      setTree([])
      setCachedPaths(new Set())
      setExpandedDirs(new Set())
      setErrorStatus(null)
      setAtlasError('')
      setAtlasData(null)
      setCacheNotice('')
      await loadAtlas(providerRef.current)
    },
    [loadAtlas, cancelAtlas],
  )

  const handleChangeProvider = useCallback(
    async (nextModel: string) => {
      cancelAtlas()
      setAtlasData(null)
      setProvider(nextModel)
      await loadAtlas(nextModel)
      if (currentPathRef.current) {
        void openFile(currentPathRef.current, { recordHistory: false, model: nextModel })
      }
    },
    [loadAtlas, openFile, cancelAtlas],
  )

  const handleGoBack = useCallback(() => {
    setFileHistory((prev) => {
      if (prev.length === 0) return prev
      const target = prev[prev.length - 1]
      void openFile(target, { recordHistory: false })
      return prev.slice(0, -1)
    })
  }, [openFile])

  const handleClickImport = useCallback(
    async (spec: string) => {
      if (!currentPathRef.current) return
      const resolved = await resolveImport(currentPathRef.current, spec)
      if (resolved) void openFile(resolved)
    },
    [openFile],
  )

  const handleClickSymbol = useCallback(
    async (spec: string, symbol: string) => {
      if (!currentPathRef.current) return
      const resolved = await resolveSymbol(currentPathRef.current, spec, symbol)
      if (resolved) void openFile(resolved.path, { targetSymbol: resolved.symbol })
    },
    [openFile],
  )

  const analyzingPaths = useMemo(() => {
    const set = new Set<string>()
    for (const job of Object.values(runningJobs)) {
      if (job.model === provider) set.add(job.path)
    }
    return set
  }, [runningJobs, provider])

  const activeJob = currentFile ? runningJobs[makeJobKey(provider, currentFile.path)] : undefined
  const effectiveFile: FileResponse | null =
    currentFile && activeJob?.annotation
      ? { ...currentFile, cached: false, annotation: activeJob.annotation }
      : currentFile
  const isCurrentError = Boolean(currentFile && errorStatus?.path === currentFile.path)
  const effectiveStatusText = activeJob
    ? activeJob.statusText
    : isCurrentError && errorStatus
      ? errorStatus.text
      : ''
  const effectiveStatusKind: '' | 'cached' | 'loading' | 'error' = activeJob
    ? 'loading'
    : isCurrentError
      ? 'error'
      : ''

  return (
    <div className="app-root">
      <TopBar
        rootDir={rootDir}
        repoName={repoName}
        recentRepos={recentRepos}
        onSwitchRepo={handleSwitchRepo}
        sessionTokens={sessionTokens}
        cacheHits={cacheHits}
        provider={provider}
        availableProviders={availableProviders}
        ollamaStatus={ollamaStatus}
        recommendedModel={recommendedModel}
        onRecheckOllama={() => void refreshMeta(true)}
        onChangeProvider={handleChangeProvider}
        isCustomPrompt={isCustomPrompt}
        onOpenUsage={() => setUsageModalOpen(true)}
        onOpenPrompts={() => setPromptModalOpen(true)}
        onGoHome={() => { fileRequestRef.current++; setCurrentFile(null); void loadAtlas(provider) }}
        isHome={!currentFile}
      />
      <OllamaSetupBanner
        status={ollamaStatus}
        recommendedModel={recommendedModel}
        rechecking={recheckingOllama}
        onRecheck={() => void refreshMeta(true)}
      />

      <div className="layout">
        <FileTree
          tree={tree}
          activePath={currentFile?.path ?? null}
          cachedPaths={cachedPaths}
          analyzingPaths={analyzingPaths}
          expandedDirs={expandedDirs}
          onToggleDir={handleToggleDir}
          onCollapseAll={() => setExpandedDirs(new Set())}
          onSelectFile={(p) => void openFile(p)}
        />
        {currentFile ? (
          <CodeReader
            file={effectiveFile}
            provider={provider}
            ollamaReady={ollamaStatus === 'ready'}
            recommendedModel={recommendedModel}
            isBusy={Boolean(activeJob)}
            statusText={effectiveStatusText}
            statusKind={effectiveStatusKind}
            canCancel={Boolean(activeJob)}
            canAnalyzeSection={!activeJob && ollamaStatus === 'ready'}
            analyzingStartLine={activeJob?.targetStartLine}
            onRunGuide={(force = false) => void runAnalysis(currentFile.path, provider, force, 'overview')}
            onRunFull={(force = false) => void runAnalysis(currentFile.path, provider, force, 'full')}
            onAnalyzeSection={(startLine, force = false) => void runAnalysis(currentFile.path, provider, force, 'section', startLine)}
            onCancel={() => cancelAnalysis(currentFile.path, provider)}
            canGoBack={fileHistory.length > 0}
            onGoBack={handleGoBack}
            onClickImport={handleClickImport}
            onClickSymbol={handleClickSymbol}
            jumpTarget={jumpTarget}
            onAddTokens={(tok) => setSessionTokens((n) => n + tok)}
          />
        ) : (
          <RepoAtlas
            data={atlasData}
            cachedPaths={cachedPaths}
            canUseModel={ollamaStatus === 'ready'}
            generating={atlasGenerating}
            guidePath={guidePath}
            onGenerateModule={(path, force) => void handleGenerateAtlas(force, path)}
            clearingCache={clearingCache}
            cacheNotice={cacheNotice}
            fileBusy={Object.keys(runningJobs).length > 0}
            onClearCache={handleClearCache}
            error={atlasError}
            onCancel={cancelAtlas}
            onGenerate={(force) => void handleGenerateAtlas(force)}
            onSelectFile={(p, targetLine) => void openFile(p, { targetLine })}
          />
        )}
      </div>

      <UsageModal
        open={usageModalOpen}
        onClose={() => setUsageModalOpen(false)}
        onOpenFile={(p) => void openFile(p)}
      />

      <PromptModal
        open={promptModalOpen}
        onClose={() => setPromptModalOpen(false)}
        onSaved={(custom) => {
          setIsCustomPrompt(custom)
          void loadTree(provider)
        }}
      />
    </div>
  )
}
