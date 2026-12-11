import { createAsyncQueue, type QueueOptions } from './queue.js'

// One generation at a time across files, repository guides and questions.
// Hold the slot through response consumption, validation and bounded retries.
const enqueue = createAsyncQueue()
export function runModelTask<T>(task: () => Promise<T>, options: QueueOptions = {}): Promise<T> {
  return enqueue(async () => {
    options.signal?.throwIfAborted()
    const result = await task()
    options.signal?.throwIfAborted()
    return result
  }, options)
}
