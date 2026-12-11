const REGEX_PRECEDING_CHARS = new Set([
  '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '~', '^', '%', '<', '>',
])

function canStartRegex(line, slashIdx) {
  let k = slashIdx - 1
  while (k >= 0 && (line[k] === ' ' || line[k] === '\t')) k--
  if (k < 0) return true
  if (REGEX_PRECEDING_CHARS.has(line[k])) return true
  const before = line.slice(0, k + 1)
  return /\b(?:return|case|throw|typeof|void|delete|in|of|yield|await)$/.test(before)
}

function skipRegexLiteral(line, slashIdx) {
  let i = slashIdx + 1
  let inCharClass = false
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') inCharClass = true
    else if (ch === ']') inCharClass = false
    else if (ch === '/' && !inCharClass) {
      i++
      while (i < line.length && /[a-z]/i.test(line[i])) i++
      return i
    }
    i++
  }
  return -1
}

export function createDelimiterScanner() {
  let mode = 'code' // 'code' | 'block_comment' | 'backtick' | 'py_d3' | 'py_s3'
  const tplExprStack: number[] = []

  return function scanLine(line: string) {
    const startedInMultiline = mode !== 'code'
    let braceDelta = 0
    let parenDelta = 0
    let inSingle = false
    let inDouble = false

    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      const next = line[i + 1]
      const next2 = line[i + 2]

      if (mode === 'block_comment') {
        if (ch === '*' && next === '/') {
          mode = 'code'
          i++
        }
        continue
      }

      if (mode === 'py_d3') {
        if (ch === '\\') { i++; continue }
        if (ch === '"' && next === '"' && next2 === '"') {
          mode = 'code'
          i += 2
        }
        continue
      }

      if (mode === 'py_s3') {
        if (ch === '\\') { i++; continue }
        if (ch === "'" && next === "'" && next2 === "'") {
          mode = 'code'
          i += 2
        }
        continue
      }

      if (mode === 'backtick') {
        if (ch === '\\') { i++; continue }
        if (ch === '$' && next === '{') {
          tplExprStack.push(0)
          mode = 'code'
          i++
          continue
        }
        if (ch === '`') {
          mode = 'code'
        }
        continue
      }

      if (inSingle) {
        if (ch === '\\') i++
        else if (ch === "'") inSingle = false
        continue
      }
      if (inDouble) {
        if (ch === '\\') i++
        else if (ch === '"') inDouble = false
        continue
      }

      if (ch === '/' && next === '/') break
      if (ch === '#') break
      if (ch === '/' && next === '*') {
        mode = 'block_comment'
        i++
        continue
      }
      if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(line, i)) {
        const afterRe = skipRegexLiteral(line, i)
        if (afterRe !== -1) {
          i = afterRe - 1
          continue
        }
      }
      if (ch === '"' && next === '"' && next2 === '"') {
        mode = 'py_d3'
        i += 2
        continue
      }
      if (ch === "'" && next === "'" && next2 === "'") {
        mode = 'py_s3'
        i += 2
        continue
      }
      if (ch === "'") { inSingle = true; continue }
      if (ch === '"') { inDouble = true; continue }
      if (ch === '`') { mode = 'backtick'; continue }

      if (ch === '{') {
        if (tplExprStack.length > 0) tplExprStack[tplExprStack.length - 1]++
        braceDelta++
      } else if (ch === '}') {
        if (tplExprStack.length > 0 && tplExprStack[tplExprStack.length - 1] === 0) {
          tplExprStack.pop()
          mode = 'backtick'
        } else {
          if (tplExprStack.length > 0) tplExprStack[tplExprStack.length - 1]--
          braceDelta--
        }
      } else if (ch === '(') {
        parenDelta++
      } else if (ch === ')') {
        parenDelta--
      }
    }

    return { braceDelta, parenDelta, startedInMultiline }
  }
}
