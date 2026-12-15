import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  analyzeFileStream,
  StaleAnalysisError,
  clearProjectCache,
  type AnalysisMode,
  fetchAtlas,
  fetchFile,
  fetchMeta,
  fetchPrompts,
  fetchTree,
  fetchUsage,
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
  HomeAtlasResponse,
  FileAnnotation,
  FileResponse,
  OllamaStatus,
  RecentRepoItem,
  SourceVersion,
  TreeNode,
} from './types'

interface LiveJob {
  path: string
  model: string
  statusText: string
  annotation?: FileAnnotation
  targetStartLine?: number
}

type JobSource = SourceVersion & { path: string }

function makeJobKey(model: string, source: JobSource): string {
  return JSON.stringify([source.repoKey, source.path, source.fileHash, model])
}

function sameSource(a: JobSource | null, b: JobSource) {
  return a?.path === b.path && a.repoKey === b.repoKey && a.fileHash === b.fileHash
}

export function App() {
  const [rootDir, setRootDir] = useState('')
  const [repoKey, setRepoKey] = useState('')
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
  const [atlasData, setAtlasData] = useState<HomeAtlasResponse | null>(null)
  const [questionReset, setQuestionReset] = useState(0)
  const [clearingCache, setClearingCache] = useState(false)
  const [cacheNotice, setCacheNotice] = useState('')
  const [atlasError, setAtlasError] = useState('')
  const [jumpTarget, setJumpTarget] = useState<{ symbol?: string; line?: number; seq: number } | null>(null)
  const needsUsageRefresh = useRef(true)
  const promptRevisionRef = useRef(0)
  const fileRequestRef = useRef(0)
  const atlasLoadRef = useRef(0)
  const treeLoadRef = useRef(0)
  const metaLoadRef = useRef(0)

  const currentFileRef = useRef(currentFile)
  currentFileRef.current = currentFile
  const providerRef = useRef(provider)
  providerRef.current = provider
  const jobControllersRef = useRef(new Map<string, JobSource & { controller: AbortController }>())

  useEffect(() => () => {
    fileRequestRef.current++
    atlasLoadRef.current++
    treeLoadRef.current++
    metaLoadRef.current++
    jobControllersRef.current.forEach(({ controller }) => controller.abort())
  }, [])

  const loadTree = useCallback(async (model: string, key: string) => {
    const request = ++treeLoadRef.current
    const res = await fetchTree(model, key)
    if (request !== treeLoadRef.current) return
    setTree(res.tree)
    setCachedPaths(new Set(res.cachedPaths))
  }, [])

  const loadAtlas = useCallback(async (model: string, key: string) => {
    const request = ++atlasLoadRef.current
    const treeRequest = ++treeLoadRef.current
    setAtlasError('')
    try {
      const { fileTree, ...res } = await fetchAtlas(model, true, key)
      if (request !== atlasLoadRef.current) return
      if (fileTree && treeRequest === treeLoadRef.current) {
        setTree(fileTree.tree)
        setCachedPaths(new Set(fileTree.cachedPaths))
      }
      setAtlasData(res)
      if (!fileTree && treeRequest === treeLoadRef.current) await loadTree(model, key)
    } catch (error) {
      if (request !== atlasLoadRef.current) return
      setAtlasError(error instanceof Error ? error.message : String(error))
      if (treeRequest === treeLoadRef.current) await loadTree(model, key).catch(() => {})
    }
  }, [loadTree])

  useEffect(() => {
    if (!cacheNotice) return
    const timer = window.setTimeout(() => setCacheNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [cacheNotice])

  const handleClearCache = async () => {
    if (clearingCache || jobControllersRef.current.size) return
    const request = ++atlasLoadRef.current
    setClearingCache(true)
    setCacheNotice('')
    setAtlasError('')
    try {
      const { removed } = await clearProjectCache(rootDir)
      if (!repoKey || currentFileRef.current?.repoKey === repoKey) setQuestionReset(value => value + 1)
      needsUsageRefresh.current = true
      if (request !== atlasLoadRef.current) return
      setCachedPaths(new Set())
      reloadCurrentFile()
      setCacheHits(0)
      setCacheNotice(`已清除当前项目的 ${removed} 项缓存，并删除该项目的全部用量记录`)
      await loadAtlas(providerRef.current, repoKey)
    } catch (error) {
      if (request === atlasLoadRef.current) setCacheNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setClearingCache(false)
    }
  }

  const refreshMeta = useCallback(
    async (expectedRepo?: string) => {
      const request = ++metaLoadRef.current
      setRecheckingOllama(true)
      try {
        const meta = await fetchMeta(expectedRepo)
        if (request !== metaLoadRef.current) return
        if (expectedRepo && meta.repoKey !== expectedRepo) throw new Error('当前项目已切换，请刷新页面后重试')
        setRootDir(meta.rootDir)
        setRepoKey(meta.repoKey)
        setRepoName(meta.repoName)
        setRecentRepos(meta.recentRepos || [])
        setOllamaStatus(meta.ollamaStatus || (meta.availableProviders.length ? 'ready' : 'no_models'))
        if (meta.recommendedModel) setRecommendedModel(meta.recommendedModel)
        setAvailableProviders(meta.availableProviders)
        if (meta.defaultProvider !== providerRef.current) setCachedPaths(new Set())
        setProvider(meta.defaultProvider)
        await loadAtlas(meta.defaultProvider, meta.repoKey)
      } catch (error) {
        if (request === metaLoadRef.current) {
          setErrorStatus({ path: currentFileRef.current?.path || '', text: error instanceof Error ? error.message : String(error) })
        }
      } finally {
        if (request === metaLoadRef.current) setRecheckingOllama(false)
      }
    },
    [loadAtlas],
  )

  useEffect(() => {
    void refreshMeta()
    fetchPrompts()
      .then((p) => setIsCustomPrompt(p.isCustom))
      .catch(() => {})
  }, [refreshMeta])

  const updateTodayTokens = useCallback((tokens: number) => {
    if (!Number.isFinite(tokens)) return
    needsUsageRefresh.current = false
    setSessionTokens(tokens)
  }, [])

  // The open modal shares its response with the top bar. Also refresh if
  // the user closed it while clearing, and ignore older requests in flight.
  useEffect(() => {
    if (usageModalOpen || clearingCache || !needsUsageRefresh.current) return
    let active = true
    fetchUsage().then(data => {
      if (active) updateTodayTokens(data.todayTokens)
    }).catch(() => {})
    return () => { active = false }
  }, [usageModalOpen, clearingCache, updateTodayTokens])

  const cancelAnalysis = useCallback((key: string) => {
    jobControllersRef.current.get(key)?.controller.abort()
    jobControllersRef.current.delete(key)
    setRunningJobs((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const runAnalysis = useCallback(
    async (file: JobSource, model: string, force: boolean, mode: AnalysisMode = 'overview', targetStartLine?: number) => {
      const source = { repoKey: file.repoKey, path: file.path, fileHash: file.fileHash }
      const targetPath = source.path
      const key = makeJobKey(model, source)
      jobControllersRef.current.get(key)?.controller.abort()
      const ac = new AbortController()
      jobControllersRef.current.set(key, { ...source, controller: ac })

      setErrorStatus((prev) => (prev?.path === targetPath ? null : prev))
      setRunningJobs((prev) => ({
        ...prev,
        [key]: {
          path: targetPath,
          model, targetStartLine,
          statusText: mode === 'overview' ? `正在准备文件导览 (${model})...` : `正在准备精读 (${model})...`,
        },
      }))

      const revision = promptRevisionRef.current
      let reportedTokens = 0
      try {
        await analyzeFileStream(targetPath, model, force, {
          signal: ac.signal, mode, targetStartLine, version: source,
          onEvent: (evt) => {
            if (ac.signal.aborted || jobControllersRef.current.get(key)?.controller !== ac) return
            const usage = evt.type === 'usage' ? evt.usage
              : 'annotation' in evt && !(evt.type === 'done' && evt.cached) ? evt.annotation.usage : undefined
            if (usage && usage.total > reportedTokens) {
              const delta = usage.total - reportedTokens
              setSessionTokens(value => value + delta)
              reportedTokens = usage.total
            }
            // A job may finish under the previous prompt settings. Keep its
            // usage, but leave the current file and cache markers alone.
            if (revision !== promptRevisionRef.current) return
            if (providerRef.current === model && (evt.type === 'batch' || evt.type === 'done')) {
              setCachedPaths(prev => prev.has(targetPath) ? prev : new Set(prev).add(targetPath))
              if (sameSource(currentFileRef.current, source)) {
                const cached = evt.type === 'done' && evt.cached
                setCurrentFile(prev => prev && sameSource(prev, source) ? { ...prev, cached, annotation: evt.annotation } : prev)
              }
            }
            if (evt.type === 'init') {
              const initAnn = evt.annotation
              setRunningJobs((prev) => ({
                ...prev,
                [key]: {
                  path: targetPath,
                  model, targetStartLine,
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
                    annotation: evt.annotation,
                  },
                }
              })
            } else if (evt.type === 'done' && evt.cached) {
              setCacheHits(n => n + 1)
            }
          },
        })
      } catch (err) {
        if (ac.signal.aborted || (err as Error)?.name === 'AbortError') return
        if (revision !== promptRevisionRef.current || providerRef.current !== model ||
          jobControllersRef.current.get(key)?.controller !== ac) return
        if (err instanceof StaleAnalysisError) {
          setCachedPaths(prev => {
            if (!prev.has(targetPath)) return prev
            const next = new Set(prev)
            next.delete(targetPath)
            return next
          })
          setCurrentFile(prev => prev && sameSource(prev, source) ? { ...prev, cached: false, annotation: null } : prev)
        }
        if (sameSource(currentFileRef.current, source)) {
          setErrorStatus({
            path: targetPath,
            text: `分析失败: ${err instanceof Error ? err.message : String(err)}`,
          })
        }
      } finally {
        if (jobControllersRef.current.get(key)?.controller === ac) {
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
      opts: { recordHistory?: boolean; targetSymbol?: string; targetLine?: number } = {},
    ) => {
      const request = ++fileRequestRef.current
      const recordHistory = opts.recordHistory ?? true

      const prevPath = currentFileRef.current?.path
      setErrorStatus(null)
      try {
        const data = await fetchFile(relPath, provider, repoKey)
        if (request !== fileRequestRef.current) return false
        if (recordHistory && prevPath && prevPath !== relPath) setFileHistory(h => [...h.slice(-29), prevPath])
        // A request for an older revision can still be running in the background.
        for (const [key, job] of jobControllersRef.current) {
          if (job.path !== data.path) continue
          if (!sameSource(job, data)) cancelAnalysis(key)
          else if (key === makeJobKey(provider, data)) {
            // A fresh read may have invalidated the in-memory checkpoint even
            // when the main file is unchanged. Wait for a verified next batch.
            setRunningJobs(prev => prev[key]?.annotation
              ? { ...prev, [key]: { ...prev[key], annotation: undefined } } : prev)
          }
        }
        setErrorStatus(null)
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
        const hit = Boolean(data.cached && data.annotation)
        setCachedPaths(prev => {
          if (prev.has(relPath) === hit) return prev
          const next = new Set(prev)
          if (hit) next.add(relPath)
          else next.delete(relPath)
          return next
        })
        if (hit) setCacheHits(n => n + 1)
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
    [provider, repoKey, cancelAnalysis],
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
      const res = await switchRepo(targetPath)
      fileRequestRef.current++
      metaLoadRef.current++
      setRecheckingOllama(false)
      jobControllersRef.current.forEach(({ controller }) => controller.abort())
      jobControllersRef.current.clear()
      setRunningJobs({})
      setRootDir(res.rootDir)
      setRepoKey(res.repoKey)
      setRepoName(res.repoName)
      setRecentRepos(res.recentRepos || [])
      setCurrentFile(null)
      setJumpTarget(null)
      setFileHistory([])
      setTree([])
      setCachedPaths(new Set())
      setExpandedDirs(new Set())
      setErrorStatus(null)
      setAtlasError('')
      setAtlasData(null)
      setCacheNotice('')
      await loadAtlas(providerRef.current, res.repoKey)
    },
    [loadAtlas],
  )

  const reloadCurrentFile = useCallback(() => {
    fileRequestRef.current++
    if (!currentFileRef.current) return
    setCurrentFile(prev => prev && { ...prev, cached: false, annotation: null })
    void openFile(currentFileRef.current.path, { recordHistory: false })
  }, [openFile])

  // A provider change can come from the selector or a connection recheck.
  useEffect(reloadCurrentFile, [reloadCurrentFile])

  function handleChangeProvider(nextModel: string) {
    setAtlasData(null)
    setCachedPaths(new Set())
    setProvider(nextModel)
    void loadAtlas(nextModel, repoKey)
  }

  const handleGoBack = useCallback(() => {
    setFileHistory((prev) => {
      if (prev.length === 0) return prev
      const target = prev[prev.length - 1]
      void openFile(target, { recordHistory: false })
      return prev.slice(0, -1)
    })
  }, [openFile])

  const handleJump = useCallback(async (spec: string, symbol?: string) => {
    const file = currentFileRef.current
    if (!file) return
    const from = file.path
    const request = ++fileRequestRef.current
    try {
      const target = symbol ? await resolveSymbol(from, spec, symbol, file) : await resolveImport(from, spec, file)
      if (request !== fileRequestRef.current) return
      if (!target) {
        setErrorStatus({ path: from, text: `未找到跳转目标 ${symbol || spec}` })
      } else if (typeof target === 'string') {
        void openFile(target)
      } else {
        void openFile(target.path, { targetSymbol: target.symbol, targetLine: target.line })
      }
    } catch (error) {
      if (request === fileRequestRef.current) {
        setErrorStatus({ path: from, text: `跳转失败: ${error instanceof Error ? error.message : String(error)}` })
      }
    }
  }, [openFile])

  const handleAnalyzeSection = useCallback((startLine: number, force = false) => {
    const file = currentFileRef.current
    if (file) void runAnalysis(file, provider, force, 'section', startLine)
  }, [provider, runAnalysis])

  const analyzingPaths = useMemo(() => {
    const set = new Set<string>()
    for (const job of Object.values(runningJobs)) {
      if (job.model === provider) set.add(job.path)
    }
    return set
  }, [runningJobs, provider])

  const activeJob = currentFile ? runningJobs[makeJobKey(provider, currentFile)] : undefined
  const effectiveFile: FileResponse | null =
    currentFile && activeJob?.annotation
      ? { ...currentFile, cached: false, annotation: activeJob.annotation }
      : currentFile
  const hasCurrentError = Boolean(currentFile && errorStatus)
  const effectiveStatusText = activeJob
    ? activeJob.statusText
    : hasCurrentError
      ? errorStatus!.text
      : ''
  const effectiveStatusKind: '' | 'loading' | 'error' = activeJob
    ? 'loading'
    : hasCurrentError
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
        onRecheckOllama={() => void refreshMeta(repoKey)}
        onChangeProvider={handleChangeProvider}
        isCustomPrompt={isCustomPrompt}
        onOpenUsage={() => setUsageModalOpen(true)}
        onOpenPrompts={() => setPromptModalOpen(true)}
        onGoHome={() => { fileRequestRef.current++; setErrorStatus(null); setCurrentFile(null); void loadAtlas(provider, repoKey) }}
        isHome={!currentFile}
      />
      <OllamaSetupBanner
        status={ollamaStatus}
        recommendedModel={recommendedModel}
        rechecking={recheckingOllama}
        onRecheck={() => void refreshMeta(repoKey)}
      />

      <div className="layout">
        <FileTree
          tree={tree}
          repoKey={repoKey}
          repoHash={atlasData?.staticInfo.repoHash}
          activePath={currentFile?.path ?? null}
          cachedPaths={cachedPaths}
          analyzingPaths={analyzingPaths}
          expandedDirs={expandedDirs}
          onToggleDir={handleToggleDir}
          onCollapseAll={() => setExpandedDirs(new Set())}
          onSelectFile={(p, targetLine) => void openFile(p, { targetLine })}
        />
        {currentFile ? (
          <CodeReader
            questionReset={questionReset}
            key={JSON.stringify([currentFile.repoKey, currentFile.path, currentFile.fileHash])}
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
            onRunGuide={(force = false) => void runAnalysis(currentFile, provider, force, 'overview')}
            onRunFull={(force = false) => void runAnalysis(currentFile, provider, force, 'full')}
            onAnalyzeSection={handleAnalyzeSection}
            onCancel={() => cancelAnalysis(makeJobKey(provider, currentFile))}
            canGoBack={fileHistory.length > 0}
            onGoBack={handleGoBack}
            onClickImport={handleJump}
            onClickSymbol={handleJump}
            jumpTarget={jumpTarget}
            onAddTokens={(tok) => setSessionTokens((n) => n + tok)}
          />
        ) : (
          <RepoAtlas
            data={atlasData}
            cacheNotice={cacheNotice}
            error={atlasError || errorStatus?.text || ''}
          />
        )}
      </div>

      <UsageModal
        open={usageModalOpen}
        onClose={() => setUsageModalOpen(false)}
        onOpenFile={(p, targetLine) => void openFile(p, { targetLine })}
        rootDir={rootDir}
        repoName={repoName}
        clearingCache={clearingCache}
        clearDisabled={clearingCache || Object.keys(runningJobs).length > 0 || !rootDir}
        cacheNotice={cacheNotice}
        onClearCache={handleClearCache}
        onTodayTokens={updateTodayTokens}
      />

      <PromptModal
        open={promptModalOpen}
        onClose={() => setPromptModalOpen(false)}
        onSaved={(custom, analysisChanged) => {
          setIsCustomPrompt(custom)
          if (!analysisChanged) return
          promptRevisionRef.current++
          setRunningJobs(jobs => Object.fromEntries(Object.entries(jobs).map(([key, job]) =>
            [key, { ...job, annotation: undefined, statusText: '正在完成旧提示词的分析…' }])))
          setCachedPaths(new Set())
          reloadCurrentFile()
          void loadTree(providerRef.current, repoKey).catch(() => {})
        }}
      />
    </div>
  )
}
