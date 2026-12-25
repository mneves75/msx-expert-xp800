import type { Texture, WebGLRenderer } from 'three'
import { clamp } from '../core/util'
import { CrtProcessor } from './CrtShader'
import { ProceduralScreen } from './ProceduralScreen'
import { buildDemoRom, buildSuperCosmicoRom } from './Roms'
import type { ScreenSource, Slot } from './ScreenSource'
import { WebMsxBridge } from './WebMsxBridge'

/**
 * Where WebMSX is. It is downloaded for the first cartridge, and makes one machine a page, which
 * sleeps while there is nothing for it to run. After an error it stays out for the whole visit.
 */
type Route =
  | { readonly phase: 'unloaded' | 'loading' | 'failed' }
  | { readonly phase: 'live' | 'asleep'; readonly bridge: WebMsxBridge }

/** The tube shows the picture at up to 60 Hz, also on a faster display. */
const TUBE_PERIOD = 1 / 60

/**
 * What the tube shows (SPEC §9). MSX BASIC belongs to Microsoft and C-BIOS comes without one, so
 * WebMSX has nothing to do with both slots empty. A real MSX goes to BASIC then, and to the game
 * with a cartridge in. So does this one: the internal screen has a prompt, and WebMSX runs the
 * cartridges. The internal screen also stands in for a WebMSX that is loading or failed.
 */
export class ScreenPipeline {
  private readonly cartridges = new Map<Slot, string>()
  private readonly roms = new Map([
    ['arcade-vermelho', buildSuperCosmicoRom()],
    ['preto-generico', buildDemoRom()],
  ])
  private readonly internal = new ProceduralScreen(this.cartridges)
  private readonly crt
  private route: Route = { phase: 'unloaded' }
  private powered = false
  /** 0 with the tube cold, 1 once its picture is steady. */
  private warmth = 0
  private sinceDraw = 0
  private debt = 0

  /** @param notify Shows the visitor a message. */
  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly notify: (message: string) => void,
  ) {
    this.crt = new CrtProcessor(renderer)
  }

  /** The light of the tube. The same texture for life. */
  get texture(): Texture {
    return this.crt.texture
  }

  get kind(): 'webmsx' | 'procedural' {
    return this.route.phase === 'live' ? 'webmsx' : 'procedural'
  }

  private get source(): ScreenSource {
    return this.route.phase === 'live' ? this.route.bridge : this.internal
  }

  setPower(on: boolean): void {
    this.powered = on
    this.sync()
  }

  /** WebMSX will not run in this visit. */
  get failed(): boolean {
    return this.route.phase === 'failed'
  }

  /** `null` takes the cartridge out. */
  setCartridge(slot: Slot, id: string | null): void {
    if (id === (this.cartridges.get(slot) ?? null)) return
    if (id === null) this.cartridges.delete(slot)
    else this.cartridges.set(slot, id)
    this.sync()
  }

  /** Puts the visitor's own file in the black cartridge. It stays in memory and goes nowhere. */
  setLocalRom(rom: Uint8Array): void {
    this.roms.set('preto-generico', rom)
    // The internal screen runs no ROM, so this is no reason to restart it.
    if (this.route.phase === 'live') this.sync()
  }

  reset(): void {
    this.attempt(() => {
      if (this.route.phase === 'live') this.route.bridge.reset()
      else if (this.powered) this.internal.boot()
    })
  }

  sendKey(code: string, down: boolean): void {
    this.attempt(() => this.source.sendKey(code, down))
  }

  /** The machine has had the time to read this key as it is. Another change could go unseen. */
  hasRead(code: string): boolean {
    // The internal screen takes every change as it comes.
    return this.route.phase !== 'live' || this.route.bridge.hasRead(code)
  }

  update(dt: number): void {
    if (!this.powered && this.warmth === 0) return
    this.attempt(() => {
      const { route } = this
      // WebMSX is told of its keys here, and a stroke can be shorter than the tube's turn.
      if (route.phase === 'live') route.bridge.update(dt)
      this.sinceDraw += dt
      this.debt += dt
      // A new size empties the tube, which cannot wait for its turn.
      if (!this.crt.resize(this.renderer.domElement.width) && this.debt < TUBE_PERIOD - 0.001) return
      this.debt = clamp(this.debt - TUBE_PERIOD, 0, TUBE_PERIOD)
      // A picture the tube does not show would be drawn for nothing.
      if (route.phase !== 'live') this.internal.update(this.sinceDraw)

      const target = Number(this.powered)
      this.warmth += (target - this.warmth) * (1 - Math.exp(-this.sinceDraw / (this.powered ? 0.5 : 0.14)))
      if (Math.abs(target - this.warmth) < 0.002) this.warmth = target
      this.crt.render(this.source, this.sinceDraw, this.warmth)
      this.sinceDraw = 0
    })
  }

  /** There is something for WebMSX to run. */
  private get wanted(): boolean {
    return this.powered && this.cartridges.size > 0
  }

  /** Follows the power switch and the slots. */
  private sync(): void {
    this.attempt(() => {
      const { route, wanted } = this
      if (wanted && route.phase === 'unloaded') this.load()
      if (wanted && route.phase === 'asleep') {
        this.route = { phase: 'live', bridge: route.bridge }
        route.bridge.wake()
      }
      if (!wanted && route.phase === 'live') {
        route.bridge.sleep()
        this.route = { phase: 'asleep', bridge: route.bridge }
      }

      if (this.route.phase === 'live') {
        this.internal.stop()
        for (const slot of ['A', 'B'] as const) {
          const taken = this.route.bridge.seat(slot, this.roms.get(this.cartridges.get(slot) ?? ''))
          if (!taken) this.notify('O WebMSX não reconheceu este arquivo: o tamanho não é o de uma ROM de MSX.')
        }
      } else if (this.powered) this.internal.boot()
      else this.internal.stop()
    })
  }

  private load(): void {
    this.route = { phase: 'loading' }
    WebMsxBridge.open().then(
      (bridge) => {
        this.route = { phase: 'live', bridge }
        if (this.wanted) this.sync()
        else {
          // The visitor changed their mind meanwhile, and may be typing in BASIC.
          this.attempt(() => {
            bridge.sleep()
            this.route = { phase: 'asleep', bridge }
          })
        }
      },
      (error: Error) => this.fail(error.message, error),
    )
  }

  /** An error of WebMSX must not stop the scene. One of the internal screen is ours, and should. */
  private attempt(action: () => void): void {
    try {
      action()
    } catch (error) {
      if (this.route.phase !== 'live') throw error
      this.fail('O emulador externo falhou — alternando para o emulador interno.', error)
    }
  }

  private fail(notice: string, error: unknown): void {
    const { route } = this
    this.route = { phase: 'failed' }
    console.warn('[MSX] WebMSX', error)
    this.notify(notice)
    if (route.phase !== 'live') return
    // It may be up already, with the visitor's program in it.
    if (this.powered && this.internal.mode === 'off') this.internal.boot()
    try {
      route.bridge.dispose()
    } catch {
      // It was already broken.
    }
  }
}
