import { matrixKeyFor } from './Keymap'
import { characterFor } from './ProceduralScreen'

export interface KeymapCheck {
  readonly name: string
  readonly pass: boolean
}

/** @param modelled The codes of the keyboard as built, so that a new key cannot go unmapped. */
export function checkKeymap(modelled: readonly string[]): KeymapCheck[] {
  const checks = modelled.map((code) => ({ name: `${code} → ${matrixKeyFor(code)}`, pass: matrixKeyFor(code) !== undefined }))
  // Any string can come as a code. What an object inherits is not a key.
  for (const code of [...Object.getOwnPropertyNames(Object.prototype), '', 'KeyAA', 'Digit10']) {
    const ignored = matrixKeyFor(code) === undefined && characterFor(code, false, false) === undefined
    checks.push({ name: `${JSON.stringify(code)} is ignored`, pass: ignored })
  }
  // The keys of the Expert that no other MSX has.
  for (const [code, key, typed] of [['Cedilla', 'DEAD', 'çÇ'], ['NumpadEqual', 'EQUAL', '==']] as const) {
    const pair = `${characterFor(code, false, false)}${characterFor(code, true, false)}`
    checks.push({ name: `${code} is ${key} and types ${typed}`, pass: matrixKeyFor(code) === key && pair === typed })
  }
  return checks
}
