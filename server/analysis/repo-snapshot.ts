import fs from 'node:fs'
import path from 'node:path'
import { buildRepoIndex, type RepoIndex } from '../code/repo-index.js'
import { scanRepoStatic } from '../code/repo-scan.js'

function analyze(index: RepoIndex) {
  const info = scanRepoStatic(index)
  return {
    rootDir: index.rootDir,
    fingerprint: index.fingerprint,
    info,
  }
}

type Snapshot = ReturnType<typeof analyze>

/** One active repository per server. Never retain model responses or HTTP data here. */
export function createRepoSnapshots() {
  let current: Snapshot | undefined
  let stopWatching: (() => void) | undefined

  // Share one validated index across a short burst of keystrokes. Expire even
  // without events: network filesystems and editors can miss notifications.
  function watchSearch(index: RepoIndex) {
    const watchers: fs.FSWatcher[] = []
    const timer = setTimeout(stop, 1000).unref()
    function stop() {
      if (stopWatching !== stop) return
      stopWatching = undefined
      clearTimeout(timer)
      for (const watcher of watchers) watcher.close()
    }
    stopWatching = stop
    try {
      // On Linux a recursive watch would also walk ignored dependency trees.
      const recursive = process.platform === 'darwin' || process.platform === 'win32'
      for (const dir of recursive ? ['.'] : index.directories.keys()) {
        const watcher = fs.watch(path.join(index.rootDir, dir), { persistent: false, recursive }, stop)
        watchers.push(watcher)
        watcher.on('error', stop)
      }
    } catch {
      // Unsupported filesystem or watcher limit. Fall back to checking each request.
      stop()
    }
  }

  function load(rootDir: string, searching = false) {
    stopWatching?.()
    const index = buildRepoIndex(rootDir)
    if (!current || current.rootDir !== rootDir || current.fingerprint !== index.fingerprint
      || current.info.importScan.unreadable) {
      // Release the previous snapshot before building a new one. A failed scan
      // must not leave an obsolete fallback for the next request.
      current = undefined
      current = analyze(index)
    }
    if (searching && !current.info.importScan.unreadable) watchSearch(index)
    return { snapshot: current, tree: index.tree }
  }

  function search(rootDir: string) {
    if (stopWatching && current?.rootDir === rootDir) return current
    return load(rootDir, true).snapshot
  }

  function clear() {
    stopWatching?.()
    current = undefined
  }

  return { load, search, clear }
}
