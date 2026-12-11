import type { RepoDiagram } from '../../shared/api.js'
import type { scanRepoStatic } from '../code/repo-scan.js'
import { getOllamaBaseUrl } from '../llm/ollama-client.js'
import { requestOllamaJson } from '../llm/ollama-json.js'
import { runModelTask } from '../llm/model-tasks.js'

function cleanNodeLabel(raw) {
  let s = String(raw || '').trim()
  // Strip parenthetical directory suffixes like "Agent 模块（packages/agent）" since sublabel holds the path
  s = s.replace(/\s*[（(][^）)]*\/[^）)]*[）)]?\s*$/, '').trim()
  // Strip any dangling unclosed parenthesis after truncation
  if (s.length > 22) s = s.slice(0, 22).trim()
  s = s.replace(/[（(][^）)]*$/, '').trim()
  return s || String(raw || '').trim().slice(0, 18)
}

function sanitizeDiagram(rawDiagram, fallbackModules): RepoDiagram | null {
  const layers: any[] = []
  const nodeIds = new Set()

  if (Array.isArray(rawDiagram?.layers)) {
    for (const rawLayer of rawDiagram.layers.slice(0, 5)) {
      const layerName = cleanNodeLabel(rawLayer?.name)
      if (!layerName || !Array.isArray(rawLayer?.nodes)) continue
      const nodes: any[] = []
      for (const rawNode of rawLayer.nodes.slice(0, 5)) {
        if (nodeIds.size >= 14) break
        const id = String(rawNode?.id || '').trim()
        const label = cleanNodeLabel(rawNode?.label)
        if (!id || !label || nodeIds.has(id)) continue
        nodeIds.add(id)
        nodes.push({
          id,
          label,
          sublabel: String(rawNode?.sublabel || '').trim().slice(0, 34),
          focal: Boolean(rawNode?.focal),
        })
      }
      if (nodes.length > 0) {
        layers.push({ name: layerName, nodes })
      }
    }
  }

  // Fallback: synthesize a clean 2-3 layer diagram from modules if LLM omitted diagram
  if (layers.length === 0 && fallbackModules.length > 0) {
    const chunk = Math.ceil(fallbackModules.length / 2)
    const topMods = fallbackModules.slice(0, chunk)
    const botMods = fallbackModules.slice(chunk)
    const mkNode = (m, idx, focal) => {
      const id = `m${idx + 1}`
      nodeIds.add(id)
      return {
        id,
        label: cleanNodeLabel(m.name),
        sublabel: m.keyFiles[0] || '',
        focal,
      }
    }
    layers.push({
      name: '核心入口与上层模块',
      nodes: topMods.slice(0, 5).map((m, i) => mkNode(m, i, i === 0)),
    })
    if (botMods.length > 0) {
      layers.push({
        name: '底层服务与基础设施',
        nodes: botMods.slice(0, 5).map((m, i) => mkNode(m, chunk + i, false)),
      })
    }
  }

  // Enforce 1-2 focal accent nodes max (diagram-design rule)
  const allNodes = layers.flatMap((l) => l.nodes)
  let focalCount = 0
  for (const n of allNodes) {
    if (n.focal) {
      focalCount++
      if (focalCount > 2) n.focal = false
    }
  }
  if (focalCount === 0 && allNodes.length > 0) {
    const midIdx = Math.min(allNodes.length - 1, Math.floor(allNodes.length / 2))
    allNodes[midIdx].focal = true
  }

  const edges: any[] = []
  const seenEdges = new Set()
  if (Array.isArray(rawDiagram?.edges)) {
    for (const e of rawDiagram.edges) {
      if (edges.length >= 18) break
      const from = String(e?.from || '').trim()
      const to = String(e?.to || '').trim()
      if (!from || !to || from === to || !nodeIds.has(from) || !nodeIds.has(to)) continue
      const key = `${from}->${to}`
      if (seenEdges.has(key)) continue
      seenEdges.add(key)
      edges.push({
        from,
        to,
        label: String(e?.label || '').trim().slice(0, 12),
        dashed: Boolean(e?.dashed),
      })
    }
  }

  // If no valid edges came back, connect adjacent layers cleanly or map moduleEdges
  if (edges.length === 0 && layers.length >= 2) {
    for (let i = 0; i < layers.length - 1; i++) {
      const src = layers[i].nodes[0]
      for (const dst of layers[i + 1].nodes.slice(0, 3)) {
        if (src && dst && edges.length < 10) {
          edges.push({ from: src.id, to: dst.id, label: '', dashed: false })
        }
      }
    }
  }

  return layers.length > 0 ? { layers, edges } : null
}

export async function generateRepoAtlas({ staticInfo, model, signal }: { staticInfo: ReturnType<typeof scanRepoStatic>; model: string; signal?: AbortSignal }) {
  const startedAt = Date.now()
  const baseUrl = getOllamaBaseUrl()

  const candidatePaths = new Set()
  staticInfo.entrypoints.forEach((e) => candidatePaths.add(e.path))
  staticInfo.topHubs.forEach((h) => candidatePaths.add(h.path))
  staticInfo.modules.forEach((m) => m.sampleFiles.forEach((f) => candidatePaths.add(f)))

  const systemPrompt = [
    `你是一位资深架构师，正在为代码仓库 "${staticInfo.repoName}" 绘制「分层全局架构图」与「推荐精读路线」。`,
    `请根据提供的仓库静态扫描与子包依赖信息，输出 1 个严格合法的简体中文 JSON 对象（不要 markdown 围栏）：`,
    `{`,
    `  "tagline": "1-2 句话讲清这个仓库解决什么问题、整体架构形态",`,
    `  "architectureFlow": "用箭头串起全仓库核心数据/控制流，例如：CLI/Web 入口 -> 核心编排循环 -> 模型与工具适配 -> 存储/状态",`,
    `  "diagram": {`,
    `    "layers": [`,
    `      {`,
    `        "name": "自顶向下的架构层名（如：交互与入口层 / 核心编排层 / 底层模型与工具层）",`,
    `        "nodes": [`,
    `          {`,
    `            "id": "n1",`,
    `            "label": "组件简短名称（中文或核心模块名，≤10字）",`,
    `            "sublabel": "对应目录或包路径（英文如 packages/agent）",`,
    `            "focal": false`,
    `          }`,
    `        ]`,
    `      }`,
    `    ],`,
    `    "edges": [`,
    `      { "from": "n1", "to": "n2", "label": "调用关系（≤6字，如 事件流 / 工具调用，明显则留空）", "dashed": false }`,
    `    ]`,
    `  },`,
    `  "modules": [`,
    `    {`,
    `      "name": "模块名（中文职责 + 目录名）",`,
    `      "role": "一句话说明该模块负责什么、和上下游怎么配合",`,
    `      "keyFiles": ["必须从下方真实文件路径中挑选 1-3 个核心文件"]`,
    `    }`,
    `  ],`,
    `  "readingPath": [`,
    `    {`,
    `      "title": "这一步要弄懂的核心问题（用动作/目标命名）",`,
    `      "path": "必须从下方真实文件路径中选择 1 个文件",`,
    `      "focus": "打开这个文件后重点看哪部分、带着什么问题读"`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `架构图严格规范：`,
    `1. diagram.layers 按调用方向**自顶向下分 2-5 层**（上层调用下层），覆盖仓库全部核心子包/模块（6-14 个节点，每层 1-5 个），把全系统最核心的 **1-2 个中枢节点标为 focal: true**（其余为 false）。`,
    `2. 节点的 label 只写干净的模块名称（严禁在 label 里加括号写目录路径，目录路径统一填在 sublabel 里！）。`,
    `3. diagram.edges 完整画出模块间的核心调用与依赖连线（6-16 条，严禁漏画孤立节点；异步/可选连接设 dashed: true）。`,
    `4. modules 给出 3-8 个架构分区；readingPath 给出 5-8 步精读路线。所有 keyFiles 和 readingPath[].path 必须原样取自下方【可选真实文件路径】，严禁编造！`,
    `5. 全程使用简体中文（sublabel 与代码路径保留英文原名），直击要害，不要套话。`,
  ].join('\n')

  const subPkgLines = (staticInfo.subPackages || []).map((sp) => {
    const depStr = sp.internalDeps.length ? ` -> 依赖内部包: ${sp.internalDeps.join(', ')}` : ''
    const descStr = sp.description ? ` (${sp.description})` : ''
    return `- ${sp.dir} [${sp.pkgName}]${descStr}${depStr}`
  })

  const userContent = [
    `【仓库名】${staticInfo.repoName}（共 ${staticInfo.totalCodeFiles} 个源码文件，技术栈：${staticInfo.stack.join(', ') || '未知'}）`,
    staticInfo.readmeExcerpt ? `\n【README 节选】\n${staticInfo.readmeExcerpt}` : '',
    subPkgLines.length ? `\n【Monorepo 子包与内部依赖关系】\n${subPkgLines.join('\n')}` : '',
    `\n【模块目录统计】`,
    ...staticInfo.modules.map(
      (m) => `- ${m.name}/ (${m.codeCount} 源码文件): ${m.sampleFiles.join(', ')}`,
    ),
    staticInfo.entrypoints.length
      ? `\n【静态识别的入口文件】\n${staticInfo.entrypoints.map((e) => `- ${e.path}`).join('\n')}`
      : '',
    staticInfo.topHubs.length
      ? `\n【被引用最多的核心枢纽文件】\n${staticInfo.topHubs.map((h) => `- ${h.path} (被引用 ${h.inboundCount} 次)`).join('\n')}`
      : '',
    staticInfo.moduleEdges.length
      ? `\n【跨模块依赖流向】\n${staticInfo.moduleEdges.map((e) => `- ${e.from} -> ${e.to} (${e.count})`).join('\n')}`
      : '',
    `\n【可选真实文件路径】\n${Array.from(candidatePaths).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n')

  return runModelTask(async () => {
    let input = 0, output = 0, cachedInput = 0
    const { parsed } = await requestOllamaJson({ baseUrl, model, signal, prompt: systemPrompt, userContent,
      fixedNumCtx: 12288, numPredict: 3072, maxOutputTokens: 4096, stage: '仓库导览',
      validate: (value) => typeof value?.tagline === 'string' && Boolean(value.tagline.trim()) &&
        typeof value.architectureFlow === 'string' && Array.isArray(value.modules) && Array.isArray(value.readingPath),
      onUsage: (i, c, o) => { input += i; cachedInput += c; output += o },
    })
    const validFiles = staticInfo.allFileSet

    const modules = Array.isArray(parsed.modules)
      ? parsed.modules.slice(0, 6).map((m) => ({
          name: String(m?.name || '').trim(),
          role: String(m?.role || '').trim(),
          keyFiles: Array.isArray(m?.keyFiles)
            ? m.keyFiles.map((f) => String(f).trim()).filter((f) => validFiles.has(f)).slice(0, 4)
            : [],
        })).filter((m) => m.name)
      : []

    const readingPath = Array.isArray(parsed.readingPath)
      ? parsed.readingPath
          .map((step) => ({
            title: String(step?.title || '').trim(),
            path: String(step?.path || '').trim(),
            focus: String(step?.focus || '').trim(),
          }))
          .filter((s) => s.path && validFiles.has(s.path))
          .slice(0, 8)
      : []

    const usage = {
      input,
      cachedInput,
      output,
      total: input + output,
      estimated: input === 0 && output === 0,
    }

    const diagram = sanitizeDiagram(parsed.diagram, modules)

    return {
      tagline: String(parsed.tagline || '').trim(),
      architectureFlow: String(parsed.architectureFlow || '').trim(),
      diagram,
      modules,
      readingPath,
      provider: model,
      elapsedMs: Date.now() - startedAt,
      usage,
      generatedAt: new Date().toISOString(),
      prompt: systemPrompt,
    }
  }, { signal })
}
