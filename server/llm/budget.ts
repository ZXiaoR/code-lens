// Conservative estimate, not a tokenizer. Include JSON/schema/template overhead
// separately and retain headroom; never silently slice required source to fit.
export function estimateTokens(text = '') {
  let ascii = 0
  let other = 0
  for (const char of text) char.codePointAt(0)! < 128 ? ascii++ : other++
  return Math.ceil(ascii / 3 + other * 1.5)
}

export class ContextBudgetError extends Error {}

export const DEFAULT_CONTEXT_BUDGET = Object.freeze({ numCtx: 16384, maxOutputTokens: 4096, safetyTokens: 1024 })

/** Group guide requests into a small set of context sizes. The transport
 * still checks the full prompt, output and safety margin before sending. */
export function guideContextSize(inputTokens: number, reserve: number) {
  const rounded = Math.ceil((inputTokens + reserve) / 4096) * 4096
  return Math.max(DEFAULT_CONTEXT_BUDGET.numCtx, Math.min(32768, rounded))
}
