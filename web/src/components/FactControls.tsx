import { useEffect, useState } from 'react'
import { fetchFacts } from '../api/client'
import type { RepoFactPage } from '../types'

export type Open = (path: string, line?: number) => void

function Pager({ page, total, limit, set }: { page: number; total: number; limit: number; set: (n: number) => void }) {
  if (total <= limit) return null
  return <div className="facts-pager">
    <button type="button" aria-label="上一页" disabled={!page} onClick={() => set(page - 1)}>‹</button>
    {page + 1} / {Math.ceil(total / limit)}
    <button type="button" aria-label="下一页" disabled={(page + 1) * limit >= total} onClick={() => set(page + 1)}>›</button>
  </div>
}

const symbols = { fn: '函数 / 方法', class: '类 / 结构', type: '类型' }

export function SymbolResults({ hash, repoKey, query, hasFiles, open }: {
  hash: string
  repoKey?: string
  query: string
  hasFiles: boolean
  open: Open
}) {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<RepoFactPage>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    const timer = window.setTimeout(() => {
      fetchFacts(hash, query, page, ac.signal, repoKey).then(data => {
        if (!ac.signal.aborted) setData(data)
      }).catch(e => { if (!ac.signal.aborted) setError(String(e.message)) })
    }, 280)
    return () => { window.clearTimeout(timer); ac.abort() }
  }, [hash, repoKey, query, page, retry])

  function changePage(n: number) {
    setPage(n)
    setData(undefined)
    setError('')
  }
  if (hasFiles && data?.total === 0) return null
  return <div className="facts-results">
    {error ? <div className="atlas-error" role="alert">{error}
      <button type="button" onClick={() => { setError(''); setRetry(retry + 1) }}>重试</button></div>
      : !data ? <p role="status">正在查找函数、类和类型…</p>
      : !data.total ? <p role="status">没有匹配的文件、函数、类或类型</p>
      : <>
        <h3>函数、类和类型</h3>
        <div>
          {data.items.map((item, i) =>
            <button className="tree-symbol" key={i} type="button" onClick={() => open(item.file, item.line)}>
              <code>{item.name}</code><span>{symbols[item.kind]}</span>
              <small>{item.file}:{item.line}</small>
            </button>)}
        </div>
        <div className="facts-foot">
          <span aria-live="polite">第 {page * data.limit + 1}–{Math.min(data.total, (page + 1) * data.limit)} 条，共 {data.total} 条</span>
          <Pager page={page} total={data.total} limit={data.limit} set={changePage} />
        </div>
      </>}
  </div>
}
