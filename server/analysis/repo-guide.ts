import type { RepoAtlasData, RepoStaticModule } from '../../shared/api.js'
import { atlasPrompt, directoryPrompt, moduleBatches, type ScannedRepoStatic } from './atlas-prompt.js'
import { getOllamaBaseUrl } from '../llm/ollama-client.js'
import { ModelOutputError, requestOllamaJson } from '../llm/ollama-json.js'
import { runModelTask } from '../llm/model-tasks.js'

type Annotation = RepoAtlasData['modules'][number]

function cleanModuleTitle(raw: unknown): string {
  let s = String(raw || '').trim()
  // Strip parenthetical directory suffixes like "Agent 模块（packages/agent）" since the card already shows its paths
  s = s.replace(/\s*[（(][^）)]*\/[^）)]*[）)]?\s*$/, '').trim()
  // Strip any dangling unclosed parenthesis after truncation
  if (s.length > 22) s = s.slice(0, 22).trim()
  s = s.replace(/[（(][^）)]*$/, '').trim()
  return s || String(raw || '').trim().slice(0, 18)
}

function text(value: unknown, limit: number) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function validModules(value: any, batch: RepoStaticModule[]) {
  if (!Array.isArray(value) || value.length !== batch.length) return false
  const remaining = new Set(batch.map(m => m.path))
  return value.every(m => remaining.delete(m?.path) && text(m.name, 22) && text(m.role, 600))
}

function annotate(info: ScannedRepoStatic, fact: RepoStaticModule, value: any): Annotation {
  const identity = { id: fact.path, path: fact.path, paths: fact.paths, keyFiles: fact.keyFiles }
  if (!value) return { ...identity, name: fact.name, role: fact.role, staticFallback: true }

  // Resolve only identifiers supplied to this module, never a path/line invented by the model.
  const sources = info.sourceContext?.filter(s => s.modulePath === fact.path) || []
  let evidence: Annotation['evidence']
  for (const source of sources) {
    const match = source.lines.find(({ id }) => id === value.evidence)
    if (match) evidence = { file: source.file, line: match.line }
  }
  return {
    ...identity, name: cleanModuleTitle(value.name), role: text(value.role, 600),
    input: text(value.input, 300), output: text(value.output, 300),
    ...(evidence && { evidence, entryReason: text(value.entryReason, 200) }),
  }
}

function collaborations(value: unknown, references: ReturnType<typeof atlasPrompt>['references']) {
  const result: NonNullable<RepoAtlasData['collaborations']> = []
  if (Array.isArray(value)) for (const item of value) {
    const edge = references.find(e => e.ref === item?.ref)
    const reason = text(item?.reason, 200)
    if (!edge || !reason || result.some(link => link.from === edge.from && link.to === edge.to)) continue
    result.push({ from: edge.from, to: edge.to, example: edge.example, reason })
    if (result.length === 3) break
  }
  return result
}

/** Reuse text only. Rebuild paths, diagram and jump targets from the current scan. */
export function restoreRepoAtlas(info: ScannedRepoStatic, cached: RepoAtlasData | null): RepoAtlasData | null {
  const facts = info.architectureOverview ? [] : info.coreModules || []
  if (!cached || cached.partial || !cached.tagline.trim() || !validModules(cached.modules, facts)) return null
  const plan = info.architectureOverview ? directoryPrompt(info) : undefined
  let groupRoles: RepoAtlasData['groupRoles']
  if (plan) {
    const saved = cached.groupRoles
    if (!Array.isArray(saved) || saved.length !== plan.groups.length
      || !plan.groups.every((g, i) => saved[i]?.path === g.path && text(saved[i].role, 240))) return null
    groupRoles = plan.groups.map((g, i) => ({ path: g.path, role: text(saved[i].role, 240) }))
  } else if (cached.groupRoles !== undefined) return null
  const modules: Annotation[] = []
  for (const fact of facts) {
    const saved = cached.modules.find(m => m.path === fact.path)!
    const annotation = annotate(info, fact, saved)
    if (saved.evidence) {
      const { file, line } = saved.evidence
      if (!info.sourceContext.some(s => s.modulePath === fact.path && s.file === file
        && s.lines.some(l => l.line === line))) return null
      annotation.evidence = { file, line }
      annotation.entryReason = text(saved.entryReason, 200)
    }
    modules.push(annotation)
  }
  const links: NonNullable<RepoAtlasData['collaborations']> = []
  for (const link of cached.collaborations || []) {
    const edge = info.moduleEdges.find(e => e.from === link?.from && e.to === link?.to)
    const example = edge?.examples.find(e => e.from === link.example?.from && e.to === link.example?.to
      && e.kind === link.example?.kind && e.line === link.example?.line && e.target === link.example?.target)
    if (!edge || !example || !text(link.reason, 200) || links.length >= 3
      || (plan && !plan.references.some(r => r.example === example && r.from === edge.from && r.to === edge.to))) return null
    links.push({ from: edge.from, to: edge.to, example, reason: text(link.reason, 200) })
  }
  return { ...cached, architectureFlow: '', modules, ...(groupRoles && { groupRoles }), collaborations: links,
    diagram: info.staticDiagram ?? null }
}

export async function generateRepoAtlas({ staticInfo: info, model, signal }: {
  staticInfo: ScannedRepoStatic
  model: string
  signal?: AbortSignal
}): Promise<RepoAtlasData> {
  const startedAt = Date.now()
  const baseUrl = getOllamaBaseUrl()
  return runModelTask(async () => {
    const batches = info.architectureOverview ? [] : moduleBatches(info)
    const modules: Annotation[] = []
    const prompts = new Set<string>()
    let input = 0, cachedInput = 0, output = 0
    let tagline = ''
    let links: RepoAtlasData['collaborations'] = []
    let partial = false
    let groupRoles: RepoAtlasData['groupRoles']
    const onUsage = (i: number, c: number, o: number) => { input += i; cachedInput += c; output += o }

    if (info.architectureOverview) {
      signal?.throwIfAborted()
      const { groups, references, ...request } = directoryPrompt(info)
      prompts.add(request.prompt)
      const { parsed } = await requestOllamaJson({
        ...request, baseUrl, model, signal, stage: '仓库导览 · 顶层分组', onUsage,
        numPredict: 2048, maxOutputTokens: 3072,
        validate: value => Boolean(text(value?.tagline, 400)) && value?.groupRoles
          && Object.keys(value.groupRoles).length === groups.length
          && groups.every(g => text(value.groupRoles[g.id], 240)),
        describeInvalid: () => 'tagline 和每个分组编号对应的职责必须为非空字符串，不能增删分组',
      })
      tagline = text(parsed.tagline, 400)
      groupRoles = groups.map(g => ({ path: g.path, role: text(parsed.groupRoles[g.id], 240) }))
      links = collaborations(parsed.collaborations, references)
    }

    async function generate(batch: RepoStaticModule[] | null, overview: boolean, stage: string) {
      signal?.throwIfAborted()
      const { references, ...request } = atlasPrompt(info, batch, overview, modules)
      prompts.add(request.prompt)
      const { parsed } = await requestOllamaJson({
        ...request, baseUrl, model, signal, stage,
        numPredict: batch ? 3072 : 1024, maxOutputTokens: batch ? 4096 : 2048,
        validate: value => (!overview || Boolean(text(value?.tagline, 400)))
          && (!batch || validModules(value?.modules, batch)),
        describeInvalid: value => overview && !text(value?.tagline, 400)
          ? 'tagline 必须为非空字符串' : '本批每个 path 必须原样出现一次，name 和 role 必须为非空字符串',
        onUsage,
      })
      if (batch) {
        for (const fact of batch) modules.push(annotate(info, fact, parsed.modules.find(m => m.path === fact.path)))
      }
      if (overview) {
        tagline = text(parsed.tagline, 400)
        links = collaborations(parsed.collaborations, references)
      }
    }

    for (const [index, batch] of batches.entries()) {
      try {
        await generate(batch, batches.length === 1, `仓库导览 · 模块 ${index + 1}/${batches.length}`)
      } catch (error) {
        // Only exhausted output retries can fall back. Transport and cancellation always propagate.
        if (!(error instanceof ModelOutputError) || batches.length === 1) throw error
        partial = true
        for (const fact of batch) modules.push(annotate(info, fact, null))
      }
    }
    if (batches.length > 1) {
      try {
        await generate(null, true, '仓库导览 · 项目定位')
      } catch (error) {
        if (!(error instanceof ModelOutputError) || modules.every(m => m.staticFallback)) throw error
        partial = true
        tagline = info.summary || info.repoName
      }
    }
    return {
      tagline, architectureFlow: '', collaborations: links, modules,
      ...(groupRoles && { groupRoles }),
      diagram: info.staticDiagram ?? null,
      ...(partial && { partial: true }),
      provider: model, elapsedMs: Date.now() - startedAt, generatedAt: new Date().toISOString(),
      usage: { input, cachedInput, output, total: input + output, estimated: !input && !output },
      prompt: [...prompts].join('\n\n'),
    }
  }, { signal })
}
