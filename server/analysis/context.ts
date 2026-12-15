import type { AnalysisContext, BatchPayload, DependencyDefinition } from './types.js'
import type { AstContext, SourceBlock } from '../code/types.js'
import { hashContent, type DependencyFile } from '../storage/cache.js'
import type { GuideEvidence } from '../../shared/api.js'
import { analyzeSourceAstSync, warmAstForPath } from '../code/ast.js'
import { formatNumberedBlock } from '../code/chunker.js'
import { dependencyReader } from '../code/references/dependencies.js'
import { estimateTokens, ContextBudgetError, DEFAULT_CONTEXT_BUDGET } from '../llm/budget.js'

export const ANALYSIS_PROFILE = Object.freeze({
  ...DEFAULT_CONTEXT_BUDGET, maxNumCtx: 32768, inputTarget: 10500,
  outputTokens: 3000,
  standaloneSourceTokens: 1800, batchSourceTokens: 3600,
})

const numbered = (code, start) => code.split('\n').map((line, i) => `L${start + i}| ${line}`).join('\n')
const defKey = (def: DependencyDefinition) => `${def.path}:${def.startLine}:${def.endLine}`

export async function prepareAnalysisContext({ rootDir, relPath, content, blocks, signal }: { rootDir?: string; relPath: string; content: string; blocks: SourceBlock[]; signal?: AbortSignal }): Promise<AnalysisContext> {
  await warmAstForPath(relPath)
  const ast = analyzeSourceAstSync(content, relPath)
  const facts: AstContext = ast.context || { definitions: [], references: [], controlFlow: [] }
  const lines = content.split('\n')
  const dependencies: AnalysisContext['dependencies'] = new Map()
  const files = new Map<string, DependencyDefinition | null>()
  const manifest = new Map<string, DependencyFile>()
  const reader = rootDir ? dependencyReader(rootDir, (file, source) => manifest.set(file, { path: file, hash: hashContent(source) })) : undefined
  const definitions = new Map<string, typeof facts.definitions>()
  for (const def of facts.definitions) {
    if (!definitions.has(def.name)) definitions.set(def.name, [])
    definitions.get(def.name)!.push(def)
  }
  const refsByLine = new Map<number, typeof facts.references>()
  for (const ref of facts.references) {
    if (!refsByLine.has(ref.line)) refsByLine.set(ref.line, [])
    refsByLine.get(ref.line)!.push(ref)
  }

  const branches = new Map<number, number[]>()
  for (const item of facts.controlFlow) {
    if (!branches.has(item.line)) branches.set(item.line, [])
    branches.get(item.line)!.push(item.depth)
  }
  const complexity: AnalysisContext['complexity'] = new Map()
  for (const block of blocks) {
    signal?.throwIfAborted()
    const stats = { branches: 0, depth: 0 }
    complexity.set(block.id, stats)
    const found = new Map<string, DependencyDefinition>()
    const unresolved = new Set<string>()
    for (let line = block.startLine; line <= block.endLine; line++) {
      for (const depth of branches.get(line) ?? []) {
        stats.branches++
        stats.depth = Math.max(stats.depth, depth)
      }
      for (const ref of refsByLine.get(line) ?? []) {
        const imported = ref.imported
        if (!imported) {
          const candidates = (definitions.get(ref.name) ?? []).filter(def => ref.bindingLine
            ? def.startLine === ref.bindingLine
            : (ref.member ? ['this', 'self'].includes(ref.receiver || '') && def.owner === ref.owner && ref.owner : !def.owner)
              && (!def.functionStart || def.functionStart === ref.functionStart))
          if (candidates.length === 1) {
            const def = candidates[0]
            if (def.startLine < block.startLine || def.endLine > block.endLine) {
              const key = relPath + ':' + def.startLine + ':' + def.endLine
              if (!found.has(key)) found.set(key, { ...def, path: relPath, candidate: !ref.bindingLine, code: lines.slice(def.startLine - 1, def.endLine).join('\n') })
            }
          }
          continue
        }
        if (!reader) continue
        const key = JSON.stringify([imported.spec, imported.imported])
        if (!files.has(key)) {
          try {
            files.set(key, reader.lookup(relPath, imported.spec, imported.imported) ?? null)
          } catch { files.set(key, null) }
        }
        const def = files.get(key)
        if (def) found.set(defKey(def), { ...def, via: imported.local, importSource: imported.declaration })
        else unresolved.add(imported.local + ' ← ' + imported.spec)
      }
    }
    // Split method/function chapters need their enclosing declaration and class
    // fields. Those are supplied as complete dependency definitions where found.
    const parent = block.parentGroup
    const enclosure = parent ? lines.slice(parent.startLine - 1,
      Math.min(parent.startLine + 1, parent.endLine)).join('\n') : ''
    dependencies.set(block.id, { definitions: [...found.values()], unresolved: [...unresolved], enclosure })
  }
  const resolutions = reader ? [...reader.resolutions.values()] : []
  return { relPath, content, dependencies, manifest: [...manifest.values()], resolutions,
    unresolvedImports: resolutions.filter(item => item.from === relPath && !item.target && item.spec.startsWith('.')).map(item => item.spec),
    complexity,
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
  const full = bundle.content.length > 3 * inputLimit ? null : `【文件】${bundle.relPath}\n【全文件完整源码】\n${numbered(bundle.content, 1)}`
  const omitted: string[] = []
  if (full && overhead + estimateTokens(full + suffix) <= inputLimit) {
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
  const sortedDefs = [...defs.values()]
    .map((def) => ({ def, tokens: estimateTokens(def.code) }))
    .sort((a, b) => a.tokens - b.tokens)
  for (const { def } of sortedDefs) {
    const title = `${def.path}:L${def.startLine}-L${def.endLine} ${def.name}${def.via && def.via !== def.name ? `（本地名 ${def.via}）` : ''}`
    const binding = def.via ? `已解析绑定：目标源码中的 ${def.via} 对应 ${def.path} 的 ${def.name}，其实际实现如下。\n${def.importSource || ''}\n` : ''
    const label = def.candidate ? '同名候选，未确认绑定，不能推断调用关系' : '直接引用的定义'
    if (!addOptional(`\n\n【${label} ${title}】\n${binding}${numbered(def.code, def.startLine)}`)) omitted.push(title)
  }
  const missing = [...omitted, ...unresolved]
  if (missing.length) {
    // A bounded disclosure list cannot itself overflow the input budget.
    const notice = `\n\n【上下文边界】${missing.length} 项依赖未展开；${missing.slice(0, 3).map((s) => s.slice(0, 100)).join('；')}。涉及未提供实现时明确说明无法确认，禁止推测其行为。`
    if (overhead + estimateTokens(userContent + notice + suffix) <= numCtx - profile.maxOutputTokens - profile.safetyTokens) userContent += notice
  }
  userContent += `\n\n${suffix}`
  return { batch, userContent, numCtx }
}

export function planAnalysisBatches(bundle: AnalysisContext, llmBlocks: SourceBlock[], system: string, profile = ANALYSIS_PROFILE): BatchPayload[] {
  const batches: BatchPayload[] = []
  let pending: SourceBlock[] = []
  let pendingPayload: BatchPayload | null = null
  let pendingSourceTokens = 0
  let pendingOutputCost = 0
  const flush = () => {
    if (pendingPayload) batches.push(pendingPayload)
    pending = []
    pendingPayload = null
    pendingSourceTokens = 0
    pendingOutputCost = 0
  }
  const scope = (block: SourceBlock) => block.parentGroup?.id || 'top-level'
  const complexity = (block: SourceBlock) => bundle.complexity?.get(block.id) || { branches: 0, depth: 0 }
  for (const block of llmBlocks) {
    const size = estimateTokens(block.code)
    const { branches, depth } = complexity(block)
    const cost = 260 + Math.min(900, size * 0.35) + Math.min(480, branches * 30)
    const complex = size > profile.standaloneSourceTokens ||
      (branches >= 12 && depth >= 3) || (size > 1000 && branches >= 8)
    if (pending.length && (scope(block) !== scope(pending[0]) ||
      pendingSourceTokens + size > profile.batchSourceTokens ||
      pendingOutputCost + cost > profile.outputTokens)) flush()
    if (complex) {
      flush()
      batches.push(buildSourceContext(bundle, [block], system, profile))
      continue
    }
    // A group must fit ordinary context. The 32K escape hatch is reserved for
    // a single large unit, not a reason to pack more methods together.
    let candidate: BatchPayload | null = null
    try {
      candidate = buildSourceContext(bundle, [...pending, block], system, profile)
      if (candidate.numCtx > profile.numCtx && pending.length) {
        flush()
        candidate = null
      }
    } catch (err) {
      if (!(err instanceof ContextBudgetError) || !pending.length) throw err
      flush()
    }
    pendingPayload = candidate ?? buildSourceContext(bundle, [block], system, profile)
    pending.push(block)
    pendingSourceTokens += size
    pendingOutputCost += cost
  }
  flush()
  return batches
}

export function packEvidence(items: string[], prompt: string, limit: number = ANALYSIS_PROFILE.inputTarget): string[][] {
  const groups: string[][] = []
  let current: string[] = []
  const baseTokens = estimateTokens(prompt) + 256
  let tokens = baseTokens
  for (const item of items) {
    const cost = estimateTokens(item) + 8
    if (cost + baseTokens > limit) throw new ContextBudgetError('单条精读证据超过概览预算，无法完整汇总')
    if (tokens + cost > limit && current.length) {
      groups.push(current)
      current = []
      tokens = baseTokens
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
  // Use syntax facts only. Preserve source order within each category.
  const priority = (block: SourceBlock) => {
    if (block.localNote) return 4
    if (block.exportKind === 'default') return 0
    if (block.exportKind === 'named') return 1
    return block.kind === 'major' ? 2 : 3
  }
  const ranked = blocks.filter(block => block.kind !== 'import').sort((a, b) => priority(a) - priority(b))
  let sourceTokens = 0
  const evidence: SourceBlock[] = []
  for (const block of ranked) {
    if (evidence.length >= 3) break
    const size = estimateTokens(block.code)
    if (size > 2500 || sourceTokens + size > 2500) continue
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
  return { userContent, evidence: included }
}
