import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchPrompts, savePrompts } from '../api/client'
import type { PromptConfig, PromptPreset } from '../types'

interface PromptModalProps {
  open: boolean
  onClose: () => void
  onSaved: (isCustom: boolean, analysisChanged: boolean) => void
}

type SlotKey = 'block' | 'overview' | 'ask'

const SLOTS: { key: SlotKey; label: string }[] = [
  { key: 'block', label: '右侧边注' },
  { key: 'overview', label: '顶部摘要' },
  { key: 'ask', label: '区块追问' },
]

const PRESET_TAGS: Record<string, string> = {
  architect: '设计意图 · 为什么',
  spec: '还原分支 · 不漏细节',
  beginner: '通俗类比 · 易上手',
  review: '边界隐患 · 找坑',
}

export function PromptModal({ open, onClose, onSaved }: PromptModalProps) {
  const original = useRef<PromptConfig | null>(null)
  const [draft, setDraft] = useState<PromptConfig>({ block: '', overview: '', ask: '' })
  const [defaults, setDefaults] = useState<PromptConfig>({ block: '', overview: '', ask: '' })
  const [presets, setPresets] = useState<PromptPreset[]>([])
  const [activeSlot, setActiveSlot] = useState<SlotKey>('block')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    fetchPrompts()
      .then((res) => {
        original.current = res.current
        setDraft(res.current)
        setDefaults(res.defaults)
        setPresets(res.presets)
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const presetsBySlot = useMemo(() => {
    const build = (slot: SlotKey): PromptPreset[] => {
      const seen = new Set<string>()
      return presets.filter((p) => {
        const val = p.prompts[slot]
        if (typeof val !== 'string' || !val.trim()) return false
        if (slot === 'overview' && p.id === 'spec') return false
        const norm = val.trim()
        if (seen.has(norm)) return false
        seen.add(norm)
        return true
      })
    }
    return { block: build('block'), overview: build('overview'), ask: build('ask') }
  }, [presets])

  if (!open) return null

  const getSlotPreset = (slot: SlotKey): PromptPreset | undefined =>
    presetsBySlot[slot].find((p) => p.prompts[slot] === draft[slot])

  const visiblePresets = presetsBySlot[activeSlot]
  const activeSlotPreset = getSlotPreset(activeSlot)
  const isSlotDefault = draft[activeSlot] === defaults[activeSlot]
  const isAllDefault =
    draft.block === defaults.block &&
    draft.overview === defaults.overview &&
    draft.ask === defaults.ask

  const handleSave = async () => {
    setSaving(true)
    setError('')
    try {
      const res = await savePrompts(draft)
      const previous = original.current
      onSaved(res.isCustom, previous?.block !== res.current.block || previous.overview !== res.current.overview)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal prompt-modal">
        <div className="modal-head">
          <h3>提示词</h3>
          <button type="button" className="btn-icon" aria-label="关闭" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="prompt-tabs">
          {SLOTS.map((s) => {
            const matched = getSlotPreset(s.key)
            return (
              <button
                key={s.key}
                type="button"
                className={`prompt-tab ${activeSlot === s.key ? 'is-active' : ''}`}
                onClick={() => setActiveSlot(s.key)}
              >
                <span>{s.label}</span>
                <span className={`slot-pill ${matched ? '' : 'is-custom'}`}>
                  {matched ? matched.name : '自定义'}
                </span>
              </button>
            )
          })}
        </div>

        <div className="prompt-body">
          <div
            className="preset-grid"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, visiblePresets.length)}, minmax(0, 1fr))` }}
          >
            {visiblePresets.map((p) => {
              const selected = activeSlotPreset?.id === p.id
              const text = p.prompts[activeSlot]
              if (!text) return null
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`preset-card ${selected ? 'is-selected' : ''}`}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      [activeSlot]: text,
                    }))
                  }
                >
                  <div className="preset-card-top">
                    <span className="preset-card-name">{p.name}</span>
                    {selected && (
                      <svg className="preset-check" width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M3.5 8.5L6.5 11.5L12.5 4.8"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </div>
                  <span className="preset-card-tag">{PRESET_TAGS[p.id] || ''}</span>
                </button>
              )
            })}
          </div>

          <textarea
            className="prompt-editor-box"
            value={draft[activeSlot]}
            onChange={(e) => setDraft((prev) => ({ ...prev, [activeSlot]: e.target.value }))}
            spellCheck={false}
          />

          {error && <div className="prompt-error">{error}</div>}
        </div>

        <div className="prompt-foot">
          <div className="prompt-foot-left">
            <button
              type="button"
              className="btn"
              disabled={isSlotDefault || saving}
              onClick={() =>
                setDraft((prev) => ({ ...prev, [activeSlot]: defaults[activeSlot] }))
              }
            >
              重置本项
            </button>
            {!isAllDefault && (
              <button
                type="button"
                className="btn-ghost"
                disabled={saving}
                onClick={() => setDraft({ ...defaults })}
              >
                全部默认
              </button>
            )}
          </div>
          <div className="prompt-foot-right">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn-run"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
