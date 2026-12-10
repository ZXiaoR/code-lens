import type { KeyboardEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { OutlineSymbol } from '../lib/symbolJump'

interface FileSearchBarProps {
  open: boolean
  focusSeq: number
  filePath: string
  offsetForNotes: boolean
  lines: string[]
  symbols: OutlineSymbol[]
  onActiveMatchChange: (info: { activeLine: number | null; matchedLines: Set<number> }) => void
  onJumpToLine: (lineNum: number, smooth?: boolean) => void
  onClose: () => void
}

export function FileSearchBar({
  open,
  focusSeq,
  filePath,
  offsetForNotes,
  lines,
  symbols,
  onActiveMatchChange,
  onJumpToLine,
  onClose,
}: FileSearchBarProps) {
  const [query, setQuery] = useState('')
  const [matchIdx, setMatchIdx] = useState(0)
  const [symbolMenuOpen, setSymbolMenuOpen] = useState(false)
  const [symbolIdx, setSymbolIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setQuery('')
    setMatchIdx(0)
    setSymbolMenuOpen(false)
    setSymbolIdx(0)
  }, [filePath])

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    } else {
      setSymbolMenuOpen(false)
      onActiveMatchChange({ activeLine: null, matchedLines: new Set() })
    }
  }, [open, focusSeq, onActiveMatchChange])

  const isAtSymbolMode = query.trimStart().startsWith('@')
  const showSymbols = symbolMenuOpen || isAtSymbolMode

  const symbolFilter = useMemo(() => {
    const trimmed = query.trim()
    const raw = trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed
    return raw.toLowerCase()
  }, [query])

  const filteredSymbols = useMemo(() => {
    if (!symbolFilter) return symbols
    return symbols.filter((s) => s.name.toLowerCase().includes(symbolFilter))
  }, [symbols, symbolFilter])

  useEffect(() => {
    setSymbolIdx(0)
  }, [symbolFilter, showSymbols])

  const matchedLineList = useMemo(() => {
    if (isAtSymbolMode) return []
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(q)) {
        out.push(i + 1)
      }
    }
    return out
  }, [lines, query, isAtSymbolMode])

  useEffect(() => {
    if (!open) return
    if (matchedLineList.length === 0) {
      setMatchIdx(0)
      onActiveMatchChange({ activeLine: null, matchedLines: new Set() })
      return
    }
    setMatchIdx(0)
    const first = matchedLineList[0]
    onActiveMatchChange({ activeLine: first, matchedLines: new Set(matchedLineList) })
    onJumpToLine(first, false)
  }, [matchedLineList, open])

  if (!open) return null

  const stepMatch = (delta: number) => {
    if (matchedLineList.length === 0) return
    const nextIdx = (matchIdx + delta + matchedLineList.length) % matchedLineList.length
    setMatchIdx(nextIdx)
    const targetLine = matchedLineList[nextIdx]
    onActiveMatchChange({ activeLine: targetLine, matchedLines: new Set(matchedLineList) })
    onJumpToLine(targetLine, false)
  }

  const pickSymbol = (sym: OutlineSymbol) => {
    onJumpToLine(sym.line, true)
    setSymbolMenuOpen(false)
    if (isAtSymbolMode) {
      onClose()
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (symbolMenuOpen && !isAtSymbolMode) {
        setSymbolMenuOpen(false)
      } else {
        onClose()
      }
      return
    }

    if (showSymbols && filteredSymbols.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSymbolIdx((i) => (i + 1) % filteredSymbols.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSymbolIdx((i) => (i - 1 + filteredSymbols.length) % filteredSymbols.length)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const target = filteredSymbols[symbolIdx] ?? filteredSymbols[0]
        if (target) pickSymbol(target)
        return
      }
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      stepMatch(e.shiftKey ? -1 : 1)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      stepMatch(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      stepMatch(-1)
    }
  }

  const hasTextQuery = !isAtSymbolMode && query.trim().length > 0

  return (
    <div className={`vscode-find-widget ${offsetForNotes ? 'with-notes' : ''}`}>
      <div className="vscode-find-bar">
        <input
          ref={inputRef}
          type="text"
          className="vscode-find-input"
          placeholder={symbols.length > 0 ? '查找（@ 跳方法）' : '查找'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <span className={`vscode-find-count ${hasTextQuery && matchedLineList.length === 0 ? 'is-empty' : ''}`}>
          {hasTextQuery
            ? matchedLineList.length > 0
              ? `${matchIdx + 1}/${matchedLineList.length}`
              : '无结果'
            : ''}
        </span>
        {symbols.length > 0 && (
          <button
            type="button"
            className={`find-icon-btn fn-btn ${showSymbols ? 'is-active' : ''}`}
            title="函数 / 方法列表 (也可输入 @)"
            aria-label="函数与方法列表"
            onClick={() => {
              setSymbolMenuOpen((v) => !v)
              inputRef.current?.focus()
            }}
          >
            ƒ
          </button>
        )}
        <button
          type="button"
          className="find-icon-btn"
          disabled={matchedLineList.length === 0}
          title="上一个 (Shift+Enter)"
          aria-label="上一个匹配"
          onClick={() => stepMatch(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="find-icon-btn"
          disabled={matchedLineList.length === 0}
          title="下一个 (Enter)"
          aria-label="下一个匹配"
          onClick={() => stepMatch(1)}
        >
          ↓
        </button>
        <button
          type="button"
          className="find-icon-btn"
          title="关闭 (Esc)"
          aria-label="关闭搜索"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {showSymbols && (
        <div className="vscode-symbol-menu">
          {filteredSymbols.length === 0 ? (
            <div className="vscode-symbol-empty">未找到匹配的方法</div>
          ) : (
            filteredSymbols.map((sym, idx) => (
              <button
                key={`${sym.name}-${sym.line}`}
                type="button"
                className={`vscode-symbol-item is-${sym.kind} ${idx === symbolIdx ? 'is-selected' : ''}`}
                onMouseEnter={() => setSymbolIdx(idx)}
                onClick={() => pickSymbol(sym)}
              >
                <span className="symbol-fn-mark">
                  {sym.kind === 'fn' ? 'ƒ' : sym.kind === 'class' ? 'C' : 'T'}
                </span>
                <span className="vscode-symbol-name">{sym.name}</span>
                <span className="vscode-symbol-ln">L{sym.line}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}
