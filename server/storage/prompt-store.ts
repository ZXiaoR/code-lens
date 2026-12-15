import fs from 'node:fs'
import path from 'node:path'
import type { PromptConfig } from '../../shared/api.js'
import { CACHE_DIR } from './cache.js'

const PROMPTS_PATH = path.join(CACHE_DIR, '_prompts.json')
export function readPromptOverrides(): Partial<PromptConfig> | null {
  return fs.existsSync(PROMPTS_PATH) ? JSON.parse(fs.readFileSync(PROMPTS_PATH, 'utf-8')) : null
}
export function writePromptOverrides(value: PromptConfig | null) {
  if (value === null) {
    if (fs.existsSync(PROMPTS_PATH)) fs.unlinkSync(PROMPTS_PATH)
    return
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.writeFileSync(PROMPTS_PATH, JSON.stringify(value, null, 2), 'utf-8')
}
