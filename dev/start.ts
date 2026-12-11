import type { CliOptions } from '../cli/options.js'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { PROJECT_ROOT } from '../server/http/project-paths.js'

async function assertAvailable(port: number, label: string, flag: string) {
  const server = net.createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ port, host: '127.0.0.1', exclusive: true }, resolve)
    })
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error(`${label}端口 ${port} 已被占用，请关闭已有服务或使用 ${flag} 指定其他端口`)
    throw error
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve))
  }
}

export async function startDevelopment({ rootDir, model, port, webPort }: Pick<CliOptions, 'rootDir' | 'model' | 'port' | 'webPort'>) {
  let concurrently
  try { ({ concurrently } = await import('concurrently')) }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
    throw new Error('开发依赖未安装，请在 Code Lens 项目目录运行 npm ci')
  }
  if (!fs.existsSync(path.join(PROJECT_ROOT, 'web/node_modules/vite/bin/vite.js'))) {
    throw new Error('前端开发依赖未安装，请在 Code Lens 项目目录运行 npm --prefix web ci')
  }
  await assertAvailable(port, '后端开发', '--port')
  await assertAvailable(webPort, '前端开发', '--web-port')
  console.log(`\n  Code Lens development: http://127.0.0.1:${webPort}`)
  console.log(`  API: http://127.0.0.1:${port} · Repo: ${rootDir}`)
  console.log('  前端热更新，后端自动重启。请单独运行 ollama serve；Ctrl+C 一起关闭开发进程。\n')

  // Paths and model names are environment values, never shell interpolation.
  // Children run from the tool checkout even when invoked in another repo.
  const env = { CODE_LENS_DEV_ROOT: rootDir, CODE_LENS_DEV_PORT: String(port),
    CODE_LENS_WEB_PORT: String(webPort), OLLAMA_MODEL: model }
  let stopping = false
  const onStop = () => { stopping = true }
  process.on('SIGINT', onStop)
  process.on('SIGTERM', onStop)
  const run = concurrently([
    { name: 'api', command: 'npm run dev:server', env },
    { name: 'web', command: 'npm run dev:web', env },
  ], { cwd: PROJECT_ROOT, prefix: 'name', prefixColors: ['cyan', 'magenta'],
    killOthersOn: ['failure', 'success'], killSignal: 'SIGTERM', killTimeout: 2000 })
  try { await run.result }
  catch (events) {
    if (!stopping) {
      const failed = Array.isArray(events) ? events.find((event) => event.exitCode !== 0) : null
      throw new Error(`开发进程 ${failed?.command?.name || ''} 已退出，前后端已关闭`)
    }
  } finally {
    process.off('SIGINT', onStop)
    process.off('SIGTERM', onStop)
  }
}
