import path from 'node:path'

export interface CliOptions {
  mode: 'production' | 'dev' | 'dev-server'
  help: boolean
  model: string
  port: number
  webPort: number
  rootDir: string
}

export const USAGE = `Code Lens

用法：
  code-lens [仓库路径] [--model 模型] [--port 4173]
  code-lens dev [仓库路径] [--model 模型] [--port 4173] [--web-port 5173]

  code-lens      前端读取 web/dist，后端运行 dist 中的编译产物
  code-lens dev  Vite 前端热更新 + TypeScript 后端自动重启

仓库路径默认为当前目录。开发模式需要安装根目录和 web 的开发依赖。
开发端口被占用时会报错；普通模式的端口被占用时自动顺延。
开发模式请单独运行 ollama serve。Ctrl+C 关闭前后端开发进程。

其他：--help / -h 显示帮助；--ollama-model 是 --model 的别名。`

function parsePort(raw: string | number, flag: string) {
  if (!/^\d+$/.test(String(raw)) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new Error(`${flag} 必须是 1–65535 的整数`)
  }
  return Number(raw)
}

export function parseCliOptions(args: string[], { cwd = process.cwd(), env = process.env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): CliOptions {
  const values = [...args]
  let mode: CliOptions['mode'] = 'production'
  if (values[0] === 'dev') { values.shift(); mode = 'dev' }
  if (values.includes('--dev-server')) mode = 'dev-server'
  let model = env.OLLAMA_MODEL || 'qwen3:14b'
  let port = mode === 'dev-server' ? parsePort(env.CODE_LENS_DEV_PORT || 4173, 'CODE_LENS_DEV_PORT') : 4173
  let webPort = 5173
  let target
  let help = false
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value === '--help' || value === '-h') { help = true; continue }
    if (value === '--dev-server') continue
    if (['--model', '--ollama-model', '--port', '--web-port'].includes(value)) {
      const next = values[++i]
      if (!next || next.startsWith('--')) throw new Error(`${value} 缺少参数`)
      if (value === '--port') port = parsePort(next, value)
      else if (value === '--web-port') webPort = parsePort(next, value)
      else model = next
      continue
    }
    if (value.startsWith('-')) throw new Error(`未知参数：${value}，请运行 code-lens --help`)
    if (target) throw new Error('只能指定一个仓库目录')
    target = value
  }
  if (mode === 'dev' && port === webPort) throw new Error('后端和前端开发端口必须不同')
  return { mode, help, model, port, webPort,
    rootDir: path.resolve(cwd, target || (mode === 'dev-server' && env.CODE_LENS_DEV_ROOT) || '.') }
}
