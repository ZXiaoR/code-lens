export interface FileIndentGuides {
  unit: number
  levels: number[]
}

function countLeadingColumns(line: string, tabSize: number): number {
  let cols = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === ' ') cols += 1
    else if (ch === '\t') cols += tabSize
    else break
  }
  return cols
}

export function detectIndentUnit(lines: string[]): number {
  let mod2Only = 0
  let mod4 = 0
  for (const line of lines) {
    if (!line.trim()) continue
    if (line.startsWith('\t')) return 4
    let spaces = 0
    while (spaces < line.length && line[spaces] === ' ') spaces++
    if (spaces === 0) continue
    if (spaces % 4 === 0) mod4++
    else if (spaces % 2 === 0) mod2Only++
  }
  if (mod2Only > 0 && mod2Only >= mod4 * 0.25) return 2
  if (mod4 > 0) return 4
  return 2
}

export function computeFileIndentGuides(lines: string[]): FileIndentGuides {
  const unit = detectIndentUnit(lines)
  const raw = lines.map((line) => {
    if (!line.trim()) return -1
    const cols = countLeadingColumns(line, unit)
    return Math.floor(cols / unit)
  })

  // Fill blank lines with the minimum of surrounding non-empty indent levels
  // so vertical guide lines stay continuous inside blocks without leaking outside.
  const levels = new Array<number>(lines.length).fill(0)
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] >= 0) {
      levels[i] = raw[i]
      continue
    }
    let prev = 0
    for (let p = i - 1; p >= 0; p--) {
      if (raw[p] >= 0) {
        prev = raw[p]
        break
      }
    }
    let next = 0
    for (let n = i + 1; n < raw.length; n++) {
      if (raw[n] >= 0) {
        next = raw[n]
        break
      }
    }
    levels[i] = Math.min(prev, next)
  }

  return { unit, levels }
}
