/**
 * The two cartridges, written here in Z80. No third-party ROM ships with the project: period
 * games are still under copyright, so the only honest demonstration is our own code running on
 * the emulated machine. C-BIOS has no BASIC to go back to, so a cartridge's INIT owns the
 * machine and never returns.
 */

// BIOS entry points, all of them standard on MSX1 and present in C-BIOS. Every call is assumed
// to destroy AF, BC, DE and HL, so the game keeps its state in RAM and reloads it.
const RDVRM = 0x004a
const WRTVRM = 0x004d
const FILVRM = 0x0056
const LDIRVM = 0x005c
const INITXT = 0x006c
const INIT32 = 0x006f
const CHGET = 0x009f
const CHPUT = 0x00a2
const BEEP = 0x00c0
const GTSTCK = 0x00d5
const KILBUF = 0x0156

// The colours the BIOS applies when it sets the screen mode.
const FORCLR = 0xf3e9
const BAKCLR = 0xf3ea
const BDRCLR = 0xf3eb
/**
 * Frames until the BIOS reads the keys again. C-BIOS starts it at 0, which goes round through 255,
 * so without a 1 here the machine would hear no key in its first four seconds.
 */
const SCNCNT = 0xf3f6

const ROM_BASE = 0x4000
const INIT = 0x4010

// Opcodes of the relative jumps.
const JR = 0x18
const JR_NZ = 0x20
const JR_Z = 0x28
const JR_NC = 0x30
const JR_C = 0x38
const DJNZ = 0x10

/** An address, or the label that will have one. */
type Address = number | string

/** A two-pass assembler: jumps name their target, because an offset counted by hand fails silently. */
class Asm {
  private readonly bytes: number[] = []
  private readonly labels = new Map<string, number>()
  private readonly fixups: (() => void)[] = []

  db(...values: number[]): void {
    for (const value of values) this.bytes.push(value & 0xff)
  }

  dw(address: Address): void {
    const at = this.bytes.length
    this.db(0, 0)
    this.fixups.push(() => {
      const value = typeof address === 'string' ? this.addressOf(address) : address
      this.bytes[at] = value & 0xff
      this.bytes[at + 1] = (value >> 8) & 0xff
    })
  }

  text(text: string): void {
    for (const char of text) this.db(char.charCodeAt(0) & 0x7f)
  }

  /** Lines for {@link printer}: CR LF after each, NUL at the end. */
  lines(lines: readonly string[]): void {
    for (const line of lines) {
      this.text(line)
      this.db(0x0d, 0x0a)
    }
    this.db(0)
  }

  label(name: string): void {
    if (this.labels.has(name)) throw new Error(`Asm: duplicate label "${name}"`)
    this.labels.set(name, INIT + this.bytes.length)
  }

  /** `jr`, `jr cc` or `djnz`. */
  jr(opcode: number, label: string): void {
    this.db(opcode, 0)
    const at = this.bytes.length - 1
    this.fixups.push(() => {
      const delta = this.addressOf(label) - (INIT + at + 1)
      if (delta < -128 || delta > 127) throw new Error(`Asm: "${label}" is out of range (${delta})`)
      this.bytes[at] = delta & 0xff
    })
  }

  jp(address: Address): void {
    this.db(0xc3)
    this.dw(address)
  }

  jpZ(address: Address): void {
    this.db(0xca)
    this.dw(address)
  }

  jpNz(address: Address): void {
    this.db(0xc2)
    this.dw(address)
  }

  call(address: Address): void {
    this.db(0xcd)
    this.dw(address)
  }

  ret(): void {
    this.db(0xc9)
  }

  /** `ld a,n` */
  ldA(value: number): void {
    this.db(0x3e, value)
  }

  /** `ld a,(nn)` */
  loadA(address: Address): void {
    this.db(0x3a)
    this.dw(address)
  }

  /** `ld (nn),a` */
  storeA(address: Address): void {
    this.db(0x32)
    this.dw(address)
  }

  /** `ld a,n : ld (nn),a` */
  store(address: Address, value: number): void {
    this.ldA(value)
    this.storeA(address)
  }

  /** `ld bc,nn` */
  ldBc(value: Address): void {
    this.db(0x01)
    this.dw(value)
  }

  /** `ld de,nn` */
  ldDe(value: Address): void {
    this.db(0x11)
    this.dw(value)
  }

  /** `ld hl,nn` */
  ldHl(value: Address): void {
    this.db(0x21)
    this.dw(value)
  }

  /** `ld hl,(nn)` */
  loadHl(address: Address): void {
    this.db(0x2a)
    this.dw(address)
  }

  /** `ld (nn),hl` */
  storeHl(address: Address): void {
    this.db(0x22)
    this.dw(address)
  }

  /** The 16 KB cartridge: the `AB` header, the address of INIT, and the code there. */
  rom(): Uint8Array {
    for (const fix of this.fixups) fix()
    const rom = new Uint8Array(0x4000)
    rom.set([0x41, 0x42, INIT & 0xff, INIT >> 8])
    rom.set(this.bytes, INIT - ROM_BASE)
    return rom
  }

  private addressOf(label: string): number {
    const address = this.labels.get(label)
    if (address === undefined) throw new Error(`Asm: undefined label "${label}"`)
    return address
  }
}

// ── Black cartridge ──────────────────────────────────────────────────────────

/** Prints a screen of its own, then echoes whatever is typed. */
export function buildDemoRom(): Uint8Array {
  const a = new Asm()
  a.store(FORCLR, 3) // light green on black
  a.store(BAKCLR, 1)
  a.store(BDRCLR, 1)
  a.store(SCNCNT, 1)
  a.call(INITXT)
  a.ldHl('message')
  a.label('print')
  a.db(0x7e) // ld a,(hl)
  a.db(0xb7) // or a
  a.jr(JR_Z, 'input')
  a.db(0xe5) // push hl
  a.call(CHPUT)
  a.db(0xe1) // pop hl
  a.db(0x23) // inc hl
  a.jr(JR, 'print')
  a.label('input')
  a.call(CHGET)
  a.call(CHPUT)
  a.jr(JR, 'input')
  a.label('message')
  a.lines([
    'CARTUCHO PRETO',
    'GRADIENTE EXPERT XP-800',
    '',
    'PROGRAMA AUTORAL CARREGADO',
    'SLOT ATIVO',
    '',
    'DIGITE PARA TESTAR O TECLADO',
  ])
  return a.rom()
}

// ── Super Cósmico ────────────────────────────────────────────────────────────

// SCREEN 1's name table and the field on it.
const NAME = 0x1800
const COLS = 32
/** Row 0 is the score. The field is between the walls on rows 1 and 23. */
const TOP_WALL = NAME + COLS
const BOTTOM_WALL = NAME + 23 * COLS
const START = NAME + 12 * COLS + 16
const SCORE_LINE = ' SUPER COSMICO     PONTOS 00    '
const GAME_OVER_LINE = ' FIM DE JOGO ---- PONTOS: 00    '
/** Where both lines have their `00`. */
const DIGITS_COL = 26

// Characters of the MSX font.
const SPACE = 0x20
const WALL = 0x23 // #
const BODY = 0x6f // o
const HEAD = 0x40 // @
const STAR = 0x2a // *

// RAM, page 3, well below the BIOS workspace at 0xF380.
const QUEUE = 0xe000 // 128 VRAM addresses, the cells of the body
const QUEUE_MASK = 0x7f
const HEAD_INDEX = 0xe100
const TAIL_INDEX = 0xe101
const DIRECTION = 0xe102 // 0 up, 1 right, 2 down, 3 left
const PENDING = 0xe103
const SCORE = 0xe104
const RANDOM = 0xe105
const HEAD_CELL = 0xe106 // word
const NEXT_CELL = 0xe108 // word
const LINE = 0xe110 // 32 bytes

/** 60 / 7 steps a second. */
const FRAMES_PER_STEP = 7
/** At this score the tail stops growing: 1 + 99 cells always fit the queue's 128. */
const MAX_SCORE = 99

/**
 * SUPER CÓSMICO, a space snake: the probe collects stars and its tail grows, until it hits a wall
 * or itself. The arrows move it, or a joystick in port 1.
 */
export function buildSuperCosmicoRom(): Uint8Array {
  const a = new Asm()
  a.store(FORCLR, 15) // white on black
  a.store(BAKCLR, 1)
  a.store(BDRCLR, 1)
  a.store(SCNCNT, 1)
  a.call(INIT32)
  a.ldHl('splash')
  a.call('print')
  // The arrows also type into the key buffer: without KILBUF, CHGET would return one of those.
  a.call(KILBUF)
  a.call(CHGET)

  // ── A new game: an empty field, its walls, the score, the head and a star ──
  a.label('new-game')
  a.ldHl(NAME)
  a.ldBc(768)
  a.ldA(SPACE)
  a.call(FILVRM)
  a.store(SCORE, 0)
  a.store(DIRECTION, 1)
  a.store(PENDING, 1)
  a.store(HEAD_INDEX, 0)
  a.store(TAIL_INDEX, 0)
  a.ldHl(START)
  a.storeHl(HEAD_CELL)

  for (const wall of [TOP_WALL, BOTTOM_WALL]) {
    a.ldHl(wall)
    a.ldBc(COLS)
    a.ldA(WALL)
    a.call(FILVRM)
  }
  // Columns 0 and 31 of rows 2 to 22.
  a.ldHl(TOP_WALL + COLS)
  a.db(0x06, 21) // ld b,21
  a.label('side-walls')
  a.db(0xc5) // push bc
  a.db(0xe5) // push hl
  a.ldA(WALL)
  a.call(WRTVRM)
  a.db(0xe1) // pop hl
  a.db(0xe5) // push hl
  a.ldDe(COLS - 1)
  a.db(0x19) // add hl,de
  a.ldA(WALL)
  a.call(WRTVRM)
  a.db(0xe1) // pop hl
  a.ldDe(COLS)
  a.db(0x19) // add hl,de
  a.db(0xc1) // pop bc
  a.jr(DJNZ, 'side-walls')

  a.ldHl('score-line')
  a.ldDe(NAME)
  a.ldBc(COLS)
  a.call(LDIRVM)
  a.loadHl(HEAD_CELL)
  a.ldA(HEAD)
  a.call(WRTVRM)
  a.call('push-head')
  a.call('place-star')

  // ── One step ──
  a.label('step')
  a.db(0x06, FRAMES_PER_STEP) // ld b,n
  a.label('wait')
  a.db(0xc5) // push bc
  a.db(0xfb) // ei
  a.db(0x76) // halt, until the next frame: the input is read on every one
  a.call('read-direction')
  a.db(0xc1) // pop bc
  a.jr(DJNZ, 'wait')

  // Take the pending direction, unless it is the opposite one, which is 2 away.
  a.loadA(DIRECTION)
  a.db(0xee, 2) // xor 2
  a.db(0x47) // ld b,a
  a.loadA(PENDING)
  a.db(0xb8) // cp b
  a.jr(JR_Z, 'keep-direction')
  a.storeA(DIRECTION)
  a.label('keep-direction')

  a.loadA(DIRECTION)
  a.db(0x87) // add a,a
  a.db(0x5f) // ld e,a
  a.db(0x16, 0) // ld d,0
  a.ldHl('deltas')
  a.db(0x19) // add hl,de
  a.db(0x5e) // ld e,(hl)
  a.db(0x23) // inc hl
  a.db(0x56) // ld d,(hl)
  a.loadHl(HEAD_CELL)
  a.db(0x19) // add hl,de
  a.storeHl(NEXT_CELL)

  a.call(RDVRM) // a = what is in the next cell
  a.db(0xfe, SPACE) // cp n
  a.jpZ('move')
  a.db(0xfe, STAR)
  a.jpZ('eat')
  a.jp('game-over')

  a.label('move')
  a.call('advance-head')
  a.call('pop-tail')
  a.jp('step')

  a.label('eat')
  a.call('advance-head')
  a.loadA(SCORE)
  a.db(0xfe, MAX_SCORE) // cp n
  a.jr(JR_NC, 'full')
  a.db(0x3c) // inc a
  a.storeA(SCORE)
  a.call('draw-score')
  a.jr(JR, 'eaten')
  a.label('full')
  a.call('pop-tail')
  a.label('eaten')
  a.call(BEEP)
  a.call('place-star')
  a.jp('step')

  a.label('game-over')
  a.call(BEEP)
  // Copy the line to RAM, put the score in it and show it on row 11.
  a.ldHl('game-over-line')
  a.ldDe(LINE)
  a.ldBc(COLS)
  a.db(0xed, 0xb0) // ldir
  a.call('score-digits')
  a.ldHl(LINE + DIGITS_COL)
  a.db(0x72) // ld (hl),d
  a.db(0x23) // inc hl
  a.db(0x73) // ld (hl),e
  a.ldHl(LINE)
  a.ldDe(NAME + 11 * COLS)
  a.ldBc(COLS)
  a.call(LDIRVM)
  // Players usually crash with an arrow still down, and it keeps typing into the buffer. Wait
  // for the direction to be let go, and only then empty the buffer and wait for a new key.
  a.label('release')
  a.db(0xfb) // ei
  a.db(0x76) // halt
  a.db(0xaf) // xor a: the arrows
  a.call(GTSTCK)
  a.db(0xb7) // or a
  a.jr(JR_NZ, 'release')
  a.ldA(1) // the joystick
  a.call(GTSTCK)
  a.db(0xb7) // or a
  a.jr(JR_NZ, 'release')
  a.call(KILBUF)
  a.call(CHGET)
  a.jp('new-game')

  // ── Subroutines ──

  // Prints the text at HL, up to its NUL.
  a.label('print')
  a.db(0x7e) // ld a,(hl)
  a.db(0xb7) // or a
  a.db(0xc8) // ret z
  a.db(0xe5) // push hl
  a.call(CHPUT)
  a.db(0xe1) // pop hl
  a.db(0x23) // inc hl
  a.jr(JR, 'print')

  // PENDING = the direction held on the arrows, or else on the joystick.
  a.label('read-direction')
  a.db(0xaf) // xor a
  a.call(GTSTCK)
  a.db(0xb7) // or a
  a.jr(JR_NZ, 'held')
  a.ldA(1)
  a.call(GTSTCK)
  a.db(0xb7) // or a
  a.db(0xc8) // ret z
  a.label('held')
  // GTSTCK answers 1 up, 3 right, 5 down, 7 left. The even ones are diagonals.
  a.db(0x3d) // dec a
  a.db(0xcb, 0x47) // bit 0,a
  a.db(0xc0) // ret nz
  a.db(0xcb, 0x3f) // srl a
  a.storeA(PENDING)
  a.ret()

  // The old head becomes body and NEXT_CELL the head. Runs on into push-head.
  a.label('advance-head')
  a.loadHl(HEAD_CELL)
  a.ldA(BODY)
  a.call(WRTVRM)
  a.loadHl(NEXT_CELL)
  a.storeHl(HEAD_CELL)
  a.ldA(HEAD)
  a.call(WRTVRM)

  // QUEUE[HEAD_INDEX++] = HEAD_CELL
  a.label('push-head')
  a.loadA(HEAD_INDEX)
  a.call('queue-entry')
  a.db(0xeb) // ex de,hl
  a.loadHl(HEAD_CELL)
  a.db(0xeb) // ex de,hl
  a.db(0x73) // ld (hl),e
  a.db(0x23) // inc hl
  a.db(0x72) // ld (hl),d
  a.loadA(HEAD_INDEX)
  a.db(0x3c) // inc a
  a.db(0xe6, QUEUE_MASK) // and n
  a.storeA(HEAD_INDEX)
  a.ret()

  // Clears the cell QUEUE[TAIL_INDEX++].
  a.label('pop-tail')
  a.loadA(TAIL_INDEX)
  a.call('queue-entry')
  a.db(0x5e) // ld e,(hl)
  a.db(0x23) // inc hl
  a.db(0x56) // ld d,(hl)
  a.db(0xeb) // ex de,hl
  a.ldA(SPACE)
  a.call(WRTVRM)
  a.loadA(TAIL_INDEX)
  a.db(0x3c) // inc a
  a.db(0xe6, QUEUE_MASK) // and n
  a.storeA(TAIL_INDEX)
  a.ret()

  // HL = the address of QUEUE[A].
  a.label('queue-entry')
  a.db(0x87) // add a,a
  a.db(0x6f) // ld l,a
  a.db(0x26, 0) // ld h,0
  a.ldDe(QUEUE)
  a.db(0x19) // add hl,de
  a.ret()

  // D and E = the two digits of the score, in ASCII.
  a.label('score-digits')
  a.loadA(SCORE)
  a.db(0x16, 0x30) // ld d,'0'
  a.label('tens')
  a.db(0xfe, 10) // cp 10
  a.jr(JR_C, 'units')
  a.db(0xd6, 10) // sub 10
  a.db(0x14) // inc d
  a.jr(JR, 'tens')
  a.label('units')
  a.db(0xc6, 0x30) // add a,'0'
  a.db(0x5f) // ld e,a
  a.ret()

  a.label('draw-score')
  a.call('score-digits')
  a.db(0xd5) // push de
  a.ldHl(NAME + DIGITS_COL)
  a.db(0x7a) // ld a,d
  a.call(WRTVRM)
  a.db(0xd1) // pop de
  a.ldHl(NAME + DIGITS_COL + 1)
  a.db(0x7b) // ld a,e
  a.call(WRTVRM)
  a.ret()

  // Puts a star in an empty cell, drawing again until it finds one.
  a.label('place-star')
  a.db(0xed, 0x5f) // ld a,r: the refresh counter is random enough
  a.db(0x47) // ld b,a
  a.loadA(RANDOM)
  a.db(0x07) // rlca
  a.db(0xa8) // xor b
  a.db(0x3c) // inc a
  a.storeA(RANDOM)
  // x = random & 31, from 1 to 30
  a.db(0xe6, 0x1f) // and 31
  a.db(0xfe, 1) // cp 1
  a.jr(JR_C, 'place-star')
  a.db(0xfe, 31) // cp 31
  a.jr(JR_NC, 'place-star')
  a.db(0x4f) // ld c,a
  // y = ((random >> 3) & 15) + 4
  a.loadA(RANDOM)
  a.db(0x0f, 0x0f, 0x0f) // rrca, three times
  a.db(0xe6, 0x0f) // and 15
  a.db(0xc6, 4) // add a,4
  // HL = NAME + y * 32 + x
  a.db(0x6f) // ld l,a
  a.db(0x26, 0) // ld h,0
  a.db(0x29, 0x29, 0x29, 0x29, 0x29) // add hl,hl, five times
  a.db(0x06, 0) // ld b,0
  a.db(0x09) // add hl,bc
  a.ldDe(NAME)
  a.db(0x19) // add hl,de
  a.db(0xe5) // push hl
  a.call(RDVRM)
  a.db(0xe1) // pop hl
  a.db(0xfe, SPACE) // cp n
  a.jpNz('place-star')
  a.ldA(STAR)
  a.call(WRTVRM)
  a.ret()

  // ── Data ──
  a.label('deltas') // from a cell to the next one up, right, down and left
  for (const delta of [-COLS, 1, COLS, -1]) a.dw(delta)
  a.label('score-line')
  a.text(SCORE_LINE)
  a.label('game-over-line')
  a.text(GAME_OVER_LINE)
  a.label('splash')
  a.lines([
    'SUPER COSMICO',
    'GRADIENTE EXPERT XP-800',
    '',
    'COLETE AS ESTRELAS *',
    'SETAS OU JOYSTICK MOVEM',
    'NAO TOQUE NAS BORDAS NEM',
    'NA PROPRIA CAUDA',
    '',
    'QUALQUER TECLA COMECA',
  ])
  return a.rom()
}
