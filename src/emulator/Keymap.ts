/**
 * `KeyboardEvent.code`, plus `Cedilla` for the Expert's Ç, to the key of the MSX matrix, by the
 * name `processMSXKey()` of the pinned WebMSX has for it.
 */
const MATRIX_KEYS = new Map([
  ['Minus', 'MINUS'],
  ['Equal', 'EQUAL'],
  ['Backslash', 'BACKSLASH'],
  ['IntlBackslash', 'BACKSLASH'],
  ['BracketLeft', 'OPEN_BRACKET'],
  ['BracketRight', 'CLOSE_BRACKET'],
  ['Semicolon', 'SEMICOLON'],
  ['Quote', 'QUOTE'],
  ['Cedilla', 'DEAD'], // WebMSX's Brazilian keyboard: `en_BR.DEAD` includes `VK_BR_CEDILLA`
  ['Backquote', 'BACKQUOTE'],
  ['Comma', 'COMMA'],
  ['Period', 'PERIOD'],
  ['Slash', 'SLASH'],
  ['IntlRo', 'SLASH'],
  ['ShiftLeft', 'SHIFT'],
  ['ShiftRight', 'SHIFT'],
  ['ControlLeft', 'CONTROL'],
  ['ControlRight', 'CONTROL'],
  ['CapsLock', 'CAPSLOCK'],
  ['AltLeft', 'GRAPH'],
  ['AltRight', 'CODE'],
  ['Lang1', 'CODE'],
  ['Lang2', 'GRAPH'],
  ['F1', 'F1'],
  ['F2', 'F2'],
  ['F3', 'F3'],
  ['F4', 'F4'],
  ['F5', 'F5'],
  ['Escape', 'ESCAPE'],
  ['Tab', 'TAB'],
  ['Pause', 'STOP'],
  ['Backspace', 'BACKSPACE'],
  ['Insert', 'INSERT'],
  ['Delete', 'DELETE'],
  ['Home', 'HOME'],
  ['End', 'SELECT'],
  ['PageUp', 'SELECT'],
  ['Enter', 'ENTER'],
  ['NumpadEnter', 'ENTER'],
  ['Space', 'SPACE'],
  ['ArrowLeft', 'LEFT'],
  ['ArrowUp', 'UP'],
  ['ArrowDown', 'DOWN'],
  ['ArrowRight', 'RIGHT'],
  ['NumpadMultiply', 'NUM_MULTIPLY'],
  ['NumpadAdd', 'NUM_PLUS'],
  ['NumpadDivide', 'NUM_DIVIDE'],
  ['NumpadSubtract', 'NUM_MINUS'],
  ['NumpadDecimal', 'NUM_PERIOD'],
  ['NumpadComma', 'NUM_COMMA'],
  ['NumpadEqual', 'EQUAL'], // the international matrix has a single =
])
for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') MATRIX_KEYS.set(`Key${letter}`, letter)
for (const digit of '0123456789') {
  MATRIX_KEYS.set(`Digit${digit}`, `D${digit}`)
  MATRIX_KEYS.set(`Numpad${digit}`, `NUM_${digit}`)
}

/** `undefined` for a key the MSX does not have. Both screens ask here, so both answer the same keys. */
export const matrixKeyFor = (code: string): string | undefined => MATRIX_KEYS.get(code)
