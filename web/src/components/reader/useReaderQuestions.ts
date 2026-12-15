import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { askAboutBlock } from '../../api/client'
import type { CodeSegment, FileResponse } from '../../types'
import type { QaItem } from '../MarginaliaCard'

export function useReaderQuestions(file: FileResponse | null, provider: string, onAddTokens: (tokens: number) => void, reset = 0) {
  const [openAskKey, setOpenAskKey] = useState<string | null>(null)
  const [askInput, setAskInput] = useState('')
  const [askingKey, setAskingKey] = useState<string | null>(null)
  const askControllerRef = useRef<AbortController | null>(null)
  const cancelAsk = useCallback(() => {
    askControllerRef.current?.abort()
    askControllerRef.current = null
    setAskingKey(null)
  }, [])
  useEffect(() => {
    cancelAsk()
    return () => { askControllerRef.current?.abort() }
  }, [file?.repoKey, file?.path, file?.fileHash, reset, provider, cancelAsk])
  const [qaBySeg, setQaBySeg] = useState<Record<string, QaItem[]>>({})
  const handleSubmitAsk = async (e: FormEvent, seg: CodeSegment, segKey: string) => {
    e.preventDefault()
    const q = askInput.trim()
    if (!q || !file || askingKey) return
    if (askControllerRef.current) return
    const controller = new AbortController()
    askControllerRef.current = controller
    setAskingKey(segKey)
    setAskInput('')
    try {
      const res = await askAboutBlock({
        path: file.path,
        repoKey: file.repoKey,
        fileHash: file.fileHash,
        startLine: seg.startLine,
        endLine: seg.endLine,
        blockTitle: seg.title,
        fileSummary: file.annotation?.summary || '',
        fileFlow: file.annotation?.flow || '',
        question: q,
        provider,
      }, controller.signal)
      if (controller.signal.aborted) return
      if (res.usage?.total) onAddTokens(res.usage.total)
      setQaBySeg((prev) => ({
        ...prev,
        [segKey]: [...(prev[segKey] || []), { question: q, answer: res.answer }],
      }))
    } catch (err) {
      if (controller.signal.aborted) return
      setQaBySeg((prev) => ({
        ...prev,
        [segKey]: [
          ...(prev[segKey] || []),
          { question: q, answer: err instanceof Error ? err.message : String(err), error: true },
        ],
      }))
    } finally {
      if (askControllerRef.current === controller) {
        askControllerRef.current = null
        setAskingKey(null)
      }
    }
  }

  useEffect(() => {
    setOpenAskKey(null)
    setAskInput('')
    setQaBySeg({})
  }, [file?.repoKey, file?.path, file?.fileHash, reset])
  return { openAskKey, setOpenAskKey, askInput, setAskInput, askingKey, qaBySeg, cancelAsk, handleSubmitAsk }
}
