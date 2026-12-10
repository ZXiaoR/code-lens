import {
  PALETTE,
  applySemanticSections,
  buildAtomicCatalogForPass1,
  buildLocalTrivialSegment,
  buildPendingSegment,
  buildSkeletonContext,
  chunkSourceIntoBlocks,
  createDelimiterScanner,
  extractAtomicUnits,
  formatNumberedBlock,
  isAnnotationAlignedToAtoms,
} from './chunker.mjs'
import { DEFAULT_PROMPTS } from './prompts.mjs'
import { createAsyncQueue } from './queue.mjs'

export {
  applySemanticSections,
  chunkSourceIntoBlocks,
  createAsyncQueue,
  createDelimiterScanner,
  extractAtomicUnits,
  isAnnotationAlignedToAtoms,
}

const BATCH_SIZE = 3
const enqueueOllamaFileJob = createAsyncQueue()

export function getOllamaBaseUrl() {
  return (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '')
}

export async function inspectOllamaStatus(preferredModel = 'qwen3:14b') {
  try {
    const res = await fetch(`${getOllamaBaseUrl()}/api/tags`, {
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) {
      return { status: 'offline', models: [], selectedModel: preferredModel }
    }
    const data = await res.json()
    const models = (data?.models || []).map((m) => m.name).filter(Boolean)
    if (models.length === 0) {
      return { status: 'no_models', models: [], selectedModel: preferredModel }
    }
    const selectedModel = models.includes(preferredModel) ? preferredModel : models[0]
    return { status: 'ready', models, selectedModel }
  } catch {
    return { status: 'offline', models: [], selectedModel: preferredModel }
  }
}

export async function listOllamaModels(fallbackModel) {
  const info = await inspectOllamaStatus(fallbackModel)
  return info.models
}

export function formatOllamaHttpError(status, errText, model) {
  let msg = String(errText || '').trim()
  try {
    const parsed = JSON.parse(msg)
    if (parsed?.error) msg = String(parsed.error)
  } catch {}

  if (status === 404 || /not found/i.test(msg)) {
    return `本地尚未安装模型 "${model}"，请先在终端执行：ollama pull ${model}`
  }
  return `Ollama 服务返回异常 (${status})：${msg.slice(0, 220)}`
}

function buildPass1Prompt(relPath, overviewInstruction, atomCount, firstCodeUnitId) {
  const needGrouping = atomCount > 3 && firstCodeUnitId <= atomCount
  const groupingRules = needGrouping
    ? [
        `  "sections": [`,
        `    { "from": ${firstCodeUnitId}, "to": ${firstCodeUnitId} }`,
        `  ]`,
        `}`,
        ``,
        `sections 章节合并规则（将编号 U${firstCodeUnitId}..U${atomCount} 按递增顺序连续划分为阅读章节）：`,
        `1. 把相邻且同职责的「薄封装/简单声明」（如连续的 getter/setter、队列薄封装、成套小辅助函数、相邻常量与类型）合并为一章（from < to），避免每三五行代码就碎成一张卡；`,
        `2. 标有 [核心逻辑] 或具有独立复杂控制流的函数/类方法必须保持单独一章（from == to）；`,
        `3. 严禁跨 class 边界合并，编号必须从 ${firstCodeUnitId} 连续覆盖到 ${atomCount}。`,
      ]
    : [`}`]

  return [
    overviewInstruction || DEFAULT_PROMPTS.overview,
    ``,
    `目标文件："${relPath}"`,
    `请严格只输出 1 个合法 JSON 对象（不要 markdown 围栏）：`,
    `{`,
    `  "summary": "1-2 句话讲清文件定位与解决的问题",`,
    `  "flow": "用箭头串起本文件的主干数据/控制流"${needGrouping ? ',' : ''}`,
    ...groupingRules,
  ].join('\n')
}

function buildPass2SystemPrompt(relPath, fileOverview, blockInstruction) {
  return [
    blockInstruction || DEFAULT_PROMPTS.block,
    ``,
    `【当前文件】"${relPath}"`,
    `【全文件摘要】${fileOverview.summary || '（无）'}`,
    fileOverview.flow ? `【全文件主流程】${fileOverview.flow}` : '',
    ``,
    `请只为本轮指定的区块 id 输出严格合法的 JSON（不要 markdown 围栏），字段结构必须完全符合：`,
    `{`,
    `  "blocks": [`,
    `    {`,
    `      "id": 2,`,
    `      "importance": "core | normal | trivial",`,
    `      "category": "setup | core | io | guard | branch | helper",`,
    `      "title": "标题",`,
    `      "role": "角色说明",`,
    `      "why": "设计原因（平平无奇留空字符串）",`,
    `      "keyLines": [{ "line": "L84-85", "note": "关键行说明" }],`,
    `      "pitfalls": ["潜在坑点（没有就 []）"]`,
    `    }`,
    `  ]`,
    `}`,
    `注：keyLines 的 line 字段必须使用代码前缀里的真实行号（如 L84-85 或 L90）。`,
  ]
    .filter(Boolean)
    .join('\n')
}

function extractJson(raw) {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error('模型输出中未找到合法 JSON 对象')
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
}

function parseKeyLines(rawKeyLines, blockStart, blockEnd) {
  if (!Array.isArray(rawKeyLines)) return []
  const out = []
  for (const item of rawKeyLines.slice(0, 5)) {
    const lineStr = String(item?.line || '').trim()
    const note = String(item?.note || '').trim()
    if (!note) continue
    const m = lineStr.match(/L?(\d+)(?:\s*[-–~]\s*L?(\d+))?/i)
    let startLine = blockStart
    let endLine = blockStart
    let label = lineStr
    if (m) {
      startLine = Math.max(blockStart, Math.min(blockEnd, Number(m[1])))
      endLine = m[2] ? Math.max(startLine, Math.min(blockEnd, Number(m[2]))) : startLine
      label = startLine === endLine ? `L${startLine}` : `L${startLine}-${endLine}`
    } else {
      label = `L${blockStart}`
    }
    out.push({ line: label, startLine, endLine, note })
  }
  return out
}

async function callOllama({
  baseUrl,
  model,
  prompt,
  userContent,
  numPredict = 1536,
  fixedNumCtx,
  signal,
}) {
  const estTokens = Math.ceil((prompt.length + userContent.length) / 2.5)
  const numCtx =
    fixedNumCtx ||
    Math.min(32768, Math.max(8192, Math.ceil((estTokens + numPredict) / 4096) * 4096))

  let res
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        think: false,
        keep_alive: '15m',
        messages: [
          { role: 'system', content: prompt },
          { role: 'user', content: userContent },
        ],
        options: {
          temperature: 0.15,
          num_ctx: numCtx,
          num_predict: numPredict,
        },
      }),
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    throw new Error(`无法连接本地 Ollama (${baseUrl})，请先在终端运行 ollama serve`)
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(formatOllamaHttpError(res.status, errText, model))
  }

  const data = await res.json()
  const raw = data?.message?.content || ''
  return {
    parsed: extractJson(raw),
    inputTokens: Number(data?.prompt_eval_count || 0),
    cachedInputTokens: Number(data?.prompt_eval_cached_count || 0),
    outputTokens: Number(data?.eval_count || 0),
    rawLen: raw.length,
  }
}

export async function analyzeFileWithOllama({
  relPath,
  content,
  model,
  prompts,
  onProgress,
  signal,
}) {
  const startedAt = Date.now()
  const lines = content.split('\n')
  const atoms = extractAtomicUnits(lines)
  let blocks = applySemanticSections(lines, atoms, null)
  const baseUrl = getOllamaBaseUrl()

  let totalInput = 0
  let totalCachedInput = 0
  let totalOutput = 0
  let estimated = false

  const addUsage = (inTok, cachedTok, outTok, pLen, uLen, rLen) => {
    if (inTok > 0 || outTok > 0) {
      totalInput += inTok
      totalCachedInput += cachedTok || 0
      totalOutput += outTok
    } else {
      estimated = true
      totalInput += Math.ceil((pLen + uLen) / 3.5)
      totalOutput += Math.ceil(rLen / 3.5)
    }
  }

  let localSegments = new Map()
  let batches = []
  const rebuildBatches = (nextBlocks) => {
    blocks = nextBlocks
    localSegments = new Map()
    const llmBlocks = []
    for (const b of blocks) {
      const local = buildLocalTrivialSegment(b)
      if (local) localSegments.set(b.id, local)
      else llmBlocks.push(b)
    }
    batches = []
    for (let i = 0; i < llmBlocks.length; i += BATCH_SIZE) {
      batches.push(llmBlocks.slice(i, i + BATCH_SIZE))
    }
  }

  rebuildBatches(blocks)

  const byId = new Map()
  const buildCurrentSegments = (markPending) =>
    blocks.map((b) => {
      const local = localSegments.get(b.id)
      if (local) return local

      const info = byId.get(b.id)
      if (!info) {
        return markPending
          ? buildPendingSegment(b)
          : {
              startLine: b.startLine,
              endLine: b.endLine,
              parentGroup: b.parentGroup || undefined,
              importance: b.kind === 'major' ? 'normal' : 'trivial',
              title: b.symbol || `区块 ${b.id}`,
              category: 'core',
              ...PALETTE.core,
              note: '',
              why: '',
              keyLines: [],
              pitfalls: [],
            }
      }

      const importance = ['core', 'normal', 'trivial'].includes(info.importance)
        ? info.importance
        : b.kind === 'major'
          ? 'normal'
          : 'trivial'
      const cat =
        importance === 'trivial' ? 'setup' : PALETTE[info.category] ? info.category : 'core'
      const pitfalls = Array.isArray(info.pitfalls)
        ? info.pitfalls.map((p) => String(p).trim()).filter(Boolean).slice(0, 3)
        : []
      const keyLines =
        importance === 'trivial' ? [] : parseKeyLines(info.keyLines, b.startLine, b.endLine)

      return {
        startLine: b.startLine,
        endLine: b.endLine,
        parentGroup: b.parentGroup || undefined,
        importance,
        title: String(info.title || b.symbol || `区块 ${b.id}`),
        category: cat,
        ...PALETTE[cat],
        note: String(info.role || info.note || ''),
        why: importance === 'trivial' ? '' : String(info.why || '').trim(),
        keyLines,
        pitfalls: importance === 'trivial' ? [] : pitfalls,
      }
    })

  onProgress?.({
    type: 'init',
    segments: buildCurrentSegments(true),
    totalBatches: batches.length,
    skippedCount: localSegments.size,
  })

  return enqueueOllamaFileJob(
    async () => {
      const firstCodeUnitId = atoms[0]?.kind === 'import' ? 2 : 1
      const atomicCatalog = buildAtomicCatalogForPass1(lines, atoms)
      const pass1Prompt = buildPass1Prompt(
        relPath,
        prompts?.overview,
        atoms.length,
        firstCodeUnitId,
      )
      const pass1User = `${atomicCatalog}\n\n请用简体中文输出本文件的 summary、flow${atoms.length > 3 ? ' 与 sections 章节合并方案' : ''} JSON。`
      const pass1 = await callOllama({
        baseUrl,
        model,
        prompt: pass1Prompt,
        userContent: pass1User,
        numPredict: 768,
        signal,
      })
      addUsage(
        pass1.inputTokens,
        pass1.cachedInputTokens,
        pass1.outputTokens,
        pass1Prompt.length,
        pass1User.length,
        pass1.rawLen,
      )

      if (Array.isArray(pass1.parsed?.sections) && pass1.parsed.sections.length > 0) {
        rebuildBatches(applySemanticSections(lines, atoms, pass1.parsed.sections))
      }

      const fileOverview = {
        summary: String(pass1.parsed?.summary || ''),
        flow: String(pass1.parsed?.flow || ''),
      }
      onProgress?.({
        type: 'overview',
        summary: fileOverview.summary,
        flow: fileOverview.flow,
        segments: buildCurrentSegments(batches.length > 0),
        totalBatches: batches.length,
      })

      const skeleton = buildSkeletonContext(blocks)

      const pass2System = buildPass2SystemPrompt(relPath, fileOverview, prompts?.block)
      const useFullContext = lines.length <= 600
      const contextPrefix = useFullContext
        ? blocks.map(formatNumberedBlock).join('\n\n')
        : skeleton

      const batchPayloads = batches.map((batch) => {
        const idList = batch.map((b) => b.id).join(', ')
        const batchFocus = useFullContext
          ? ''
          : `\n\n--- 本轮精读的区块源码 ---\n${batch.map(formatNumberedBlock).join('\n\n')}`
        const taskSuffix = `\n\n【本轮任务】仅输出区块 id 为 [${idList}] 的 JSON 讲解。必须精炼简体中文，重点写 why / keyLines / pitfalls，不要复述函数名。`
        return { batch, userContent: contextPrefix + batchFocus + taskSuffix }
      })

      const maxBatchLen = batchPayloads.reduce((m, p) => Math.max(m, p.userContent.length), 0)
      const pass2EstTokens = Math.ceil((pass2System.length + maxBatchLen) / 2.5)
      const pass2NumPredict = 2400
      const fixedPass2NumCtx = Math.min(
        32768,
        Math.max(8192, Math.ceil((pass2EstTokens + pass2NumPredict) / 4096) * 4096),
      )

      for (let bIdx = 0; bIdx < batchPayloads.length; bIdx++) {
        const { batch, userContent } = batchPayloads[bIdx]
        const res = await callOllama({
          baseUrl,
          model,
          prompt: pass2System,
          userContent,
          numPredict: pass2NumPredict,
          fixedNumCtx: fixedPass2NumCtx,
          signal,
        })
        addUsage(
          res.inputTokens,
          res.cachedInputTokens,
          res.outputTokens,
          pass2System.length,
          userContent.length,
          res.rawLen,
        )

        const rawItems = Array.isArray(res.parsed?.blocks)
          ? res.parsed.blocks
          : Array.isArray(res.parsed?.segments)
            ? res.parsed.segments
            : []
        rawItems.forEach((item, idx) => {
          const id = Number(item?.id) || batch[idx]?.id
          if (id) byId.set(id, item)
        })

        onProgress?.({
          type: 'batch',
          batchIndex: bIdx + 1,
          totalBatches: batchPayloads.length,
          segments: buildCurrentSegments(bIdx + 1 < batchPayloads.length),
        })
      }

      const segments = buildCurrentSegments(false)

      return {
        summary: fileOverview.summary,
        flow: fileOverview.flow,
        provider: model,
        elapsedMs: Date.now() - startedAt,
        usage: {
          input: totalInput,
          cachedInput: totalCachedInput,
          output: totalOutput,
          total: totalInput + totalOutput,
          estimated,
        },
        prompt: pass2System,
        analyzedAt: new Date().toISOString(),
        segments,
      }
    },
    {
      signal,
      onQueued: (pos) => onProgress?.({ type: 'queued', position: pos }),
    },
  )
}

export async function askAboutBlockWithOllama({
  relPath,
  fileSummary,
  fileFlow,
  blockTitle,
  startLine,
  endLine,
  code,
  question,
  model,
  askPrompt,
}) {
  const startedAt = Date.now()
  const baseUrl = getOllamaBaseUrl()
  const numbered = code
    .split('\n')
    .map((l, i) => `L${startLine + i}| ${l}`)
    .join('\n')

  const systemPrompt = askPrompt || DEFAULT_PROMPTS.ask

  const userContent = [
    `【文件】${relPath}`,
    fileSummary ? `【文件摘要】${fileSummary}` : '',
    fileFlow ? `【主流程】${fileFlow}` : '',
    blockTitle ? `【当前区块】${blockTitle} (L${startLine}-L${endLine})` : '',
    ``,
    `【代码片段】`,
    numbered,
    ``,
    `【用户追问】${question}`,
  ]
    .filter(Boolean)
    .join('\n')

  let res
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        keep_alive: '15m',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
        options: {
          temperature: 0.2,
          num_ctx: 8192,
          num_predict: 1024,
        },
      }),
    })
  } catch {
    throw new Error(`无法连接本地 Ollama (${baseUrl})，请先确认 Ollama 正在运行`)
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(formatOllamaHttpError(res.status, errText, model))
  }

  const data = await res.json()
  const answer = String(data?.message?.content || '').trim()
  const elapsedMs = Date.now() - startedAt
  const input = Number(data?.prompt_eval_count || 0)
  const output = Number(data?.eval_count || 0)
  const estIn = Math.ceil((systemPrompt.length + userContent.length) / 3.5)
  const estOut = Math.ceil(answer.length / 3.5)
  const usage =
    input > 0 || output > 0
      ? { input, cachedInput: 0, output, total: input + output, estimated: false }
      : { input: estIn, cachedInput: 0, output: estOut, total: estIn + estOut, estimated: true }

  return { answer, elapsedMs, usage, prompt: `${systemPrompt}\n\n${userContent}` }
}
