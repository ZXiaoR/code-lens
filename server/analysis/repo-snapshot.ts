import type { RepoStaticModule } from '../../shared/api.js'
import { buildRepoIndex, type RepoIndex } from '../code/repo-index.js'
import { scanRepoStatic } from '../code/repo-scan.js'
import { planModuleGuide } from './module-guide.js'

function analyze(index: RepoIndex) {
  const info = scanRepoStatic(index)
  const plans = new WeakMap<RepoStaticModule, ReturnType<typeof planModuleGuide>>()
  return {
    rootDir: index.rootDir,
    fingerprint: index.fingerprint,
    info,
    modulePlan(mod: RepoStaticModule) {
      let plan = plans.get(mod)
      if (!plan) {
        plan = planModuleGuide(info, mod)
        plans.set(mod, plan)
      }
      return plan
    },
  }
}

type Snapshot = ReturnType<typeof analyze>

/** One active repository per server. Never retain model responses or HTTP data here. */
export function createRepoSnapshots() {
  let current: Snapshot | undefined

  function load(rootDir: string) {
    const index = buildRepoIndex(rootDir)
    if (!current || current.rootDir !== rootDir || current.fingerprint !== index.fingerprint
      || current.info.importScan?.unreadable) {
      // Release the previous graph before building a new one. A failed scan
      // must not leave an obsolete fallback for the next request.
      current = undefined
      current = analyze(index)
    }
    return { snapshot: current, tree: index.tree }
  }

  function isCurrent(snapshot: Snapshot) {
    // A switch away and back can leave the same path and timestamps.
    if (snapshot !== current) return false
    if (buildRepoIndex(snapshot.rootDir).fingerprint === snapshot.fingerprint) return true
    current = undefined
    return false
  }

  return { load, isCurrent, clear() { current = undefined } }
}
