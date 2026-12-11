import http from 'node:http'
import { WEB_DIST_DIR } from './project-paths.js'
import { ensureOllamaRunning, stopManagedOllama } from '../llm/ollama-manager.js'
import { createRequestHandler } from './router.js'

async function listen(server: http.Server, port: number, development: boolean) {
  for (let attempt = 0; attempt <= (development ? 0 : 20); attempt++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error) => { server.off('listening', onListening); reject(error) }
        const onListening = () => { server.off('error', onError); resolve() }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen({ port: port + attempt, host: '127.0.0.1', exclusive: true })
      })
      return port + attempt
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
      if (development) throw new Error(`开发后端端口 ${port} 已被占用，请关闭已有服务或使用 --port 指定其他端口`)
      if (attempt === 20 || port + attempt >= 65535) throw error
    }
  }
}

export async function startHttpServer({ rootDir, model, port, development = false }: { rootDir: string; model: string; port: number; development?: boolean }) {
  const handler = createRequestHandler({ initialRootDir: rootDir, defaultModel: model, webDistDir: WEB_DIST_DIR })
  const responses = new Set<http.ServerResponse>()
  const server = http.createServer((req, res) => {
    responses.add(res)
    const remove = () => responses.delete(res)
    res.once('close', remove)
    res.once('finish', remove)
    void handler(req, res)
  })
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    // Closing SSE propagates cancellation to the current Ollama request.
    // Completed batches have already been persisted by checkpointWriter.
    for (const response of responses) response.destroy()
    if (!development) stopManagedOllama()
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 500).unref()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  try {
    const state = development ? 'independent' : await ensureOllamaRunning()
    const actualPort = await listen(server, port, development)
    if (actualPort !== port) console.log(`  Port ${port} is in use — switched to ${actualPort}`)
    console.log(`\n  Code Lens ${development ? 'API (development)' : 'running'} at http://127.0.0.1:${actualPort}`)
    console.log(`  Target repo:  ${rootDir}`)
    console.log(`  Ollama model: ${model} (${state === 'independent' ? '独立运行，不随后端重启' : state})\n`)
  } catch (error) {
    process.off('SIGINT', shutdown)
    process.off('SIGTERM', shutdown)
    if (!development) stopManagedOllama()
    throw error
  }
  return server
}
