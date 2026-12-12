export function parseConfigJson(raw: string | undefined) {
  if (!raw) return
  try {
    // Preserve strings (including URLs) while stripping JSONC comments and trailing commas.
    const clean = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, x => x.startsWith('"') ? x : ' ')
    return JSON.parse(clean.replace(/,\s*(?=[}\]])/g, ''))
  } catch { return }
}
