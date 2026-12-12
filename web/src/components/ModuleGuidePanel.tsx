import { useState } from 'react'
import type { ModuleGuide } from '../types'
import { formatDuration } from '../lib/format'

interface Props {
  guide?: ModuleGuide
  pending: boolean
  disabled: boolean
  error?: string
  onGenerate: (force: boolean) => void
  onCancel: () => void
  onOpen: (file: string, line: number) => void
}

const directions = { internal: '模块内部', incoming: '谁引用它', outgoing: '它引用谁' }

export function ModuleGuidePanel({ guide, pending, disabled, error, onGenerate, onCancel, onOpen }: Props) {
  const [expanded, setExpanded] = useState(false)
  const generate = () => {
    setExpanded(true)
    onGenerate(Boolean(guide))
  }
  return (
    <div className="module-guide">
      <div className="module-guide-actions">
        {guide && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起模块导览' : '查看模块导览'}
        </button>}
        {pending ? <button type="button" onClick={onCancel}>停止模块分析</button>
          : (!guide || expanded) && <button type="button" disabled={disabled} onClick={generate}
            title={disabled ? '请确认模型已就绪，等待当前任务结束' : '仅分析当前模块的实现与直接引用'}>
            {guide ? '重新生成模块导览' : '深入分析此模块'}
          </button>}
        {pending && <span role="status">正在分析实现与引用…</span>}
        {guide && !pending && <span>{guide.provider} · {formatDuration(guide.elapsedMs)}</span>}
      </div>
      {error && <div role="alert" className="atlas-error">{error}</div>}
      {guide && expanded && <div className="module-guide-body">
        <strong>职责与边界</strong>
        <p>{guide.role}</p>
        {(guide.input || guide.output) && <dl className="module-contract">
          {guide.input && <><dt>接收</dt><dd>{guide.input}</dd></>}
          {guide.output && <><dt>提供</dt><dd>{guide.output}</dd></>}
        </dl>}
        {guide.implementations.length > 0 && <strong>关键实现</strong>}
        {guide.implementations.map(({ file, line, reason }) => (
          <div key={file + ':' + line}>
            <button type="button" className="file-pill" onClick={() => onOpen(file, line)}>{file}:{line}</button>
            <p>{reason}</p>
          </div>
        ))}
        {guide.relations.length > 0 && <strong>直接引用</strong>}
        {guide.relations.map(({ direction, example: e, reason, purpose }) => (
          <div key={JSON.stringify(e)}>
            <span className="atlas-mode-badge">{directions[direction]}</span>
            {e.kind === 'type_import' && <span className="atlas-mode-badge">类型引用</span>}
            {purpose && <span className="atlas-mode-badge is-model">模型推测用途 · {purpose}</span>}
            <div className="module-files">
              <button type="button" className="file-pill" onClick={() => onOpen(e.from, e.line)}>{e.from}:{e.line}</button>
              <span>→ {e.target === 'package' ? '包 ' : ''}{e.to}</span>
            </div>
            <p>{reason}</p>
          </div>
        ))}
      </div>}
    </div>
  )
}
