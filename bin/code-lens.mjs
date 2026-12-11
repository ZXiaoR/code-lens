#!/usr/bin/env node
import fs from 'node:fs'

// Keep the npm-linked executable as a tiny JS entry point. Production needs
// only compiled JS; development loads TypeScript directly without a build.
const args = process.argv.slice(2)
const development = args[0] === 'dev' || args.includes('--dev-server')
const compiled = new URL('../dist/cli/main.js', import.meta.url)
try {
  if (development) {
    const { tsImport } = await import('tsx/esm/api')
    await tsImport('../cli/main.ts', import.meta.url)
  } else {
    if (!fs.existsSync(compiled)) throw new Error('后端尚未构建，请在 Code Lens 项目目录运行 npm run build')
    await import(compiled.href)
  }
} catch (error) {
  console.error(`[code-lens] ${error.code === 'ERR_MODULE_NOT_FOUND' && development ? '开发依赖未安装，请在 Code Lens 项目目录运行 npm ci' : error.message}`)
  process.exitCode = 1
}
