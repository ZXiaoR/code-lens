import { spawn, type ChildProcess } from 'node:child_process'
import { getOllamaBaseUrl } from './ollama-client.js'

let managedOllama: ChildProcess | null = null

export async function isOllamaUp() {
  try {
    const res = await fetch(`${getOllamaBaseUrl()}/api/tags`, {
      signal: AbortSignal.timeout(1200),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function ensureOllamaRunning() {
  if (await isOllamaUp()) return 'existing'
  console.log('  Ollama not running — starting local ollama serve...')
  managedOllama = spawn('ollama', ['serve'], {
    stdio: 'ignore',
    env: {
      ...process.env,
      OLLAMA_FLASH_ATTENTION: process.env.OLLAMA_FLASH_ATTENTION || '1',
      OLLAMA_KV_CACHE_TYPE: process.env.OLLAMA_KV_CACHE_TYPE || 'q8_0',
    },
  })
  managedOllama.on('error', (err) => {
    console.warn(`  [code-lens] Failed to auto-start ollama: ${err.message}`)
    managedOllama = null
  })
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 400))
    if (await isOllamaUp()) return 'started'
  }
  console.warn('  [code-lens] Ollama did not respond in time; you can start it manually with `ollama serve`.')
  return 'failed'
}

export function stopManagedOllama() {
  if (!managedOllama) return
  console.log('\n  Stopping managed ollama serve...')
  try { managedOllama.kill('SIGTERM') } catch {}
  managedOllama = null
}
