import type { AnalysisContext, BatchPayload, DependencyDefinition } from './types.js'
import type { AstContext, SourceBlock } from '../code/types.js'
import type { DependencyFile, GuideEvidence } from '../../shared/api.js'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { analyzeSourceAstSync, warmAstForPath } from '../code/ast.js'
import { formatNumberedBlock } from '../code/chunker.js'
import { resolveSafePath, resolveSymbolTarget } from '../code/tree.js'

import { estimateTokens, ContextBudgetError, DEFAULT_CONTEXT_BUDGET } from '../llm/budget.js'
export { estimateTokens, ContextBudgetError } from '../llm/budget.js'

export const ANALYSIS_PROFILE = Object.freeze({
  ...DEFAULT_CONTEXT_BUDGET, maxNumCtx: 32768, inputTarget: 10500,
  outputTokens: 3000,
  standaloneSourceTokens: 1800, batchSourceTokens: 3600,
})

const hash = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
const numbered = (code, start) => code.split('\n').map((line, i) => `L${start + i}| ${line}`).join('\n')
const defKey = (def: DependencyDefinition) => `${def.path}:${def.startLine}:${def.endLine}`

export async function prepareAnalysisContext({ rootDir, relPath, content, blocks, signal }: { rootDir?: string; relPath: string; content: string; blocks: SourceBlock[]; signal?: AbortSignal }): Promise<AnalysisContext> {
  await warmAstForPath(relPath)
  const ast = analyzeSourceAstSync(content, relPath)
  const facts: AstContext = ast.context || { definitions: [], references: [], imports: [], controlFlow: [] }
  const lines = content.split('\n')
  const dependencies: AnalysisContext['dependencies'] = new Map()
  const files = new Map<string, DependencyDefinition | null>()
  const definitions = facts.definitions.map((def) => ({ ...def, path: relPath,
    code: lines.slice(def.startLine - 1, def.endLine).join('\n') }))
  const imports = new Map(facts.imports.map((item) => [item.local, item]))
  const manifest = new Map<string, DependencyFile>()
  const unresolvedImports = new Set<string>()

  for (const block of blocks) {
    signal?.throwIfAborted()
    const found = new Map<string, DependencyDefinition>()
    const unresolved = new Set<string>()
    const refs = facts.references.filter((ref) => ref.line >= block.startLine && ref.line <= block.endLine)
    for (const ref of refs) {
      if (ref.shadowed) continue
      const candidates = definitions.filter((def) => def.name === ref.name &&
        (ref.member ? ['this', 'self'].includes(ref.receiver || '') && def.owner === ref.owner && ref.owner : !def.owner) &&
        (!def.functionStart || def.functionStart === ref.functionStart))
      // Resolve the nearest lexical binding before a top-level binding.
      const local = candidates.filter((def) => def.functionStart === ref.functionStart && def.functionStart)
      const selected = local.length ? local : candidates.filter((def) => !def.functionStart)
      if (selected.length === 1) {
        const def = selected[0]
        if (def.startLine < block.startLine || def.endLine > block.endLine) found.set(defKey(def), def)
        continue
      }
      const namespace = ref.member && ref.receiver ? imports.get(ref.receiver) : undefined
      const imported = namespace?.imported === '*'
        ? { ...namespace, imported: ref.name, local: `${ref.receiver}.${ref.name}` }
        : !ref.member ? imports.get(ref.name) : null
      if (imported?.imported === '*' && !ref.member) continue
      if (!rootDir || !imported) continue
      const key = `${imported.spec}:${imported.imported}`
      if (!files.has(key)) {
        let result: DependencyDefinition | null = null
        try {
          const traversed: DependencyFile[] = []
          const target = resolveSymbolTarget(rootDir, relPath, imported.spec, imported.imported,
            { onRead: (file) => traversed.push({ path: file.path, hash: hash(file.content) }) })
          if (!target && /^(\.|@\/|~\/)/.test(imported.spec)) unresolvedImports.add(imported.spec)
          for (const file of traversed) manifest.set(file.path, file)
          const full = target && resolveSafePath(rootDir, target.path)
          const realRoot = fs.realpathSync(rootDir)
          const real = full && fs.realpathSync(full)
          if (real && real.startsWith(realRoot + path.sep) && fs.statSync(real).size <= 256 * 1024) {
            const source = fs.readFileSync(real, 'utf8')
            await warmAstForPath(target.path)
            const targetAst = analyzeSourceAstSync(source, target.path)
            const defs = targetAst.context?.definitions.filter((def) => def.name === target.symbol && !def.owner && !def.functionStart) || []
            if (defs.length === 1) {
              const def = defs[0]
              result = { ...def, path: target.path, code: source.split('\n').slice(def.startLine - 1, def.endLine).join('\n') }
              manifest.set(target.path, { path: target.path, hash: hash(source) })
            }
          }
        } catch { /* Unresolvable imports remain explicitly unknown. */ }
        files.set(key, result)
      }
      const def = files.get(key)
      if (def) found.set(defKey(def), { ...def, via: imported.local, importSource: imported.declaration })
      else {
        unresolved.add(`${imported.local} ← ${imported.spec}`)
      }
    }
    // Split method/function chapters need their enclosing declaration and class
    // fields. Those are supplied as complete dependency definitions where found.
    const parent = block.parentGroup
    const enclosure = parent ? lines.slice(parent.startLine - 1,
      Math.min(parent.startLine + 1, parent.endLine)).join('\n') : ''
    dependencies.set(block.id, { definitions: [...found.values()], unresolved: [...unresolved], enclosure })
  }
  return { relPath, content, blocks, dependencies, manifest: [...manifest.values()],
    unresolvedImports: [...unresolvedImports], hasAst: ast.hasAst,
    complexity: new Map(blocks.map((block) => {
      const branches = (facts.controlFlow || []).filter((item) => item.line >= block.startLine && item.line <= block.endLine)
      return [block.id, { branches: branches.length, depth: Math.max(0, ...branches.map((item) => item.depth)) }]
    })),
  }
}

function taskFor(batch) {
  return `【本轮任务】仅输出区块 id 为 [${batch.map((b) => b.id).join(', ')}] 的 JSON 讲解。目标范围：${batch.map((b) => `id=${b.id} 对应 L${b.startLine}-L${b.endLine}`).join('；')}。只解释目标区块；依赖用于理解，不单独输出。忠实保留关键分支、状态变化和错误路径。`
}

export function buildSourceContext(bundle: AnalysisContext, batch: SourceBlock[], system: string, profile = ANALYSIS_PROFILE): BatchPayload {
  const required = `【文件】${bundle.relPath}\n【目标区块完整源码】\n${batch.map(formatNumberedBlock).join('\n\n')}`
  const suffix = `${taskFor(batch)}\n请把已提供依赖的真实行为写进 role；不要将它概括为“调用某函数处理”。没有证据的 why 留空、pitfalls 用 []。`
  const overhead = estimateTokens(system) + 256
  const requiredTokens = overhead + estimateTokens(`${required}\n${suffix}`)
  const maxInput = profile.maxNumCtx - profile.maxOutputTokens - profile.safetyTokens
  if (requiredTokens > maxInput) {
    throw new ContextBudgetError(`${bundle.relPath} 区块 ${batch.map((b) => b.id).join(', ')} 的完整源码超出上下文预算，请拆分过长函数后重试（未截断源码）`)
  }
  // Ordinary requests use 16K. Only a required, indivisible block may raise it.
  const numCtx = requiredTokens <= profile.numCtx - profile.maxOutputTokens - profile.safetyTokens
    ? profile.numCtx : profile.maxNumCtx
  const inputLimit = Math.max(requiredTokens, Math.min(profile.inputTarget,
    numCtx - profile.maxOutputTokens - profile.safetyTokens))
  let userContent = required
  let mode = 'dependencies'
  const full = `【文件】${bundle.relPath}\n【全文件完整源码】\n${numbered(bundle.content, 1)}`
  const omitted: string[] = []
  if (overhead + estimateTokens(full + suffix) <= inputLimit) {
    userContent = full
    mode = 'full-file'
  }
  const defs = new Map<string, DependencyDefinition>()
  const enclosures = new Set<string>()
  const unresolved = new Set<string>()
  for (const block of batch) {
    const deps = bundle.dependencies.get(block.id)
    if (deps?.enclosure) enclosures.add(deps.enclosure)
    for (const item of deps?.unresolved || []) unresolved.add(item)
    for (const def of deps?.definitions || []) {
      if (mode === 'full-file' && def.path === bundle.relPath) continue
      if (def.path === bundle.relPath && batch.some((b) => def.startLine >= b.startLine && def.endLine <= b.endLine)) continue
      defs.set(defKey(def), def)
    }
  }
  // Reserve space for disclosure of omitted/unresolved context before adding
  // optional dependencies. Current source always takes priority.
  const disclosureReserve = 256
  const addOptional = (text) => {
    if (overhead + estimateTokens(userContent + text + suffix) + disclosureReserve > inputLimit) return false
    userContent += text
    return true
  }
  for (const code of enclosures) {
    if (mode !== 'full-file') addOptional(`\n\n【外层声明开头，仅用于定位】\n${code}`)
  }
  const included: string[] = []
  for (const def of [...defs.values()].sort((a, b) => estimateTokens(a.code) - estimateTokens(b.code))) {
    const title = `${def.path}:L${def.startLine}-L${def.endLine} ${def.name}${def.via && def.via !== def.name ? `（本地名 ${def.via}）` : ''}`
    const binding = def.via ? `已解析绑定：目标源码中的 ${def.via} 对应 ${def.path} 的 ${def.name}，其实际实现如下。\n${def.importSource || ''}\n` : ''
    if (addOptional(`\n\n【直接引用的定义 ${title}】\n${binding}${numbered(def.code, def.startLine)}`)) included.push(title)
    else omitted.push(title)
  }
  const missing = [...omitted, ...unresolved]
  if (missing.length) {
    // A bounded disclosure list cannot itself overflow the input budget.
    const notice = `\n\n【上下文边界】${missing.length} 项依赖未展开；${missing.slice(0, 3).map((s) => s.slice(0, 100)).join('；')}。涉及未提供实现时明确说明无法确认，禁止推测其行为。`
    if (overhead + estimateTokens(userContent + notice + suffix) <= numCtx - profile.maxOutputTokens - profile.safetyTokens) userContent += notice
  }
  userContent += `\n\n${suffix}`
  return { batch, userContent, numCtx, mode, included, omitted: missing,
    estimatedInputTokens: overhead + estimateTokens(userContent) }
}

export function planAnalysisBatches(bundle: AnalysisContext, llmBlocks: SourceBlock[], system: string, profile = ANALYSIS_PROFILE): BatchPayload[] {
  const batches: BatchPayload[] = []
  let pending: SourceBlock[] = []
  const flush = () => { if (pending.length) batches.push(buildSourceContext(bundle, pending, system, profile)); pending = [] }
  const scope = (block) => block.parentGroup?.id || 'top-level'
  const complexity = (block) => bundle.complexity?.get(block.id) || { branches: 0, depth: 0 }
  const outputCost = (block) => {
    const { branches } = complexity(block)
    return 260 + Math.min(900, estimateTokens(block.code) * 0.35) + Math.min(480, branches * 30)
  }
  for (const block of llmBlocks) {
    const size = estimateTokens(block.code)
    const { branches, depth } = complexity(block)
    const complex = size > profile.standaloneSourceTokens ||
      (branches >= 12 && depth >= 3) || (size > 1000 && branches >= 8)
    if (pending.length && (scope(block) !== scope(pending[0]) ||
      pending.reduce((n, b) => n + estimateTokens(b.code), size) > profile.batchSourceTokens ||
      pending.reduce((n, b) => n + outputCost(b), outputCost(block)) > profile.outputTokens)) flush()
    if (complex) flush()
    if (complex) batches.push(buildSourceContext(bundle, [block], system, profile))
    else {
      // A group must fit ordinary context. The 32K escape hatch is reserved for
      // a single large unit, not a reason to pack more methods together.
      try {
        const candidate = buildSourceContext(bundle, [...pending, block], system, profile)
        if (candidate.numCtx > profile.numCtx && pending.length) flush()
      }
      catch (err) { if (!(err instanceof ContextBudgetError) || !pending.length) throw err; flush() }
      pending.push(block)
    }
  }
  flush()
  return batches
}

export function packEvidence(items: string[], prompt: string, limit: number = ANALYSIS_PROFILE.inputTarget): string[][] {
  const groups: string[][] = []
  let current: string[] = []
  let tokens = estimateTokens(prompt) + 256
  for (const item of items) {
    const cost = estimateTokens(item) + 8
    if (cost + estimateTokens(prompt) + 256 > limit) throw new ContextBudgetError('单条精读证据超过概览预算，无法完整汇总')
    if (tokens + cost > limit && current.length) {
      groups.push(current)
      current = []
      tokens = estimateTokens(prompt) + 256
    }
    current.push(item)
    tokens += cost
  }
  if (current.length) groups.push(current)
  return groups
}

export function buildQuickGuideContext(relPath: string, blocks: SourceBlock[], prompt: string, limit = 4500) {
  const lines = [`【文件】${relPath}`, `【阅读边界】共 ${blocks.length} 个区块；目录是结构事实，未展示的实现尚未精读。只概括已给出的证据，不能推测未读分支。`]
  // A bounded directory, not a preview of every method. Keep representative
  // complete implementations so the guide has behavioral evidence as well.
  const scopeNames = [...new Set(blocks.map((b) => b.parentGroup?.symbol).filter(Boolean))]
  lines.push(`【主要作用域】${scopeNames.slice(0, 30).join('、') || '顶层声明'}`)
  const ranked = blocks.filter((b) => b.kind !== 'import').map((block, index) => {
    const trimmed = block.code.trimStart()
    const isDefaultExport = /^export\s+default\b/.test(trimmed)
    const isExported = isDefaultExport || /^export\b/.test(trimmed)
    const sym = block.symbol || ''
    let score = 0
    if (/^(main|run|start)$/i.test(sym)) score += 100
    else if (/^(constructor|init|initialize)$/i.test(sym)) score += 80
    else if (/^(handle|create|start|init|render|process|execute|analyze|build)/i.test(sym)) score += 20
    if (isDefaultExport) score += 45
    else if (isExported) score += 25
    if (block.kind === 'major') score += 15
    return { block, index, score }
  }).sort((a, b) => b.score - a.score || a.index - b.index)
  let sourceTokens = 0
  const evidence: SourceBlock[] = []
  for (const { block } of ranked) {
    const size = estimateTokens(block.code)
    if (size > 2500 || sourceTokens + size > 2500 || evidence.length >= 3) continue
    evidence.push(block)
    sourceTokens += size
  }
  const directory: string[] = []
  for (const block of blocks) {
    const item = `L${block.startLine}-${block.endLine} ${block.symbol || block.kind}`
    if (estimateTokens(directory.join('\n') + item) > 1000) break
    directory.push(item)
  }
  lines.push(`【结构目录，可能仅列前部】\n${directory.join('\n')}`)
  const included: GuideEvidence[] = []
  for (const block of evidence) {
    const text = `【代表区块完整源码】\n${formatNumberedBlock(block)}`
    if (estimateTokens(prompt + lines.join('\n') + text) + 512 > limit) continue
    lines.push(text)
    included.push({ startLine: block.startLine, endLine: block.endLine, symbol: block.symbol })
  }
  const userContent = lines.join('\n\n')
  if (estimateTokens(prompt + userContent) + 512 > limit) throw new ContextBudgetError('导览提示词超过预算，请精简自定义概览提示词')
  return { userContent, evidence: included, estimatedInputTokens: estimateTokens(prompt + userContent) + 512 }
}
