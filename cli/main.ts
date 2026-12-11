#!/usr/bin/env node
import fs from 'node:fs'
import { parseCliOptions, USAGE } from './options.js'

try {
  const options = parseCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
  } else {
    if (!fs.existsSync(options.rootDir) || !fs.statSync(options.rootDir).isDirectory()) {
      throw new Error(`目录不存在：${options.rootDir}`)
    }
    if (options.mode === 'dev') {
      const { startDevelopment } = await import('../dev/start.js')
      await startDevelopment(options)
    } else {
      const { startHttpServer } = await import('../server/http/start.js')
      await startHttpServer({ ...options, development: options.mode === 'dev-server' })
    }
  }
} catch (error) {
  console.error(`[code-lens] ${error.message}`)
  process.exitCode = 1
}
