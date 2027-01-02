import { Color, SRGBColorSpace } from 'three'
import { matrixKeyFor } from './Keymap'
import { signalTexture, type ScreenSource, type Slot } from './ScreenSource'

/**
 * WebMSX, which runs the cartridges.
 *
 * **It declares no licence.** `gh api repos/ppeccin/WebMSX --jq '.license'` answers `null`, and the
 * `license.txt` its headers cite does not exist, so all rights are reserved and this project may not
 * redistribute it. The visitor's browser downloads it from the address below, pinned to a commit and
 * checked by SRI. Never copy, bundle or proxy `wmsx.js`. Only the C-BIOS build: no copyrighted BIOS
 * ships with this project either.
 */
const SCRIPT_URL =
  'https://cdn.jsdelivr.net/gh/ppeccin/WebMSX@4f4009e86d3e0bb9be7dcd7f0a582b0cd411d660/release/stable/6.0/cbios/embedded/wmsx.js'
const SCRIPT_INTEGRITY = 'sha384-ZrKfFA57c2hR6DHPG3q0c55xd7wx70ZQLpoWj87znFJaebQcxkKRDJQxZFh+B49S'
const LOAD_TIMEOUT_MS = 15_000

const SCREEN_ELEMENT_ID = 'gradiente-wmsx-screen'
/** Columns of an MSX1 signal. WebMSX draws it magnified a whole number of times. */
const SIGNAL_WIDTH = 272
/** What the processor counts in a frame of 262 lines. */
const FRAME_CYCLES = 262 * 228
/** C-BIOS reads the keys on every third frame, so a shorter press, or gap, could go unseen. */
const KEY_SCAN_FRAMES = 3
/** Seconds between two readings of the picture's colour. */
const SAMPLE_PERIOD = 0.1

/** What this file uses of the pinned emulator, which ships no types. SRI keeps it from changing. */
interface Room {
  powerOn(): void
  powerOff(): void
  setLoading(loading: boolean): void
  readonly machine: {
    readonly powerIsOn: boolean
    readonly cpu: { getBUSCycles(): number }
    userPowerOn(autoRun: boolean): void
    reset(): void
  }
  readonly keyboard: { processMSXKey(key: string, down: boolean): void }
  readonly fileLoader: {
    loadFromContent(name: string, content: Uint8Array, format: 'ROM', port: number, keepRunning: boolean): void
  }
  readonly cartridgeSlot: {
    removeCartridge(port: number, keepRunning: boolean): void
    cartridgeInserted(port: number): unknown
  }
}

declare global {
  var WMSX: { start(powerOn: boolean): void; room: Room | undefined } | undefined
  var wmsx: { Util: { message(text: string): void } }
}

const SETTINGS = {
  // Otherwise the page's address could override everything below.
  ALLOW_URL_PARAMETERS: false,
  // The Expert is an NTSC MSX1 with a real TMS9918.
  MACHINE: 'MSX1A',
  VDP_PALETTE: 1,
  SCREEN_ELEMENT_ID,
  AUTO_START: false,
  AUTO_POWER_ON_DELAY: 0,
  // Nobody sees WebMSX's own screen, and the tube adds its own scanlines and glow.
  SCREEN_CONTROL_BAR: 0,
  SCREEN_RESIZE_DISABLED: true,
  SCREEN_FULLSCREEN_MODE: -2,
  SCREEN_DEFAULT_SCALE: 1,
  SCREEN_DEFAULT_ASPECT: 1,
  SCREEN_FILTER_MODE: 0,
  SCREEN_CRT_SCANLINES: 0,
  SCREEN_CRT_PHOSPHOR: 0,
  SCREEN_VSYNC_MODE: -1,
  MOUSE_MODE: -1,
  TOUCH_MODE: -1,
  MOBILE_MODE: -1,
  VOL: 0.7,
}

interface Key {
  /** ShiftLeft and ShiftRight are one key of the matrix, which stays down until both are up. */
  readonly codes: Set<string>
  /** What the machine was last told. */
  down: boolean
  /** {@link WebMsxBridge.frame} at that moment. */
  since: number
}

/** The one machine that WebMSX can make in a page. */
export class WebMsxBridge implements ScreenSource {
  readonly texture
  readonly frameAverage = new Color(0)

  private readonly container = document.createElement('div')
  private readonly canvas
  private readonly room
  private readonly seated = new Map<Slot, Uint8Array>()
  private readonly keys = new Map<string, Key>()
  private readonly sample
  private readonly sampleColor = new Color()
  private readonly gestures = new AbortController()
  private sinceSample = SAMPLE_PERIOD

  /** Downloads WebMSX, 1.5 MB, and makes its machine. A failure's message is the notice to show. */
  static async open(): Promise<WebMsxBridge> {
    if (!navigator.onLine) throw new Error('Sem conexão — rodando o emulador interno.')
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = SCRIPT_URL
      script.integrity = SCRIPT_INTEGRITY
      script.crossOrigin = 'anonymous'
      const deadline = setTimeout(() => reject(new Error('A CDN demorou demais — rodando o emulador interno.')), LOAD_TIMEOUT_MS)
      script.onload = () => {
        clearTimeout(deadline)
        resolve()
      }
      // Also when the hash is wrong: an altered file never runs.
      script.onerror = () => reject(new Error('Emulador externo bloqueado — rodando o emulador interno.'))
      document.head.append(script)
    })
    try {
      return new WebMsxBridge()
    } catch (cause) {
      throw new Error('Emulador externo indisponível — rodando o emulador interno.', { cause })
    }
  }

  /** {@link update} turns the machine on. */
  private constructor() {
    const { container } = this
    container.id = SCREEN_ELEMENT_ID
    // WebMSX asks for the focus whenever it starts. With it, its own shortcuts would open file
    // dialogs and save the machine, cartridge included, in the browser.
    container.inert = true
    // Out of sight, but rendered: a browser may stop drawing what `display: none` hides.
    container.style.cssText = 'position:fixed;left:-10000px;top:0;width:544px;height:480px;opacity:0;pointer-events:none;overflow:hidden;contain:strict'
    document.body.append(container)
    // Safari starts sound only during a gesture, and WebMSX waits for one on its own screen, which
    // nobody can reach. Captured, because the scene keeps the keys of the MSX to itself.
    for (const type of ['click', 'keydown', 'touchend']) {
      const pass = (): void => void container.dispatchEvent(new Event('mousedown'))
      window.addEventListener(type, pass, { capture: true, signal: this.gestures.signal })
    }

    // It would stop the page with a dialog in English. {@link seat} tells of a refused file.
    wmsx.Util.message = () => {}
    const emulator = WMSX!
    Object.assign(emulator, SETTINGS)
    emulator.start(false)
    this.room = emulator.room!
    this.canvas = container.querySelector<HTMLCanvasElement>('#wmsx-screen-canvas')!
    this.texture = signalTexture(this.canvas, 'msx-tela-webmsx')

    const sample = document.createElement('canvas')
    sample.width = sample.height = 6
    this.sample = sample.getContext('2d', { willReadFrequently: true })!
    this.sample.imageSmoothingEnabled = false
  }

  /** The canvas changes size with the first picture, so this cannot be read once. */
  private get magnification(): number {
    return Math.max(1, Math.round(this.canvas.width / SIGNAL_WIDTH))
  }

  get width(): number {
    return Math.round(this.canvas.width / this.magnification)
  }

  get height(): number {
    return Math.round(this.canvas.height / this.magnification)
  }

  /** Undoes {@link sleep}. */
  wake(): void {
    this.room.powerOn()
    // The room comes back as if it were still loading, when it refuses to turn the machine on.
    this.room.setLoading(false)
  }

  /** Stops the processor, the clock and the sound. The cartridges stay in. */
  sleep(): void {
    this.keys.clear()
    this.room.powerOff()
  }

  reset(): void {
    this.room.machine.reset()
  }

  /**
   * Puts a cartridge in a slot or takes it out. A change restarts the machine. Returns `false`
   * for a file of no known format, such as one with an odd size, and leaves the slot empty.
   */
  seat(slot: Slot, rom: Uint8Array | undefined): boolean {
    if (this.seated.get(slot) === rom) return true
    const { cartridgeSlot, fileLoader } = this.room
    const port = slot === 'A' ? 0 : 1
    if (rom === undefined) {
      this.seated.delete(slot)
      cartridgeSlot.removeCartridge(port, false)
      return true
    }
    const before = cartridgeSlot.cartridgeInserted(port)
    fileLoader.loadFromContent('cartucho.rom', rom, 'ROM', port, false)
    if (cartridgeSlot.cartridgeInserted(port) !== before) {
      this.seated.set(slot, rom)
      return true
    }
    this.seated.delete(slot)
    if (before !== null) cartridgeSlot.removeCartridge(port, false)
    return false
  }

  /** Frames since the machine started. A slow page gives it fewer than its own. */
  private get frame(): number {
    return Math.round(this.room.machine.cpu.getBUSCycles() / FRAME_CYCLES)
  }

  hasRead(code: string): boolean {
    const key = this.keys.get(matrixKeyFor(code) ?? '')
    return key === undefined || this.isRead(key)
  }

  private isRead(key: Key): boolean {
    // The count begins again with the machine, which leaves an older key ahead of it.
    return Math.abs(this.frame - key.since) >= KEY_SCAN_FRAMES
  }

  sendKey(code: string, down: boolean): void {
    const name = matrixKeyFor(code)
    if (name === undefined) return
    const key = this.keys.get(name) ?? { codes: new Set(), down: false, since: -Infinity }
    this.keys.set(name, key)
    if (down) key.codes.add(code)
    else key.codes.delete(code)
    this.passOn(name, key)
  }

  /** Tells the machine whether a key is down, as soon as it has read what it was told before. */
  private passOn(name: string, key: Key): void {
    const down = key.codes.size > 0
    if (down === key.down || !this.isRead(key)) return
    key.down = down
    key.since = this.frame
    this.room.keyboard.processMSXKey(name, down)
  }

  update(dt: number): void {
    const { machine } = this.room
    // Does nothing for the moment the room takes to load. Left to turn itself on, the machine
    // would also do so after a visitor who had already switched it off.
    if (!machine.powerIsOn) machine.userPowerOn(false)
    for (const [name, key] of this.keys) this.passOn(name, key)
    this.texture.needsUpdate = true
    this.sinceSample += dt
    if (this.sinceSample < SAMPLE_PERIOD) return
    this.sinceSample = 0
    const { frameAverage, sample, sampleColor } = this
    sample.drawImage(this.canvas, 0, 0, 6, 6)
    const { data } = sample.getImageData(0, 0, 6, 6)
    frameAverage.setRGB(0, 0, 0)
    for (let i = 0; i < data.length; i += 4) {
      frameAverage.add(sampleColor.setRGB(data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255, SRGBColorSpace))
    }
    frameAverage.multiplyScalar(1 / 36)
  }

  /** For a machine that failed. There will not be another. */
  dispose(): void {
    WMSX!.room = undefined
    this.gestures.abort()
    this.container.remove()
    this.texture.dispose()
    this.sleep()
  }
}
