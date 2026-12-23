/** Expressions of the BASIC prompt. Whatever this cannot read is a `SyntaxError`. */

export type BasicValue = string | number

/** The longest string of MSX BASIC. */
const MAX_STRING = 255

const TOKEN = /"[^"]*"|\d[\d.]*|[A-Za-z][A-Za-z0-9$]*|[^ \t]/g

function number(value: BasicValue): number {
  if (typeof value === 'string') throw new SyntaxError('Expected a number')
  return value
}

/** Literals, variables, `+ - * /` and parentheses. `+` also joins two strings. */
export function evaluate(source: string, variables: ReadonlyMap<string, BasicValue>): BasicValue {
  const tokens = source.match(TOKEN) ?? []
  let next = 0

  const factor = (): BasicValue => {
    const token = tokens[next++] ?? ''
    if (token === '-') return -number(factor())
    if (token === '(') {
      const value = sum()
      if (tokens[next++] !== ')') throw new SyntaxError('Expected )')
      return value
    }
    if (/^"./.test(token)) return token.slice(1, -1)
    if (/^\d/.test(token)) return Number.parseFloat(token)
    if (!/^[A-Za-z]/.test(token)) throw new SyntaxError(`Unexpected ${token}`)
    // As in MSX BASIC, a variable nobody set is 0, or an empty string.
    const name = token.toUpperCase()
    return variables.get(name) ?? (name.endsWith('$') ? '' : 0)
  }

  const product = (): BasicValue => {
    let left = factor()
    while (tokens[next] === '*' || tokens[next] === '/') {
      const divides = tokens[next++] === '/'
      const right = number(factor())
      if (divides && right === 0) throw new SyntaxError('Division by zero')
      left = divides ? number(left) / right : number(left) * right
    }
    return left
  }

  const sum = (): BasicValue => {
    let left = product()
    while (tokens[next] === '+' || tokens[next] === '-') {
      const subtracts = tokens[next++] === '-'
      const right = product()
      if (subtracts) left = number(left) - number(right)
      else if (typeof left === 'string' && typeof right === 'string') left += right
      else left = number(left) + number(right)
      if (String(left).length > MAX_STRING) throw new SyntaxError('String too long')
    }
    return left
  }

  const value = sum()
  if (next < tokens.length) throw new SyntaxError(`Unexpected ${tokens[next]}`)
  return value
}

/** A number prints with room for its sign before it, and a space after it. */
export function format(value: BasicValue): string {
  if (typeof value === 'string') return value
  const digits = Number.isInteger(value) ? value.toFixed(0) : String(Number(value.toPrecision(9)))
  return `${value < 0 ? '' : ' '}${digits} `
}
