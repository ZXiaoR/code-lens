import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ModuleGuide } from '../../shared/api.js'

const dir = path.join(os.homedir(), '.code-lens-cache')

// One replaceable slot per project, module and exact provider name.
function location(root: string, provider: string, modulePath: string) {
  const id = crypto.createHash('sha256').update(JSON.stringify([root, provider, modulePath])).digest('hex')
  return path.join(dir, '_module-' + id + '.json')
}

export function readModuleCache(root: string, provider: string, modulePath: string) {
  const file = location(root, provider, modulePath)
  try {
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) return null
    const { sourceRoot, fingerprint, guide } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (sourceRoot !== root || guide?.provider !== provider || guide?.path !== modulePath || typeof fingerprint !== 'string') return null
    return { fingerprint: fingerprint as string, guide: guide as ModuleGuide }
  } catch { return null }
}

export function writeModuleCache(sourceRoot: string, fingerprint: string, guide: ModuleGuide) {
  fs.mkdirSync(dir, { recursive: true })
  const target = location(sourceRoot, guide.provider, guide.path)
  const temp = target + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify({ sourceRoot, fingerprint, guide }), 'utf8')
    fs.renameSync(temp, target)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}
