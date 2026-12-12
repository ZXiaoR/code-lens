import path from 'node:path'
import type { FileReference } from './references/graph.js'
import { projectReferences } from './references/graph.js'
import { ancestors } from './references/paths.js'

export interface ModuleBoundary {
  path: string
  paths: string[]
}

interface Directory {
  dir: string
  count: number
  files: string[]
  children: Map<string, Directory>
  hasPackage: boolean
  executable: boolean
}

function directory(dir: string): Directory {
  return { dir, count: 0, files: [], children: new Map(), hasPackage: false, executable: false }
}

function sourceTree(files: string[], packages: Set<string>, executables: Set<string>) {
  const root = directory('.')
  for (const file of files) {
    const dirs = [...ancestors(file)].reverse()
    const packageDepth = dirs.findIndex(dir => packages.has(dir))
    let node = root
    for (const [depth, dir] of dirs.entries()) {
      if (dir !== '.') {
        if (!node.children.has(dir)) node.children.set(dir, directory(dir))
        node = node.children.get(dir)!
      }
      node.count++
      node.hasPackage ||= depth <= packageDepth
      node.executable ||= executables.has(file)
    }
    node.files.push(file)
  }
  return root
}

/** A root can be a directory or an individual file left when its siblings were expanded. */
export function moduleOwner(modules: ModuleBoundary[]) {
  const roots = new Map<string, string>()
  const directPackages = new Map<string, string>()
  for (const mod of modules) {
    for (const root of mod.paths) {
      roots.set(root, mod.path)
      // Go imports address the directory containing the direct .go files.
      if (root.endsWith('.go')) directPackages.set(path.posix.dirname(root), mod.path)
    }
  }
  return (file: string, directory = false): string => {
    if (directory && directPackages.has(file)) return directPackages.get(file)!
    const exact = roots.get(file)
    if (exact) return exact
    for (const dir of ancestors(file)) {
      const owner = roots.get(dir)
      if (owner) return owner
    }
    return '(root)'
  }
}

export function projectModuleReferences(modules: ModuleBoundary[], edges: FileReference[]) {
  return projectReferences(edges, moduleOwner(modules))
}

/** Preserve declared packages in workspaces. Expand disconnected apps independently. */
export function identifyModules(
  files: string[], packages: Set<string>, executables: Set<string>, edges: FileReference[],
): ModuleBoundary[] {
  const root = sourceTree(files, packages, executables)
  const leaves: Directory[] = []
  const direct: ModuleBoundary[] = []
  function expand(node: Directory) {
    if (node.files.length) {
      direct.push({ path: node.dir, paths: node.children.size ? node.files : [node.dir] })
    }
    for (const child of node.children.values()) {
      if (child.hasPackage && !packages.has(child.dir)) expand(child)
      else leaves.push(child)
    }
  }
  expand(root)

  const single = (node: Directory) => ({ path: node.dir, paths: [node.dir] })
  // In a small multi-app repository, front and back ends often share no imports.
  // Retain the package as a unit if another module imports it (even package-only).
  if (!direct.length && leaves.length >= 2 && leaves.length <= 3 && leaves.every(n => packages.has(n.dir))
    && !projectModuleReferences(leaves.map(single), edges).moduleEdges.length) {
    for (const app of [...leaves]) {
      if (app.count < 12 || !app.executable) continue
      let fork = app
      while (!fork.files.length && fork.children.size === 1) fork = [...fork.children.values()][0]
      if (fork.children.size < 2) continue
      leaves.splice(leaves.indexOf(app), 1)
      expand(fork)
    }
  }

  // Independent launchers need separate module identities, regardless of width.
  for (const node of [...leaves]) {
    if (node.hasPackage || !node.executable || node.files.length) continue
    const children = [...node.children.values()]
    const launchers = children.filter(n => n.executable)
    if (launchers.length >= 2) {
      leaves.splice(leaves.indexOf(node), 1)
      expand(node)
    }
  }

  const blocked = new Set<Directory>()
  while (true) {
    const size = leaves.length + direct.length
    const largest = leaves.filter(n => !n.hasPackage && !blocked.has(n))
      .sort((a, b) => b.count - a.count)[0]
    if (!largest || (size >= 5 && largest.count < root.count * 0.35)) break
    let fork = largest
    while (!fork.files.length && fork.children.size === 1) fork = [...fork.children.values()][0]
    const width = fork.children.size + Number(fork.files.length > 0)
    if (width < 2 || (size > 1 && largest.count < 4)) {
      blocked.add(largest)
      continue
    }
    leaves.splice(leaves.indexOf(largest), 1)
    expand(fork)
  }

  // Directory grouping belongs to architectureOverview. Even identical siblings
  // retain their own paths, edges, documentation and module guide cache keys.
  return [...direct, ...leaves.map(single)]
}
