import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Source lives in server/http/, emitted JS in dist/server/http/. Resolve assets against
// the package root in both cases (the package can itself be named "dist").
const parent = fileURLToPath(new URL('../../', import.meta.url))
export const PROJECT_ROOT = fs.existsSync(path.join(parent, 'package.json'))
  ? parent : path.dirname(parent)
export const WEB_DIST_DIR = path.join(PROJECT_ROOT, 'web', 'dist')
