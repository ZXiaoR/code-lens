import { useEffect, useState, useRef, type MouseEvent } from 'react'

export function useReaderResize() {
  const cleanupRef = useRef<(() => void) | null>(null)
  const [noteWidth, setNoteWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('code-lens:noteWidth'))
    return Number.isFinite(saved) && saved >= 240 && saved <= 680 ? saved : 370
  })
  const [isDragging, setIsDragging] = useState(false)
  const startResize = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    cleanupRef.current?.()
    const startX = e.clientX
    const startW = noteWidth
    setIsDragging(true)

    const onMove = (ev: globalThis.MouseEvent) => {
      const delta = startX - ev.clientX
      const next = Math.max(240, Math.min(680, startW + delta))
      setNoteWidth(next)
    }

    const onUp = () => {
      setIsDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      cleanupRef.current = null
    }

    cleanupRef.current = onUp
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    localStorage.setItem('code-lens:noteWidth', String(noteWidth))
  }, [noteWidth])

  useEffect(() => () => cleanupRef.current?.(), [])
  return { noteWidth, isDragging, startResize }
}
