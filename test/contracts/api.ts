import type * as Shared from '../../shared/api.js'
import type { AnalyzeOptions } from '../../server/analysis/types.js'
import type * as UI from '../../web/src/types.js'
import type * as Client from '../../web/src/api/client.js'
import type { FileAnalysisResult } from '../../server/analysis/file-service.js'

// Compile the real producer/client imports. These identities fail if either
// side introduces a separate, wider contract again.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
export type ContractIdentity = [
  Assert<Equal<Shared.FileAnnotation, UI.FileAnnotation>>,
  Assert<Equal<Shared.FileAnnotation, NonNullable<AnalyzeOptions['seed']>>>,
  Assert<Equal<Shared.CodeSegment, UI.CodeSegment>>,
  Assert<Equal<Shared.RepoStaticModule['paths'], UI.RepoAtlasData['modules'][number]['paths']>>,
  Assert<Equal<NonNullable<Shared.RepoAtlasData['groupRoles']>[number]['path'], UI.ArchitectureLevel['groups'][number]['path']>>,
  Assert<Equal<Shared.ArchitectureLevel['groups'][number]['children'], UI.RepoStaticInfo['architectureOverview']>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.fetchAtlas>>, Shared.AtlasResponse>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.clearProjectCache>>, Shared.ApiResponseMap['/api/cache/clear']>>,
  Assert<Equal<Shared.TokenUsage, NonNullable<AnalyzeOptions['seed']>['usage']>>,
  Assert<Equal<Shared.AnalysisEvent, Parameters<NonNullable<AnalyzeOptions['onProgress']>>[0]>>,
  Assert<Equal<Shared.AnalyzeStreamEvent, Client.AnalyzeStreamEvent>>,
  Assert<Equal<FileAnalysisResult, Shared.AnalyzeFileResponse>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.fetchFile>>, Shared.FileResponse>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.analyzeFile>>, Shared.AnalyzeFileResponse>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.askAboutBlock>>, Shared.AskBlockResponse>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.generateAtlas>>, Shared.AtlasResponse>>,
  Assert<Equal<Parameters<typeof Client.generateModuleGuide>[0], Shared.ApiRequestMap['/api/module-guide']>>,
  Assert<Equal<Awaited<ReturnType<typeof Client.generateModuleGuide>>, Shared.ApiResponseMap['/api/module-guide']>>,
  Assert<Equal<Parameters<typeof Client.askAboutBlock>[0], Shared.AskBlockRequest>>,
]

declare const annotation: Shared.FileAnnotation
export const done: Shared.AnalyzeStreamEvent = { type: 'done', cached: false, annotation }
export const queued: Shared.AnalyzeStreamEvent = { type: 'queued', position: 1 }
export const error: Shared.AnalyzeStreamEvent = { type: 'error', error: '失败' }
export const defaults: Shared.AnalyzeFileRequest = { path: 'main.ts' }
export const section: Shared.ApiRequestMap['/api/analyze-stream'] = { path: 'main.ts', mode: 'section', targetStartLine: 12 }

// @ts-expect-error An unknown reading mode cannot be sent by a typed client.
export const invalidMode: Shared.AnalyzeFileRequest = { path: 'main.ts', mode: 'chapter' }
// @ts-expect-error Every successful completion must include its full result.
export const missingResult: Shared.AnalyzeStreamEvent = { type: 'done', cached: false }
// @ts-expect-error Queue positions cannot be silently changed to strings.
export const invalidPosition: Shared.AnalyzeStreamEvent = { type: 'queued', position: '1' }
// @ts-expect-error Progress events use the actual server event names.
export const invalidEvent: Shared.AnalyzeStreamEvent = { type: 'progress', position: 1 }
// @ts-expect-error The old frontend-only partial init shape is no longer a contract.
export const incompleteInit: Shared.AnalyzeStreamEvent = { type: 'init', segments: [], totalBatches: 1 }
// @ts-expect-error Error responses are not valid success responses.
export const wrongResponse: Shared.ApiResponseMap['/api/analyze'] = { error: 'failed' }

// Narrowing must work for every consumer without casts or optional fallbacks.
export function eventText(event: Shared.AnalyzeStreamEvent): string {
  switch (event.type) {
    case 'init': return event.annotation.provider
    case 'queued': return String(event.position)
    case 'summarizing': return event.kind
    case 'batch': return String(event.batchIndex)
    case 'overview': return event.summary
    case 'done': return event.annotation.summary
    case 'error': return event.error
    default: { const unreachable: never = event; return unreachable }
  }
}
