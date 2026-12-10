#!/usr/bin/env node
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureOllamaRunning, stopManagedOllama } from '../server/ollama-manager.mjs'
import { createRequestHandler } from '../server/router.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_DIST_DIR = path.resolve(__dirname, '../web/dist')

const args = process.argv.slice(2)
let targetArg = '.'
let defaultModel = process.env.OLLAMA_MODEL || 'qwen3:14b'
let port = 4173

for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if ((a === '--model' || a === '--ollama-model') && args[i + 1]) {
    defaultModel = args[++i]
  } else if (a === '--port' && args[i + 1]) {
    port = Number(args[++i]) || 4173
  } else if (!a.startsWith('-')) {
    targetArg = a
  }
}

const initialRootDir = path.resolve(process.cwd(), targetArg)
if (!fs.existsSync(initialRootDir) || !fs.statSync(initialRootDir).isDirectory()) {
  console.error(`[code-lens] Directory not found: ${initialRootDir}`)
  process.exit(1)
}

const server = http.createServer(
  createRequestHandler({
    initialRootDir,
    defaultModel,
    webDistDir: WEB_DIST_DIR,
  }),
)

function shutdown() {
  stopManagedOllama()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 500).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

function listenWithFallback(startPort, maxAttempts = 20) {
  return new Promise((resolve, reject) => {
    let attempt = 0
    const tryListen = (p) => {
      const onError = (err) => {
        server.off('listening', onListening)
        if (err.code === 'EADDRINUSE' && attempt < maxAttempts) {
          attempt++
          tryListen(p + 1)
        } else {
          reject(err)
        }
      }
      const onListening = () => {
        server.off('error', onError)
        const addr = server.address()
        resolve(typeof addr === 'object' && addr ? addr.port : p)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen({ port: p, host: '127.0.0.1', exclusive: true })
    }
    tryListen(startPort)
  })
}

ensureOllamaRunning().then(async (ollamaState) => {
  const actualPort = await listenWithFallback(port)
  const stateLabel =
    ollamaState === 'started'
      ? 'auto-started (will stop on Ctrl+C)'
      : ollamaState === 'existing'
        ? 'connected to existing server'
        : 'not detected'
  if (actualPort !== port) {
    console.log(`  Port ${port} is in use — switched to ${actualPort}`)
  }
  console.log(`\n  Code Lens running at http://127.0.0.1:${actualPort}`)
  console.log(`  Target repo:  ${initialRootDir}`)
  console.log(`  Ollama model: ${defaultModel} (${stateLabel})\n`)
})
