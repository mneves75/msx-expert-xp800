import { Color, DataTexture, LinearFilter, SRGBColorSpace } from 'three'
import { evaluate, format, type BasicValue } from './Basic'
import { matrixKeyFor } from './Keymap'
import type { ScreenSource, Slot } from './ScreenSource'

/**
 * The internal screen: what the tube shows with both cartridge slots empty, or when WebMSX cannot
 * run. It draws only what a TMS9918 could, 256×192 in 15 colours and 8×8 cells: the boot screen, a
 * BASIC prompt that takes typing and, after 45 idle seconds, a demo. It needs no network, and its
 * font was drawn for this project in the style of the MSX's.
 */

/**
 * The TMS9918's palette, from the colour table of the *TMS9918A/TMS9928A/TMS9929A Video Display
 * Processors Data Manual* (Texas Instruments, 1982): the values openMSX and the MSX Red Book use.
 */
const PALETTE = [
  0x000000, // 0 transparent, over a black border
  0x000000, // 1 black
  0x21c842, // 2 medium green
  0x5edc78, // 3 light green
  0x5455ed, // 4 dark blue
  0x7d76fc, // 5 light blue
  0xd4524d, // 6 dark red
  0x42ebf5, // 7 cyan
  0xfc5554, // 8 medium red
  0xff7978, // 9 light red
  0xd4c154, // 10 dark yellow
  0xe6ce80, // 11 light yellow
  0x21b03b, // 12 dark green
  0xc95bba, // 13 magenta
  0xcccccc, // 14 grey
  0xffffff, // 15 white
]
const BLACK = 1
const GREEN = 2
const LIGHT_GREEN = 3
const DARK_BLUE = 4
const LIGHT_BLUE = 5
const CYAN = 7
const RED = 8
const LIGHT_YELLOW = 11
const DARK_GREEN = 12
const GREY = 14
const WHITE = 15

/** The palette as the pixels of a canvas, in the byte order of every machine that runs WebGL. */
const PIXELS = Uint32Array.from(PALETTE, (hex) => 0xff000000 | ((hex & 0xff) << 16) | (hex & 0xff00) | (hex >> 16))
const LIGHTS = PALETTE.map((hex) => new Color(hex))

/** 8 bytes a glyph, one a row, its left column in the high bit: 0x20 to 0x7F, then {@link EXTRA_GLYPHS}. */
const FONT = Uint8Array.from(
  (
    '0000000000000000202020202000200050505000000000005050f850f8505000' +
    '2078a07028f02000c4c810204c8c00006090a040a89068002020400000000000' +
    '102040404020100040201010102040000020a870a8200000002020f820200000' +
    '0000000000302040000000f80000000000000000003030000408102040800000' +
    '708898a8c88870002060202020207000708808102040f800f810201008887000' +
    '10305090f8101000f880f00808887000304080f088887000f808102040404000' +
    '7088887088887000708888780810600000303000303000000030300030204000' +
    '10204080402010000000f800f800000040201008102040007088081020002000' +
    '7088b8a8b880700020508888f8888800f08888f08888f0007088808080887000' +
    'e09088888890e000f88080e08080f800f88080e080808000708880b088887000' +
    '888888f888888800702020202020700008080808888870008890a0c0a0908800' +
    '808080808080f80088d8a8a8888888008888c8a8988888007088888888887000' +
    'f08888f08080800070888888a8906800f08888f0a09088007088807008887000' +
    'f82020202020200088888888888870008888888888502000888888a8a8d88800' +
    '88885020508888008888502020202000f80810204080f8007040404040407000' +
    '80402010080400007010101010107000205088000000000000000000000000fc' +
    '402010000000000000007008788878008080f0888888f0000000788080807800' +
    '080878888888780000007088f8807000304840e0404040000078888878087000' +
    '8080f0888888880020006020202070001000301010906000808090a0c0a09000' +
    '60202020202070000000d0a8a88888000000f088888888000000708888887000' +
    '00f08888f080800000788888780808000000b0c880808000000078807008f000' +
    '4040e040404830000000888888986800000088888850200000008888a8a85000' +
    '000088502050880000888888780870000000f8102040f8001820204020201800' +
    '202020002020200060101008101060006498000000000000fcfcfcfcfcfcfcfc' +
    '70888080887020600000788080782060002040f840200000002070a820200000' +
    '1020700878887800402070087888780020507008788878006498700878887800' +
    '10207088f880700020507088f880700010206020202070001020708888887000' +
    '2050708888887000649870888888700010208888889868001820508888f88888' +
    '18f88080e08080f8187020202020207018708888888888701888888888888870' +
    '7820508888f888887870888888888870' +
    '0000000030300000'
  ).match(/../g)!,
  (byte) => Number.parseInt(byte, 16),
)
const EXTRA_GLYPHS = 'Çç←↑áàâãéêíóôõúÁÉÍÓÚÃÕ·'
const CURSOR_GLYPH = 0x7f - 0x20

/** The character's place in {@link FONT}. One it does not have is a space. */
function glyphOf(char: string): number {
  const index = char.charCodeAt(0) - 0x20
  if (index >= 0 && index < 0x60) return index
  const extra = EXTRA_GLYPHS.indexOf(char)
  return extra < 0 ? 0 : 0x60 + extra
}

/** What each key types, alone and with SHIFT. */
const CHARACTERS = new Map([
  ['Space', '  '],
  ['Minus', '-_'],
  ['Equal', '=+'],
  ['BracketLeft', '[{'],
  ['BracketRight', ']}'],
  ['Backslash', '\\|'],
  ['IntlBackslash', '\\|'],
  ['Semicolon', ';:'],
  ['Quote', '\'"'],
  ['Backquote', '~^'],
  ['Comma', ',<'],
  ['Period', '.>'],
  ['Slash', '/?'],
  ['IntlRo', '/?'],
  ['Cedilla', 'çÇ'],
  ['NumpadDecimal', '..'],
  ['NumpadAdd', '++'],
  ['NumpadSubtract', '--'],
  ['NumpadMultiply', '**'],
  ['NumpadDivide', '//'],
  ['NumpadEqual', '=='],
])
for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') CHARACTERS.set(`Key${letter}`, letter.toLowerCase() + letter)
for (const [digit, shifted] of Object.entries(')!@#$%^&*(')) {
  CHARACTERS.set(`Digit${digit}`, digit + shifted)
  CHARACTERS.set(`Numpad${digit}`, digit + digit)
}

/** What the function keys type, as BASIC programs them. */
const FUNCTION_KEYS = new Map([
  ['F1', 'color '],
  ['F2', 'auto '],
  ['F3', 'goto '],
  ['F4', 'list '],
  ['F5', 'run'],
  ['Tab', '    '],
])

function characterFor(code: string, shift: boolean, caps: boolean): string | undefined {
  const pair = CHARACTERS.get(code)
  if (pair === undefined) return undefined
  // CAPS turns only the letters around, and SHIFT turns them back.
  const isLetter = pair[0]!.toUpperCase() === pair[1]
  return pair[Number(isLetter ? caps !== shift : shift)]
}

// The picture is 256×192, in a 272×240 canvas so that it keeps a border.
const WIDTH = 256
const HEIGHT = 192
const CANVAS_WIDTH = 272
const CANVAS_HEIGHT = 240
const BORDER_X = (CANVAS_WIDTH - WIDTH) / 2
const BORDER_Y = (CANVAS_HEIGHT - HEIGHT) / 2
const COLS = 32
const CELLS = COLS * 24
/** The longest line BASIC takes. */
const MAX_INPUT = COLS * 2 - 1

export class ProceduralScreen implements ScreenSource {
  // The signal carries the border too. Leaving it out would squeeze 240 lines into 192.
  readonly width = CANVAS_WIDTH
  readonly height = CANVAS_HEIGHT
  readonly texture
  /** Taken from the frame itself: reading the canvas back would wait for the whole GPU queue. */
  readonly frameAverage = new Color(0)

  private readonly pixels: Uint32Array
  /** The frame, in palette indices. */
  private readonly frame = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT)

  mode: 'off' | 'splash' | 'basic' | 'attract' = 'off'
  private modeTime = 0
  private idleTime = 0
  private clock = 0
  private cursorVisible = true
  /** The BASIC screen has changed since it was drawn. The other modes move all the time. */
  private dirty = false

  // The text screen: a glyph and its colour in each cell, over one background.
  private readonly cells = new Uint8Array(CELLS)
  private readonly inks = new Uint8Array(CELLS)
  private cursor = 0
  private ink = WHITE
  private paper = DARK_BLUE

  /** SHIFT and CONTROL keys held down. Either of a pair will do. */
  private readonly modifiers = new Set<string>()
  private caps = true
  private inputLine = ''
  private readonly program = new Map<number, string>()
  private readonly variables = new Map<string, BasicValue>()

  /** @param cartridges What is in the slots, read at every boot. */
  constructor(private readonly cartridges: ReadonlyMap<Slot, string>) {
    const rgba = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT * 4)
    this.pixels = new Uint32Array(rgba.buffer)
    const texture = new DataTexture(rgba, CANVAS_WIDTH, CANVAS_HEIGHT)
    texture.name = 'msx-tela-procedural'
    texture.colorSpace = SRGBColorSpace
    texture.minFilter = texture.magFilter = LinearFilter
    texture.flipY = true
    texture.generateMipmaps = false
    this.texture = texture
    this.present()
  }

  /** Power on or reset: either way the machine loses its RAM. */
  boot(): void {
    this.program.clear()
    this.variables.clear()
    this.inputLine = ''
    this.enter('splash')
  }

  stop(): void {
    // Their keyup never arrives with the machine off.
    this.modifiers.clear()
    this.mode = 'off'
    this.present()
  }

  update(dt: number): void {
    if (this.mode === 'off') return
    this.clock += dt
    this.modeTime += dt
    this.idleTime += dt
    if (this.mode === 'splash' && this.modeTime > 2.2) this.startBasic()
    else if (this.mode === 'basic' && this.idleTime > 45) this.enter('attract')

    const cursorVisible = Math.floor(this.clock / 0.3) % 2 === 0
    if (cursorVisible !== this.cursorVisible) this.dirty = true
    this.cursorVisible = cursorVisible
    if (this.dirty || this.mode !== 'basic') this.present()
  }

  /** `code` is a key's place on the keyboard, whether the visitor's or the 3D one. */
  sendKey(code: string, down: boolean): void {
    if (this.mode === 'off' || matrixKeyFor(code) === undefined) return
    if (/^(Shift|Control)/.test(code)) {
      if (down) this.modifiers.add(code)
      else this.modifiers.delete(code)
      return
    }
    if (!down) return
    this.idleTime = 0
    if (code === 'CapsLock') this.caps = !this.caps
    else if (this.mode === 'attract') this.enter('basic')
    else if (this.mode === 'basic') this.typeKey(code)
  }

  private get shift(): boolean {
    return this.modifiers.has('ShiftLeft') || this.modifiers.has('ShiftRight')
  }

  private get control(): boolean {
    return this.modifiers.has('ControlLeft') || this.modifiers.has('ControlRight')
  }

  private enter(mode: 'splash' | 'basic' | 'attract'): void {
    this.mode = mode
    this.modeTime = 0
    this.idleTime = 0
    this.dirty = true
  }

  // ── Drawing ────────────────────────────────────────────────────────────────

  private present(): void {
    const { frame, frameAverage } = this
    frame.fill(this.mode === 'basic' ? this.paper : BLACK)
    if (this.mode === 'splash') this.drawSplash(this.modeTime)
    else if (this.mode === 'basic') this.drawText()
    else if (this.mode === 'attract') this.drawDemo(this.modeTime)
    this.dirty = false

    const { pixels } = this
    for (let i = 0, n = frame.length; i < n; i++) pixels[i] = PIXELS[frame[i]!]!
    this.texture.needsUpdate = true

    frameAverage.setRGB(0, 0, 0)
    for (let y = 0; y < 6; y++) {
      const row = Math.floor(((y + 0.5) * CANVAS_HEIGHT) / 6) * CANVAS_WIDTH
      for (let x = 0; x < 6; x++) {
        frameAverage.add(LIGHTS[frame[row + Math.floor(((x + 0.5) * CANVAS_WIDTH) / 6)]!]!)
      }
    }
    frameAverage.multiplyScalar(1 / 36)
  }

  /** A rectangle of the picture. Only the border's own colour reaches the border. */
  private rect(x: number, y: number, width: number, height: number, colour: number): void {
    const left = Math.max(0, Math.round(x))
    const right = Math.min(WIDTH, Math.round(x + width))
    const bottom = Math.min(HEIGHT, Math.round(y + height))
    if (right <= left) return
    for (let row = Math.max(0, Math.round(y)); row < bottom; row++) {
      const start = (row + BORDER_Y) * CANVAS_WIDTH + BORDER_X
      this.frame.fill(colour, start + left, start + right)
    }
  }

  private glyph(x: number, y: number, glyph: number, colour: number, scale = 1): void {
    for (let row = 0; row < 8; row++) {
      const bits = FONT[glyph * 8 + row]!
      for (let col = 0; col < 8; col++) {
        if (bits & (0x80 >> col)) this.rect(x + col * scale, y + row * scale, scale, scale, colour)
      }
    }
  }

  private text(x: number, y: number, text: string, colour: number, scale = 1): void {
    for (const [i, char] of [...text].entries()) this.glyph(x + i * 8 * scale, y, glyphOf(char), colour, scale)
  }

  /** The machine's name, before BASIC takes over. A VDP cannot fade: each part appears at once. */
  private drawSplash(t: number): void {
    if (t > 0.15) this.text(32, 44, 'GRADIENTE', WHITE, 2)
    if (t > 0.45) {
      this.rect(32, 66, 152, 2, CYAN)
      this.rect(32, 69, 96, 1, DARK_BLUE)
    }
    if (t > 0.65) this.text(32, 78, 'EXPERT XP-800', CYAN)
    if (t > 0.85) {
      this.text(32, 96, 'PERSONAL COMPUTER', GREY)
      this.text(32, 108, 'INDÚSTRIA BRASILEIRA', GREY)
    }
    if (t > 1.05) {
      this.rect(196, 40, 32, 14, RED)
      this.text(200, 43, 'MSX', WHITE)
    }
    if (t > 1.3) {
      for (let colour = 1; colour < 16; colour++) this.rect(22 + colour * 10, 140, 9, 8, colour)
      this.text(32, 156, '64K RAM  16K VRAM', GREY)
    }
  }

  private drawText(): void {
    this.cells.forEach((glyph, i) => {
      if (glyph) this.glyph((i % COLS) * 8, Math.floor(i / COLS) * 8, glyph, this.inks[i]!)
    })
    if (this.cursorVisible) {
      this.glyph((this.cursor % COLS) * 8, Math.floor(this.cursor / COLS) * 8, CURSOR_GLYPH, this.ink)
    }
  }

  /** Three scenes of 9 s, all within reach of an MSX1. */
  private drawDemo(t: number): void {
    const scenes = [this.drawRasterBars, this.drawStars, this.drawPalette]
    scenes[Math.floor(t / 9) % 3]!.call(this, t)
    this.drawScroller(t)
  }

  private drawRasterBars(t: number): void {
    const bars = [DARK_BLUE, LIGHT_BLUE, CYAN, LIGHT_GREEN, GREEN, DARK_GREEN]
    for (let y = 40; y < 104; y++) {
      const bar = Math.floor(Math.abs(Math.sin(y * 0.12 + t * 2.4)) * bars.length) % bars.length
      const width = 200 - Math.round(Math.abs(Math.sin(y * 0.05 + t)) * 24)
      this.rect(128 - width / 2, y, width, 1, bars[bar]!)
    }
    const bob = Math.round(Math.sin(t * 2.1) * 3)
    this.text(48, 56 + bob, 'GRADIENTE', WHITE, 2)
    this.text(76, 82 + bob, 'EXPERT XP-800', BLACK)
    this.text(16, 124, 'MSX  ·  Z80A 3.58 MHz  ·  64K', GREY)
    this.text(16, 136, 'TMS9918  ·  AY-3-8910', GREY)
  }

  private drawStars(t: number): void {
    for (const [layer, colour] of [GREY, LIGHT_BLUE, WHITE].entries()) {
      for (let i = 0; i < 28; i++) {
        const seed = layer * 97 + i * 31
        const x = Math.floor(WIDTH - ((((seed * 13) % WIDTH) + t * (18 + layer * 26)) % WIDTH))
        this.rect(x, (seed * 7) % HEIGHT, 1, 1, colour)
      }
    }
    const x = 128 + Math.round(Math.sin(t * 1.3) * 54)
    const y = 96 + Math.round(Math.cos(t * 0.9) * 34)
    this.rect(x - 30, y - 10, 60, 20, RED)
    this.rect(x - 28, y - 8, 56, 16, BLACK)
    this.text(x - 25, y - 4, 'XP-800', WHITE)
  }

  private drawPalette(t: number): void {
    this.text(48, 16, 'TMS9918  ·  15 CORES', WHITE)
    for (let i = 0; i < 15; i++) {
      const x = 24 + (i % 5) * 44
      const y = 40 + Math.floor(i / 5) * 40
      const pulse = Math.floor(t * 6) % 15 === i ? 2 : 0
      this.rect(x - pulse, y - pulse, 36 + pulse * 2, 24 + pulse * 2, i + 1)
      this.text(x + 4, y + 28, String(i + 1).padStart(2, '0'), GREY)
    }
  }

  private drawScroller(t: number): void {
    const { cartridge } = this
    const message = cartridge
      ? `CARTUCHO ${cartridge} INSERIDO  ·  APERTE QUALQUER TECLA  ·  `
      : 'GRADIENTE EXPERT XP-800  ·  MSX  ·  INDÚSTRIA BRASILEIRA  ·  1985  ·  APERTE QUALQUER TECLA  ·  '
    const offset = Math.floor((t * 42) % (message.length * 8))
    for (const [i, char] of [...message].entries()) {
      const x = i * 8 - offset
      const y = 168 + Math.round(Math.sin((x + t * 42) * 0.045) * 8)
      this.glyph(x, y, glyphOf(char), Math.floor((i + t * 8) % 3) === 0 ? LIGHT_YELLOW : WHITE)
    }
  }

  // ── Text screen ────────────────────────────────────────────────────────────

  private put(char: string): void {
    this.cells[this.cursor] = glyphOf(char)
    this.inks[this.cursor] = this.ink
    this.moveCursor(this.cursor + 1)
  }

  private newLine(): void {
    this.moveCursor(this.cursor + COLS - (this.cursor % COLS))
  }

  private moveCursor(to: number): void {
    this.cursor = to
    this.dirty = true
    if (to < CELLS) return
    this.cells.copyWithin(0, COLS)
    this.cells.fill(0, CELLS - COLS)
    this.inks.copyWithin(0, COLS)
    this.cursor -= COLS
  }

  private write(text: string): void {
    for (const char of text) this.put(char)
  }

  private writeLine(text = ''): void {
    this.write(text)
    this.newLine()
  }

  private clearScreen(): void {
    this.cells.fill(0)
    this.moveCursor(0)
    this.inputLine = ''
  }

  // ── BASIC ──────────────────────────────────────────────────────────────────

  private get cartridge(): string | undefined {
    return (this.cartridges.get('A') ?? this.cartridges.get('B'))?.toUpperCase()
  }

  private startBasic(): void {
    this.enter('basic')
    this.ink = WHITE
    this.paper = DARK_BLUE
    this.clearScreen()
    this.writeLine('MSX BASIC version 1.0')
    this.writeLine('Copyright 1983 by Microsoft')
    this.writeLine()
    if (this.cartridge) {
      this.writeLine(`Cartucho: ${this.cartridge}`)
      this.writeLine()
    }
    this.writeLine('28815 Bytes free')
    this.writeLine()
    this.writeLine('Ok')
  }

  private typeKey(code: string): void {
    if (code === 'Enter' || code === 'NumpadEnter') this.submitLine()
    else if (code === 'Backspace') this.erase(1)
    else if (code === 'Escape') this.erase(this.inputLine.length)
    else if (code === 'Home') this.clearScreen()
    else {
      const typed = FUNCTION_KEYS.get(code) ?? (this.control ? '' : characterFor(code, this.shift, this.caps) ?? '')
      for (const char of typed.slice(0, MAX_INPUT - this.inputLine.length)) {
        this.inputLine += char
        this.put(char)
      }
      if (code === 'F5') this.submitLine()
    }
  }

  /** Takes characters off the end of the line being typed. */
  private erase(count: number): void {
    for (let left = Math.min(count, this.inputLine.length); left > 0; left--) {
      this.inputLine = this.inputLine.slice(0, -1)
      this.moveCursor(Math.max(0, this.cursor - 1))
      this.cells[this.cursor] = 0
    }
  }

  private submitLine(): void {
    const line = this.inputLine.trim()
    this.inputLine = ''
    this.newLine()
    // A line with a number goes into the program. A number alone deletes its line.
    const [, number, statement] = /^(\d+)\s*(.*)$/.exec(line) ?? []
    if (number === undefined) this.run(line, false)
    else if (statement) this.program.set(Number(number), statement)
    else this.program.delete(Number(number))
    // The prompt has a line of its own, also after a PRINT that stays on its line.
    if (this.cursor % COLS > 0) this.newLine()
    this.writeLine('Ok')
  }

  private listing(): [number, string][] {
    return [...this.program].sort(([a], [b]) => a - b)
  }

  /** @param inProgram The statement is a line of the program, not what was just typed. */
  private run(statement: string, inProgram: boolean): void {
    const [, word = '', rest = ''] = /^([A-Za-zÇ][A-Za-z0-9$Ç]*)\s*(.*)$/.exec(statement) ?? []
    try {
      switch (word.toUpperCase()) {
        case 'CLS':
          return this.clearScreen()
        case 'NEW':
          this.program.clear()
          this.variables.clear()
          return
        case 'LIST':
          for (const [number, line] of this.listing()) this.writeLine(`${number} ${line}`)
          return
        case 'RUN':
          // On a real MSX such a program goes round until CTRL+STOP. Here it would hang the page.
          if (inProgram) throw new SyntaxError(statement)
          for (const [, line] of this.listing()) {
            if (/^(END|STOP)\b/i.test(line)) return
            this.run(line, true)
          }
          return
        case 'PRINT':
          return this.print(rest)
        case 'COLOR':
          return this.color(rest)
        case 'REM':
        case 'END':
        case 'STOP':
        case 'BEEP':
          return
        default:
          if (statement) this.assign(statement)
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      this.writeLine('Syntax error')
    }
  }

  /** `A=5` or `LET A$="OI"` */
  private assign(statement: string): void {
    const [, name, value] = /^(?:LET\s+)?([A-Z][A-Z0-9]*\$?)\s*=\s*(.+)$/i.exec(statement) ?? []
    if (name === undefined || value === undefined) throw new SyntaxError(statement)
    this.variables.set(name.toUpperCase(), evaluate(value, this.variables))
  }

  /** `;` joins two values, `,` goes to the next column of 14, and either at the end stays on the line. */
  private print(list: string): void {
    let staysOnLine = false
    for (const [, value = '', separator] of list.matchAll(/((?:"[^"]*"?|[^",;])*)([,;]?)/g)) {
      if (!value.trim() && !separator) continue
      if (value.trim()) this.write(format(evaluate(value, this.variables)))
      if (separator === ',') this.write(' '.repeat(14 - ((this.cursor % COLS) % 14)))
      staysOnLine = Boolean(separator)
    }
    if (!staysOnLine) this.newLine()
  }

  /** `COLOR ink,paper`, either of which may be left out. */
  private color(list: string): void {
    const [ink, paper] = list.split(',').map((value) => (value.trim() ? Number.parseInt(value, 10) : undefined))
    const colours = [ink ?? this.ink, paper ?? this.paper] as const
    if (!colours.every((colour) => colour >= 0 && colour <= 15)) {
      this.writeLine('Illegal function call')
      return
    }
    this.ink = colours[0]
    this.paper = colours[1]
    this.dirty = true
  }
}
