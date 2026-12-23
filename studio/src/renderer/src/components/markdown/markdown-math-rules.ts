// Ported from upstream orca `src/shared/markdown/markdown-math-rules.ts`.

const isDigit = (code: number): boolean => code >= 48 && code <= 57
const isAsciiLetter = (code: number): boolean => (code | 32) >= 97 && (code | 32) <= 122

/** TeX delimiter whitespace: ASCII space, tab and line endings; end of text counts too. */
export function isMathDelimiterSpace(char: string | undefined): boolean {
  return char === undefined || /^[ \t\r\n]$/.test(char)
}

/**
 * A `$` before whitespace, or a price suffix after a digit (`100$,`), does not open math.
 * Opening brackets, `_` and a TeX command's `\` after the digit still start math (`2$(x)$`, `3$\pi$`).
 */
export function rejectsSingleDollarOpen(
  previous: string | undefined,
  next: string | undefined
): boolean {
  return (
    isMathDelimiterSpace(next) ||
    (next !== undefined &&
      isDigit(previous?.charCodeAt(0) ?? -1) &&
      /\p{P}/u.test(next) &&
      !'([{_\\'.includes(next))
  )
}

/**
 * Shell variables, prices and route params (`users.$id`, `routes/$slug`, `($locale)`) stay literal:
 * math rarely ends in `./(` right before a name, so a closer there is a path.
 */
export function rejectsSingleDollarClose(
  previous: string | undefined,
  next: string | undefined
): boolean {
  const code = next?.charCodeAt(0) ?? -1
  return (
    isMathDelimiterSpace(previous) ||
    isDigit(code) ||
    (previous !== undefined && './('.includes(previous) && (isAsciiLetter(code) || next === '_'))
  )
}

function isFinishedExpression(body: string): boolean {
  if (
    !/[\p{L}\p{M}\p{N}\p{Pe}!%|°…∞.]$/u.test(body) ||
    body.replace(/\\[\s\S]/g, '').includes('%')
  ) {
    return false
  }
  let depth = 0
  for (const [bracket] of body.matchAll(/[\p{Ps}\p{Pe}]/gu)) {
    depth += /\p{Ps}/u.test(bracket) ? 1 : -1
    if (depth < 0) {
      return false
    }
  }
  return depth === 0
}

/** Takes a `$` body one character at a time; returns true once it starts with an amount and has 3+ bare letters. */
export function dollarAmountWordScanner(): (char: string) => boolean {
  let lead: 'start' | 'number' | 'amount' | 'notAmount' = 'start'
  let braces = 0
  let command: 'none' | 'escape' | 'name' = 'none'
  let letters = 0
  return (char) => {
    const code = char.charCodeAt(0)
    if (lead !== 'amount') {
      if (lead === 'start') {
        lead = isDigit(code) ? 'number' : 'notAmount'
      } else if (lead === 'number' && !isDigit(code) && char !== '.' && char !== ',') {
        lead = isMathDelimiterSpace(char) || '!):;?'.includes(char) ? 'amount' : 'notAmount'
      }
      return false
    }
    if (command === 'escape') {
      command = isAsciiLetter(code) ? 'name' : 'none'
      return false
    }
    if (command === 'name') {
      if (isAsciiLetter(code)) {
        return false
      }
      command = 'none'
    }
    if (char === '\\') {
      command = 'escape'
    } else if (char === '{') {
      braces++
    } else if (char === '}' && braces > 0) {
      braces--
    } else if (braces === 0 && (isAsciiLetter(code) || (code > 127 && /\p{L}/u.test(char)))) {
      letters++
      return letters >= 3
    }
    letters = 0
    return false
  }
}

/** A number ending at a space or `!):;?` is a price when a bare word follows (`$5 for`) or it is incomplete (`5 (`). */
export function isDollarAmount(body: string): boolean {
  if (!/^[0-9][0-9.,]*[ \t\r\n!):;?]/.test(body)) {
    return false
  }
  const hasBareWord = dollarAmountWordScanner()
  for (const char of body) {
    if (hasBareWord(char)) {
      return true
    }
  }
  return !/\\[a-zA-Z]|[\^_]/.test(body) && !isFinishedExpression(body)
}
