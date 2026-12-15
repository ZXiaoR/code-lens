import fs from 'node:fs'
import path from 'node:path'
import { resolveSafePath } from './repo-files.js'
import { dependencyPaths, dependencyReader } from './references/dependencies.js'
import { javascriptPaths } from './references/javascript.js'

export { resolveSafePath, scanTree } from './repo-files.js'

function findEnclosingFile(startDir, rootDir, fileName) {
  let cur = startDir
  while (cur.startsWith(rootDir)) {
    const cand = path.join(cur, fileName)
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cur
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return null
}

function resolveGoPackageDir(rootDir, fromFull, spec) {
  if (!spec || spec.startsWith('.')) return null
  const modDir = findEnclosingFile(path.dirname(fromFull), rootDir, 'go.mod')
  if (!modDir) return null
  try {
    const modContent = fs.readFileSync(path.join(modDir, 'go.mod'), 'utf-8')
    const m = modContent.match(/^\s*module\s+(\S+)/m)
    if (!m) return null
    const modName = m[1].trim()
    let targetDir: string | null = null
    if (spec === modName) {
      targetDir = modDir
    } else if (spec.startsWith(`${modName}/`)) {
      targetDir = path.join(modDir, spec.slice(modName.length + 1))
    }
    if (
      targetDir &&
      (targetDir === rootDir || targetDir.startsWith(rootDir + path.sep)) &&
      fs.existsSync(targetDir) &&
      fs.statSync(targetDir).isDirectory()
    ) {
      return targetDir
    }
  } catch {}
  return null
}

function listGoFilesInDir(dirPath) {
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.go') && !e.name.endsWith('_test.go'))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

function resolveRustBases(rootDir, fromFull, spec) {
  if (!/^(?:crate|super|self)::/.test(spec)) return []
  const parts = spec.split('::').filter(Boolean)
  const head = parts[0]
  const rest = parts.slice(1)
  let baseDir: string | null = null

  if (head === 'crate') {
    const cargoDir = findEnclosingFile(path.dirname(fromFull), rootDir, 'Cargo.toml') || rootDir
    const srcDir = path.join(cargoDir, 'src')
    baseDir = fs.existsSync(srcDir) ? srcDir : cargoDir
  } else if (head === 'self' || head === 'super') {
    const baseName = path.basename(fromFull)
    const modDir =
      baseName === 'mod.rs' || baseName === 'lib.rs' || baseName === 'main.rs'
        ? path.dirname(fromFull)
        : path.join(path.dirname(fromFull), baseName.replace(/\.rs$/, ''))
    baseDir = head === 'super' ? path.dirname(modDir) : modDir
  }

  if (!baseDir) return []
  const out = [path.join(baseDir, ...rest)]
  if (rest.length >= 2) {
    // When the final segment in `use crate::a::b::MyStruct` is a symbol inside module `a/b.rs`
    out.push(path.join(baseDir, ...rest.slice(0, -1)))
  } else if (rest.length === 1) {
    // Symbol directly in lib.rs / mod.rs
    out.push(path.join(baseDir, 'lib'))
    out.push(path.join(baseDir, 'mod'))
  }
  return out
}

const scriptFile = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i

export function resolveImportTarget(rootDir: string, fromRelPath: string, spec: string, resolveScript = javascriptPaths(rootDir)) {
  const fromFull = resolveSafePath(rootDir, fromRelPath)
  if (!fromFull || !spec) return null

  if (scriptFile.test(fromRelPath) && /^(?:\.{1,2}|@|~)\//.test(spec)) {
    return resolveScript(fromRelPath, spec)
  }

  // Go module package import -> pick representative .go file in package dir
  if (fromFull.endsWith('.go') && !spec.startsWith('.')) {
    const goDir = resolveGoPackageDir(rootDir, fromFull, spec)
    if (goDir) {
      const goFiles = listGoFilesInDir(goDir)
      if (goFiles.length > 0) {
        const pkgBase = `${path.basename(goDir)}.go`
        const chosen = goFiles.includes(pkgBase) ? pkgBase : goFiles[0]
        return path.relative(rootDir, path.join(goDir, chosen)).split(path.sep).join('/')
      }
    }
  }

  const bases: string[] = []
  if (spec.startsWith('./') || spec.startsWith('../')) {
    bases.push(path.resolve(path.dirname(fromFull), spec))
  } else if (spec.startsWith('@/') || spec.startsWith('~/')) {
    const rest = spec.slice(2)
    let cur = path.dirname(fromFull)
    while (cur.startsWith(rootDir)) {
      const candidateSrc = path.join(cur, 'src')
      if (fs.existsSync(candidateSrc) && fs.statSync(candidateSrc).isDirectory()) {
        bases.push(path.join(candidateSrc, rest))
        break
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    bases.push(path.join(rootDir, 'src', rest))
    bases.push(path.join(rootDir, rest))
  } else if (/^\.+[A-Za-z_]/.test(spec)) {
    const dotMatch = spec.match(/^(\.+)(.*)$/)
    if (dotMatch) {
      const dots = dotMatch[1].length
      const modPart = dotMatch[2].replace(/\./g, '/')
      let baseDir = path.dirname(fromFull)
      for (let i = 1; i < dots; i++) baseDir = path.dirname(baseDir)
      bases.push(modPart ? path.join(baseDir, modPart) : baseDir)
    }
  } else if (/^(?:crate|super|self)::/.test(spec)) {
    bases.push(...resolveRustBases(rootDir, fromFull, spec))
  } else {
    return null
  }

  const exts = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.py', '.go', '.rs', '.md', '.mdx']
  const indexExts = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs', '__init__.py', 'mod.rs', 'README.md']

  for (const base of bases) {
    const candidates: string[] = []
    if (/\.(m?js|jsx)$/.test(base)) {
      const stem = base.replace(/\.(m?js|jsx)$/, '')
      candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
    }
    for (const ext of exts) candidates.push(`${base}${ext}`)
    for (const idx of indexExts) candidates.push(path.join(base, idx))

    for (const cand of candidates) {
      if (!cand.startsWith(rootDir + path.sep)) continue
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return path.relative(rootDir, cand).split(path.sep).join('/')
        }
      } catch {}
    }
  }
  return null
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function fileDefinesSymbol(content, symbol) {
  const esc = escapeRegExp(symbol)
  const declRe = new RegExp(
    `^\\s*(?:export\\s+(?:default\\s+)?)?(?:async\\s+|abstract\\s+|pub(?:\\([^)]*\\))?\\s+)?(?:function|class|interface|type|enum|const|let|var|def|fn|struct|trait)\\s+${esc}\\b`,
    'm',
  )
  if (declRe.test(content)) return true
  // Go func / method receiver / grouped type-const-var declaration
  const goFuncRe = new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${esc}\\s*[([]`, 'm')
  if (goFuncRe.test(content)) return true
  const goTypeOrVarRe = new RegExp(`^\\s*${esc}\\s+(?:struct|interface|=)`, 'm')
  return goTypeOrVarRe.test(content)
}

function findGoSymbolInDir(rootDir, pkgDir, symbol, excludeFull: string | null = null) {
  for (const name of listGoFilesInDir(pkgDir)) {
    const full = path.join(pkgDir, name)
    if (excludeFull && full === excludeFull) continue
    try {
      const content = fs.readFileSync(full, 'utf-8')
      if (fileDefinesSymbol(content, symbol)) {
        return {
          path: path.relative(rootDir, full).split(path.sep).join('/'),
          symbol,
        }
      }
    } catch {}
  }
  return null
}

export function resolveSymbolTarget(rootDir: string, fromRelPath: string, spec: string, symbol: string) {
  const fromFull = resolveSafePath(rootDir, fromRelPath)
  if (!fromFull) return null

  // Go: either same-package sibling lookup (`spec === '@go-sibling'`) or `go.mod` subpackage lookup
  if (fromFull.endsWith('.go') && symbol) {
    if (spec === '@go-sibling') {
      return findGoSymbolInDir(rootDir, path.dirname(fromFull), symbol, fromFull)
    }
    const goDir = resolveGoPackageDir(rootDir, fromFull, spec)
    if (goDir) {
      const found = findGoSymbolInDir(rootDir, goDir, symbol)
      if (found) return found
    }
  }

  // Rust: try all candidate module files for `crate::...` / `super::...` / `self::...`
  if (fromFull.endsWith('.rs') && symbol && /^(?:crate|super|self)::/.test(spec)) {
    for (const base of resolveRustBases(rootDir, fromFull, spec)) {
      for (const cand of [`${base}.rs`, path.join(base, 'mod.rs')]) {
        if (!cand.startsWith(rootDir + path.sep)) continue
        try {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            const content = fs.readFileSync(cand, 'utf-8')
            if (fileDefinesSymbol(content, symbol)) {
              return {
                path: path.relative(rootDir, cand).split(path.sep).join('/'),
                symbol,
              }
            }
          }
        } catch {}
      }
    }
  }

  const resolveScript = javascriptPaths(rootDir)
  const initialPath = resolveImportTarget(rootDir, fromRelPath, spec, resolveScript)
  if (!initialPath || !symbol) {
    return initialPath ? { path: initialPath, symbol: symbol || '' } : null
  }

  // Prefer the exact value export used for analysis, including renamed
  // imports forwarded by a barrel. Keep navigation for types and star exports.
  if (scriptFile.test(fromRelPath)) {
    const reader = dependencyReader(rootDir, undefined, dependencyPaths(rootDir, resolveScript))
    const bound = reader.lookup(fromRelPath, spec, symbol)
    if (bound) return { path: bound.path, symbol: bound.name, line: bound.startLine }
  }

  const visited = new Set()

  function follow(relPath, targetSym, depth) {
    if (depth >= 16 || visited.has(`${relPath}::${targetSym}`)) return null
    visited.add(`${relPath}::${targetSym}`)

    const full = resolveSafePath(rootDir, relPath)
    if (!full) return null
    let content = ''
    try {
      const st = fs.statSync(full)
      if (!st.isFile() || st.size > 256 * 1024) return null
      content = fs.readFileSync(full, 'utf-8')
    } catch {
      return null
    }

    if (fileDefinesSymbol(content, targetSym)) {
      return { path: relPath, symbol: targetSym }
    }

    // 1. Named re-exports: export { Orig as Alias, Target } from './sub'
    const namedRe = /\bexport\s+(?:type\s+)?\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/g
    let m
    while ((m = namedRe.exec(content)) !== null) {
      const items = m[1].split(',')
      const subSpec = m[2].trim()
      for (const raw of items) {
        const cleaned = raw.replace(/\/\/[^\n]*/g, '').replace(/^\s*type\s+/, '').trim()
        if (!cleaned) continue
        const aliasM = cleaned.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
        if (aliasM && aliasM[2] === targetSym) {
          const nextPath = resolveImportTarget(rootDir, relPath, subSpec, resolveScript)
          if (nextPath) {
            return follow(nextPath, aliasM[1], depth + 1) || { path: nextPath, symbol: aliasM[1] }
          }
        } else if (cleaned === targetSym) {
          const nextPath = resolveImportTarget(rootDir, relPath, subSpec, resolveScript)
          if (nextPath) {
            return follow(nextPath, targetSym, depth + 1) || { path: nextPath, symbol: targetSym }
          }
        }
      }
    }

    // 2. Wildcard barrel re-exports: export * from './sub'
    const starRe = /\bexport\s+(?:type\s+)?\*\s*from\s*['"]([^'"]+)['"]/g
    while ((m = starRe.exec(content)) !== null) {
      const subSpec = m[1].trim()
      const nextPath = resolveImportTarget(rootDir, relPath, subSpec, resolveScript)
      if (nextPath) {
        const found = follow(nextPath, targetSym, depth + 1)
        if (found) return found
      }
    }

    return null
  }

  return follow(initialPath, symbol, 0) || { path: initialPath, symbol }
}
