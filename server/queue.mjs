export function createAsyncQueue() {
  let active = false
  const waiters = []

  const pump = () => {
    if (active || waiters.length === 0) return
    const next = waiters.shift()
    active = true
    next.run()
  }

  return function enqueue(taskFn, { signal, onQueued } = {}) {
    if (signal?.aborted) {
      const err = new Error('Aborted')
      err.name = 'AbortError'
      return Promise.reject(err)
    }

    return new Promise((resolve, reject) => {
      const entry = {
        run: async () => {
          signal?.removeEventListener('abort', onAbort)
          try {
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
          const err = new Error('Aborted')
          err.name = 'AbortError'
          reject(err)
        }
      }

      if (active) {
        waiters.push(entry)
        signal?.addEventListener('abort', onAbort, { once: true })
        onQueued?.(waiters.length)
      } else {
        active = true
        void entry.run()
      }
    })
  }
}
