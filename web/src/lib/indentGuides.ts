interface FileIndentGuides {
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

function detectIndentUnit(lines: string[]): number {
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
  let prev = 0
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] >= 0) prev = raw[i]
    levels[i] = prev
  }
  let next = 0
  for (let i = raw.length - 1; i >= 0; i--) {
    if (raw[i] >= 0) next = raw[i]
    else if (next < levels[i]) levels[i] = next
  }

  return { unit, levels }
}
