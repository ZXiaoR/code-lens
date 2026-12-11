export interface QueueOptions {
  signal?: AbortSignal
  onQueued?: (position: number) => void
}

export function createAsyncQueue() {
  let active = false
  const waiters: { run: () => Promise<void> }[] = []

  const pump = () => {
    if (active || waiters.length === 0) return
    const next = waiters.shift()
    if (!next) return
    active = true
    void next.run()
  }

  return function enqueue<T>(taskFn: () => Promise<T> | T, { signal, onQueued }: QueueOptions = {}): Promise<T> {
    if (signal?.aborted) {
      const err = new Error('Aborted')
      err.name = 'AbortError'
      return Promise.reject(err)
    }

    return new Promise<T>((resolve, reject) => {
      const entry = {
        run: async () => {
          signal?.removeEventListener('abort', onAbort)
          try {
            signal?.throwIfAborted()
            resolve(await taskFn())
          } catch (err) {
            reject(err)
          } finally {
            active = false
            pump()
          }
        },
      }

      const onAbort = () => {
        const idx = waiters.indexOf(entry)
        if (idx >= 0) {
          waiters.splice(idx, 1)
          signal?.removeEventListener('abort', onAbort)
          const err = new Error('Aborted')
          err.name = 'AbortError'
          reject(err)
        }
      }

      if (active) {
        waiters.push(entry)
        signal?.addEventListener('abort', onAbort, { once: true })
        try { onQueued?.(waiters.length) }
        catch (error) {
          const index = waiters.indexOf(entry)
          if (index >= 0) waiters.splice(index, 1)
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        }
      } else {
        active = true
        void entry.run()
      }
    })
  }
}
