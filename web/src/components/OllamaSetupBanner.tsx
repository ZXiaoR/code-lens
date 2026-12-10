import { useState } from 'react'
import type { OllamaStatus } from '../types'

interface OllamaSetupBannerProps {
  status: OllamaStatus
  recommendedModel: string
  rechecking: boolean
  onRecheck: () => void
}

export function OllamaSetupBanner({
  status,
  recommendedModel,
  rechecking,
  onRecheck,
}: OllamaSetupBannerProps) {
  const [dismissed, setDismissed] = useState(false)
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null)

  if (status === 'ready' || dismissed) return null

  const copyCommand = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd)
    setCopiedCmd(cmd)
    setTimeout(() => setCopiedCmd((cur) => (cur === cmd ? null : cur)), 1600)
  }

  const isOffline = status === 'offline'
  const primaryCmd = isOffline ? 'ollama serve' : `ollama pull ${recommendedModel}`
  const installCmd = 'brew install ollama'

  return (
    <div className={`setup-banner ${isOffline ? 'is-offline' : 'is-empty'}`} role="status">
      <div className="setup-banner-left">
        <span className="setup-dot" aria-hidden="true" />
        <span className="setup-text">
          {isOffline ? '本地 Ollama 未启动（源码浏览与跳转仍可正常使用）' : '本地尚未拉取模型'}
        </span>
        {isOffline && (
          <button
            type="button"
            className="cmd-chip"
            title="点击复制安装命令"
            onClick={() => copyCommand(installCmd)}
          >
            <code>{installCmd}</code>
            <span className="cmd-copy">{copiedCmd === installCmd ? '已复制' : '复制'}</span>
          </button>
        )}
        <button
          type="button"
          className="cmd-chip"
          title="点击复制终端命令"
          onClick={() => copyCommand(primaryCmd)}
        >
          <code>{primaryCmd}</code>
          <span className="cmd-copy">{copiedCmd === primaryCmd ? '已复制' : '复制'}</span>
        </button>
      </div>

      <div className="setup-banner-right">
        <button
          type="button"
          className="setup-recheck-btn"
          disabled={rechecking}
          onClick={onRecheck}
        >
          {rechecking ? '检测中...' : '重新检测'}
        </button>
        <button
          type="button"
          className="setup-close-btn"
          title="暂时收起提示"
          aria-label="收起提示"
          onClick={() => setDismissed(true)}
        >
          ×
        </button>
      </div>
    </div>
  )
}
