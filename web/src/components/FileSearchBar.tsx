import type { KeyboardEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LineMatchRange } from '../lib/highlight'
import type { FileOutlineSymbol } from '../types'

export interface SearchMatchState {
  activeLine: number | null
  matchedLines: Set<number>
  rangesByLine: Map<number, LineMatchRange[]>
}

export const EMPTY_SEARCH_MATCHES: SearchMatchState = {
  activeLine: null,
  matchedLines: new Set(),
  rangesByLine: new Map(),
}

interface Occurrence {
  line: number
  startCol: number
  endCol: number
}

const WORD_CHAR_RE = /[\p{L}\p{N}_$]/u

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && WORD_CHAR_RE.test(ch))
}

interface FileSearchBarProps {
  open: boolean
  focusSeq: number
  filePath: string
  offsetForNotes: boolean
  lines: string[]
  symbols: FileOutlineSymbol[]
  onActiveMatchChange: (info: SearchMatchState) => void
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
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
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
      onActiveMatchChange(EMPTY_SEARCH_MATCHES)
    }
  }, [open, focusSeq, onActiveMatchChange])

  const isAtSymbolMode = query.trimStart().startsWith('@')
  const showSymbols = symbolMenuOpen || isAtSymbolMode

  const symbolFilter = useMemo(() => {
    const trimmed = query.trim()
    const raw = trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed
    return matchCase ? raw : raw.toLowerCase()
  }, [query, matchCase])

  const filteredSymbols = useMemo(() => {
    if (!open || !showSymbols) return []
    if (!symbolFilter) return symbols
    return symbols.filter((s) =>
      (matchCase ? s.name : s.name.toLowerCase()).includes(symbolFilter),
    )
  }, [open, showSymbols, symbols, symbolFilter, matchCase])

  useEffect(() => {
    setSymbolIdx(0)
  }, [symbolFilter, showSymbols])

  const occurrences = useMemo<Occurrence[]>(() => {
    if (!open || isAtSymbolMode || query.length === 0) return []
    const needle = matchCase ? query : query.toLowerCase()
    const needleLen = needle.length
    if (needleLen === 0) return []

    const out: Occurrence[] = []
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i]
      const hay = matchCase ? rawLine : rawLine.toLowerCase()
      let from = 0
      while (from <= hay.length - needleLen) {
        const idx = hay.indexOf(needle, from)
        if (idx === -1) break
        const end = idx + needleLen
        const boundaryOk =
          !wholeWord || (!isWordChar(rawLine[idx - 1]) && !isWordChar(rawLine[end]))
        if (boundaryOk) {
          out.push({ line: i + 1, startCol: idx, endCol: end })
        }
        from = idx + Math.max(1, needleLen)
      }
    }
    return out
  }, [open, lines, query, matchCase, wholeWord, isAtSymbolMode])

  const emitMatchState = (activeIndex: number, list: Occurrence[]) => {
    if (list.length === 0) {
      onActiveMatchChange(EMPTY_SEARCH_MATCHES)
      return
    }
    const matchedLines = new Set<number>()
    const rangesByLine = new Map<number, LineMatchRange[]>()
    for (let i = 0; i < list.length; i++) {
      const occ = list[i]
      matchedLines.add(occ.line)
      const arr = rangesByLine.get(occ.line)
      const item: LineMatchRange = {
        startCol: occ.startCol,
        endCol: occ.endCol,
        active: i === activeIndex,
      }
      if (arr) arr.push(item)
      else rangesByLine.set(occ.line, [item])
    }
    onActiveMatchChange({
      activeLine: list[activeIndex].line,
      matchedLines,
      rangesByLine,
    })
  }

  useEffect(() => {
    if (!open) return
    if (occurrences.length === 0) {
      setMatchIdx(0)
      onActiveMatchChange(EMPTY_SEARCH_MATCHES)
      return
    }
    setMatchIdx(0)
    emitMatchState(0, occurrences)
    onJumpToLine(occurrences[0].line, false)
  }, [occurrences, open])

  if (!open) return null

  const stepMatch = (delta: number) => {
    if (occurrences.length === 0) return
    const nextIdx = (matchIdx + delta + occurrences.length) % occurrences.length
    setMatchIdx(nextIdx)
    emitMatchState(nextIdx, occurrences)
    onJumpToLine(occurrences[nextIdx].line, false)
  }

  const pickSymbol = (sym: FileOutlineSymbol) => {
    onJumpToLine(sym.line, true)
    setSymbolMenuOpen(false)
    if (isAtSymbolMode) {
      onClose()
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey && e.code === 'KeyC') {
      e.preventDefault()
      setMatchCase((v) => !v)
      return
    }
    if (e.altKey && e.code === 'KeyW') {
      e.preventDefault()
      setWholeWord((v) => !v)
      return
    }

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

  const hasTextQuery = !isAtSymbolMode && query.length > 0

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
        <button
          type="button"
          aria-pressed={matchCase}
          className={`find-opt-btn ${matchCase ? 'is-active' : ''}`}
          title="区分大小写 (⌥C / Alt+C)"
          aria-label="区分大小写"
          onClick={() => {
            setMatchCase((v) => !v)
            inputRef.current?.focus()
          }}
        >
          Aa
        </button>
        <button
          type="button"
          aria-pressed={wholeWord}
          className={`find-opt-btn ${wholeWord ? 'is-active' : ''}`}
          title="全词匹配 (⌥W / Alt+W)"
          aria-label="全词匹配"
          onClick={() => {
            setWholeWord((v) => !v)
            inputRef.current?.focus()
          }}
        >
          <span className="ww-glyph">ab</span>
        </button>
        <span className="find-bar-sep" aria-hidden="true" />
        <span className={`vscode-find-count ${hasTextQuery && occurrences.length === 0 ? 'is-empty' : ''}`}>
          {hasTextQuery
            ? occurrences.length > 0
              ? `${matchIdx + 1}/${occurrences.length}`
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
          disabled={occurrences.length === 0}
          title="上一个 (Shift+Enter)"
          aria-label="上一个匹配"
          onClick={() => stepMatch(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="find-icon-btn"
          disabled={occurrences.length === 0}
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
