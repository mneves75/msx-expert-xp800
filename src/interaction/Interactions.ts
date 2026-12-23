import * as THREE from 'three'
import type { CameraRig } from '../core/CameraRig'
import type { AppContext } from '../core/Engine'
import type { PartId, PowerState, SceneModule } from '../core/types'
import { clamp, clamp01, isAbortError, smooth01 } from '../core/util'
import type { ScreenPipeline } from '../emulator/index'
import { CARTRIDGE_DIMENSIONS, CARTRIDGE_MANIFEST } from '../models/Cartridge'
import { crtMonitorModule, type CrtMonitorModule } from '../models/CrtMonitor'
import type { Joystick } from '../models/Joystick'
import type { KeyboardModule } from '../models/Keyboard'
import { MainUnit } from '../models/MainUnit'
import { RaycastPicker, type PickHit } from './Picker'
import { CartridgeInsertion, HingeFlap, KeycapTravel, Spring, TubeCable } from './Physics'

/**
 * Interactions — the behaviour layer. Everything the machine *does* lives here.
 *
 * It owns no geometry. The parts are found by the tags their modules leave on `userData`, where
 * the keyboard and the joystick also publish themselves; the CRT and the main unit are the
 * singletons `main.ts` registers.
 *
 * `../emulator` is imported on the first power-on and never before (SPEC §10), and WebMSX itself
 * is fetched only once a cartridge is inserted (§9). The `ScreenPipeline` that comes back falls
 * back to the procedural renderer on its own, and the HUD is told which of the two is running.
 *
 * The XP-800 has no reset key: pushing a cartridge slot cover in *is* the reset. The flap is
 * driven in on press, trips the reset when it bottoms out — not on release — and is then handed
 * back to gravity and its return spring, which slap it shut with a bounce.
 */

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

export type SlotId = 'A' | 'B'

/** A cartridge the user can actually reach — one of the shells lying on the desk. */
interface CartridgeOption {
  readonly id: string
  readonly name: string
}

/** What the HUD reads. */
export interface InteractionsState {
  readonly power: PowerState
  readonly slotA: CartridgeOption | null
  readonly slotB: CartridgeOption | null
  readonly wireframe: boolean
  readonly xray: boolean
  readonly autoRotate: boolean
  readonly emulator: 'webmsx' | 'procedural' | null
  /** pt-BR label of the part under the cursor, or `null`. */
  readonly hovered: string | null
  /** Transient pt-BR message. */
  readonly note: string | null
  /** Present only when `note` is a failure — the HUD colours it as an alert. */
  readonly error?: string
}

/** Teto de uma ROM local — o Expert nunca viu cartucho maior; o HUD recusa antes de ler. */
export const LOCAL_ROM_MAX_BYTES = 2 * 1024 * 1024

/** `main.ts` registers this object as a scene module; the HUD and the touch pad call it. */
export type { Interactions as InteractionsHandle, Interactions as InteractionsModule }

declare global {
  interface Window {
    /** Live handle for capture tools and browser diagnostics. */
    __msxInteractions?: Interactions
  }
}

// ---------------------------------------------------------------------------
// pt-BR copy
// ---------------------------------------------------------------------------

const TXT = {
  emulatorMissing: 'Nenhuma fonte de vídeo encontrada — a tela fica apagada.',
  emulatorStarting: 'A tela ainda está iniciando — tente novamente em instantes.',
  cartridgeBusy: 'Este cartucho já está no outro compartimento.',
  cartridgeNone: 'Não há cartucho disponível na mesa para este compartimento.',
  slotOccupied: 'O compartimento já está ocupado — ejete o cartucho antes.',
  cartridgeRejected: 'O emulador recusou o cartucho — ele será devolvido à mesa.',
  romSelected: 'ROM selecionada para o cartucho preto. O arquivo fica só no navegador.',
  romInvalid:
    'Arquivo não parece uma ROM de MSX (assinatura "AB" ausente) — nada foi carregado.',
  romTooBig: 'ROM acima de 2 MB — o Expert nunca viu um cartucho desse tamanho.',
  romUnreadable: 'Não foi possível ler o arquivo escolhido — nada foi carregado.',
  romNeedsEmulator:
    'ROM local pronta; ela roda quando o emulador WebMSX estiver ativo (requer internet).',
  resetDone: 'Reinício suave — tampa do compartimento empurrada.',
  resetBlocked: 'Ejete um cartucho para alcançar a tampa.',
  resetPowerOff: 'O Expert está desligado — ligue-o antes de reiniciar.',
  coverIsReset: 'empurre para reiniciar',
  ejectHint: 'clique para ejetar',
  insertHint: 'clique para inserir',
  powerOnHint: 'Ligar o Expert',
  powerOffHint: 'Desligar o Expert',
} as const

/** Below this the tube is effectively black. */
const CRT_DRAIN_EPSILON = 0.002
const CRT_READY_WARMTH = 0.995

// ---------------------------------------------------------------------------
// Per-slot rig
// ---------------------------------------------------------------------------

type SlotPhase = 'vazio' | 'entrando' | 'inserido' | 'saindo'

/** A cartridge of the desk, with the pose it returns to and the slot it was made for. */
interface RestingCartridge extends CartridgeOption {
  readonly slot: SlotId
  readonly object: THREE.Object3D
  readonly position: THREE.Vector3
  readonly quaternion: THREE.Quaternion
}

interface SlotRig {
  readonly slot: SlotId
  readonly flap: HingeFlap
  readonly pivot: THREE.Object3D
  readonly mouth: THREE.Object3D
  readonly openAngle: number
  readonly pushAngle: number
  /** 0 = cartridge at its resting pose on the desk, 1 = aligned at the mouth. */
  readonly approach: Spring
  readonly insertion: CartridgeInsertion
  phase: SlotPhase
  /** `cartridge` and `romId` are set together, from the insertion until it is back on the desk. */
  cartridge: RestingCartridge | null
  romId: string | null
  pushing: boolean
  resetArmed: boolean
  releaseAfterReset: boolean
  /** The hover give is currently applied, so we know when to hand it back. */
  giving: boolean
}

/** The slot counts as occupied: its cartridge is seated or on its way in. */
const holds = (rig: SlotRig): boolean => rig.phase === 'entrando' || rig.phase === 'inserido'

/** The slot a cover or a cartridge belongs to. */
const slotOf = (partId: PartId): SlotId =>
  partId === 'slot-a-cover' || partId === 'cartridge-a' ? 'A' : 'B'

// ---------------------------------------------------------------------------
// Keyboard bridge
// ---------------------------------------------------------------------------

interface KeyRig {
  readonly travel: KeycapTravel
  actuated: boolean
  /** Several input sources can hold the same cap, including Enter and NumpadEnter. */
  readonly owners: Set<string>
  tapTimer: number
  /** Earliest `performance.now()` at which the next contact edge may occur. */
  holdUntil: number
}

/**
 * Minimum time a key is held down, in ms.
 *
 * The MSX scans its key matrix once per VDP frame, so a contact that opens and closes
 * inside 16 ms is never seen at all. A human tap lasts 60–120 ms and is never affected;
 * this floor only matters for synthetic input — automated tests, an on-screen keyboard,
 * a fast double-click — where the alternative is silently losing the keystroke.
 */
const MIN_KEY_HOLD_MS = 55

/** Longest step `./Physics` is given at once: its cable solver does not split it further. */
const MAX_MECHANICAL_STEP = 1 / 30

/**
 * Physical-key remapping. Resolved by `KeyboardEvent.key` first, so a Brazilian ABNT2
 * board and a US board both reach the right MSX cap: on ABNT2 the Ç key reports
 * `code: 'Semicolon'`, and the dead-key positions for `´ ~ ^` are swapped relative to
 * a US layout. `key` carries the intent; `code` only carries the position.
 */
const KEY_BY_CHARACTER: Readonly<Record<string, string>> = {
  ç: 'Cedilla', Ç: 'Cedilla',
  '´': 'Backquote', '~': 'Backquote', '^': 'Backquote', '`': 'Backquote',
  "'": 'Quote', '"': 'Quote',
}

/** Positions the XP-800 has under a different `code`. */
const KEY_BY_CODE: Readonly<Record<string, string>> = {
  ControlRight: 'ControlLeft',
  NumpadEnter: 'Enter',
  IntlRo: 'Slash',
  ScrollLock: 'Pause',
  PageUp: 'Home',
  PageDown: 'End',
}

/** Keys whose browser default would fight the emulator. */
const SWALLOW: ReadonlySet<string> = new Set([
  'Space', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'Slash', 'Quote', 'F1', 'F2', 'F3', 'F4', 'F5',
])

/** Teclas que um botão ou link focado usa nativamente (acionar, navegar, fechar). */
const CONTROL_KEYS: ReadonlySet<string> = new Set(['Space', 'Enter', 'NumpadEnter', 'Tab', 'Escape'])

function isBrowserControl(target: EventTarget | null, code: string): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target.closest('input, textarea, select, [role="dialog"]') !== null) return true
  // Um botão focado (Tab) só reclama as próprias teclas: letras e dígitos seguem para o
  // MSX, senão quem navega por teclado nunca volta a digitar BASIC.
  return target.closest('button, a') !== null && CONTROL_KEYS.has(code)
}

/**
 * Deliberately near the threshold of perception (SPEC §7 — if you can name the effect it is turned
 * up too high). It lands in the HDR buffer *before* tone mapping, where graphite sits around 0.03
 * linear, so even 2 % additive is a read. The primary hover cues are the cursor, the tooltip, and
 * the part physically giving.
 */
function createHighlight(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const material = new THREE.MeshBasicMaterial({
    name: 'realce-interacao',
    color: 0x9fb6cc,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  })
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
  mesh.name = 'realce'
  mesh.visible = false
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  mesh.renderOrder = 6
  return mesh
}

/**
 * Runs a call into the emulator or into a subscriber. Neither may take the frame loop down: the
 * engine mutes a module whose `update()` throws. Returns whether it went through.
 */
function attempt(failure: string, call: () => void): boolean {
  try {
    call()
    return true
  } catch (error) {
    console.error(`[Interactions] ${failure}:`, error)
    return false
  }
}

// ---------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------

class Interactions implements SceneModule {
  readonly name = 'Interactions'

  /** Null in the property tests, which drive this class without an engine. */
  private readonly orbit: CameraRig | null
  private picker: RaycastPicker | null = null

  // The models. Null until `build()` finds them.
  private crt: CrtMonitorModule | null = null
  private keyboard: KeyboardModule | null = null
  private joystick: Joystick | null = null

  // Emulator.
  private screen: ScreenPipeline | null = null
  /** Its route when last looked at: WebMSX takes over, or fails, between frames. */
  private emulator: ScreenPipeline['kind'] = 'procedural'
  /** ROM local armada antes de o pipeline de vídeo existir (máquina desligada). */
  private pendingLocalRom: Uint8Array | null = null
  /** Aborts the boot in progress. */
  private screenBoot: AbortController | null = null
  /** Changes at every power-off, which is how work in flight learns that it is stale. */
  private screenGeneration = 0
  /** The pipeline reached a reusable route (it may currently be stopped). */
  private screenReady = false
  /** The retained route has completed start() for the current power generation. */
  private screenRunning = false
  /** The cartridge the emulator holds in each slot. */
  private readonly appliedCartridges = new Map<SlotId, string | null>([
    ['A', null],
    ['B', null],
  ])

  // Physics rigs.
  private readonly powerSwitch = new KeycapTravel({ travel: 0.0011, releaseZeta: 0.5 })
  private powerSwitchActuated = false
  private powerSwitchRest = 0
  private readonly slots = new Map<SlotId, SlotRig>()
  private hoveredCover: SlotId | null = null
  private readonly keyRigs = new Map<string, KeyRig>()
  private readonly pendingKeys: string[] = []
  private inputSuspended = false
  private readonly cables: TubeCable[] = []

  // Cartridges available on the desk.
  private readonly resting: RestingCartridge[] = []

  // Display modes.
  /** How each material looks outside X-ray. Filled the first time a mode changes. */
  private readonly solidLooks = new Map<
    THREE.Material,
    Pick<THREE.Material, 'transparent' | 'opacity' | 'depthWrite' | 'side'>
  >()
  private wireframeOn = false
  private xrayOn = false

  /** Borrows the geometry of the part under the cursor. */
  private readonly highlight = createHighlight()
  private readonly highlightFade = new Spring({ omega: 26, zeta: 1 })
  private highlighted: PickHit | null = null
  /**
   * Quadros que ainda precisam ser apresentados por causa de uma mutação one-shot
   * (hover trocou de alvo, wireframe/X-ray, seletor de voltagem): estados que mudam
   * pixels sem deixar nenhuma mola ativa para o `update()` reportar.
   */
  private wakeFrames = 0

  // Power.
  private powerOn = false
  private localWarmth = 0

  // Knob drags.
  private speakerLevel = 0.5
  private voltage240 = false
  private voltageRestX = 0
  private voltageSelector: THREE.Object3D | null = null
  /** Pixels the stick has been dragged: right and up. */
  private readonly stickTravel = new THREE.Vector2()
  /** Teclas atualmente pressionadas em nome do manche 3D (setas + Espaço do A). */
  private readonly joystickKeys = new Set<string>()
  /** Fontes segurando cada tecla do MSX — ver {@link driveMsxKey}. */
  private readonly msxKeyOwners = new Map<string, Set<'rig' | 'joystick'>>()
  /** Código físico do evento → tecla MSX e estado de liberação forçada. */
  private readonly physicalKeys = new Map<string, { code: string; released: boolean }>()

  // State + subscribers.
  private autoRotate: boolean
  private hovered: string | null = null
  private note: { readonly text: string; readonly isError: boolean } | null = null
  private noteTimer = 0
  private readonly listeners = new Set<(state: InteractionsState) => void>()
  /** The last published state. */
  private snapshot: InteractionsState

  private readonly teardown = new AbortController()
  private readonly scratchPos = new THREE.Vector3()
  private readonly scratchAxis = new THREE.Vector3()
  private readonly scratchMouthQuat = new THREE.Quaternion()
  private readonly scratchLocalQuat = new THREE.Quaternion()

  constructor(private readonly ctx: AppContext) {
    this.orbit = ctx.cameraRig ?? null
    this.autoRotate = this.orbit?.autoRotate ?? true
    this.snapshot = this.takeSnapshot()
  }

  // ── SceneModule ────────────────────────────────────────────────────────────

  build(): THREE.Group {
    const { scene, camera, renderer, cameraRig } = this.ctx
    const { signal } = this.teardown
    const group = new THREE.Group()
    group.name = 'interacoes'

    this.discoverModels()
    group.add(this.highlight)

    this.picker = new RaycastPicker(camera, scene, renderer.domElement, cameraRig, {
      onHover: (hit) => this.onHover(hit),
      onPress: (hit) => this.onPress(hit),
      onDrag: (hit, dx, dy) => {
        // Knobs e o seletor escrevem transformações direto no handler — sem mola
        // que o update() reporte. O arrasto também move geometria projetora.
        this.markVisualDirty(true)
        this.onDrag(hit, dx, dy)
      },
      onRelease: (hit, dragged) => this.onRelease(hit, dragged),
      labelFor: (hit) => this.labelFor(hit),
    }, signal)

    // Capture phase on `window`: this runs before *any* other listener in the document,
    // which is what makes this bridge the single authority on keyboard input. WebMSX
    // installs its own global key handlers when it boots; left to fight, neither path
    // delivers and typing silently does nothing.
    window.addEventListener('keydown', this.onKeyDown, { capture: true, signal })
    window.addEventListener('keyup', this.onKeyUp, { capture: true, signal })
    window.addEventListener('blur', () => this.releaseAllKeys(), { signal })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.releaseAllKeys()
    }, { signal })

    this.publish()
    return group
  }

  update(dt: number): boolean {
    this.picker?.update()
    // Contacts, detents and the cable solver need short steps, so a slow frame takes several.
    const substeps = Math.max(1, Math.ceil(dt / MAX_MECHANICAL_STEP))
    const step = dt / substeps
    let cablesAwake = false
    for (let i = 0; i < substeps; i++) {
      this.stepPowerSwitch(step)
      this.stepSlots(step)
      this.stepKeys(step)
      for (const cable of this.cables) {
        if (cable.step(step)) cablesAwake = true
      }
    }
    this.stepHighlight(dt)

    if (this.crt === null) {
      // No CRT module: keep an honest warm-up ramp of our own so the HUD's readout and
      // the front lamp still behave.
      const tau = this.powerOn ? 1.5 : 0.42
      this.localWarmth += ((this.powerOn ? 1 : 0) - this.localWarmth) * (1 - Math.exp(-dt / tau))
      // Snap espelhando o do CrtMonitor: a exponencial nunca chega a zero sozinha.
      if (!this.powerOn && this.localWarmth < 0.0015) this.localWarmth = 0
    }

    MainUnit.setPower({ on: this.powerOn, warmth: this.warmth })
    // `stop()` has already halted the emulator. While powered off, keep only the tube pipeline
    // alive until the cooldown ramp is effectively black; from there on the whole screen path
    // sleeps instead of costing 60 Hz.
    const { screen, warmth } = this
    const tubeLit = this.powerOn || warmth > CRT_DRAIN_EPSILON
    if (screen !== null && tubeLit) {
      attempt('a fonte de vídeo falhou ao atualizar', () => {
        screen.update(dt)
        if (this.emulator === screen.kind) return
        this.emulator = screen.kind
        this.publish()
      })
    }

    // Warmth changes every frame during the ramp; the HUD only needs to see it move,
    // so republish in coarse steps rather than sixty times a second.
    const seen = this.snapshot.power
    if (
      Math.abs(seen.warmth - warmth) > 0.02 ||
      (warmth >= CRT_READY_WARMTH && seen.warmth < CRT_READY_WARMTH) ||
      (warmth === 0 && seen.warmth !== 0)
    ) {
      this.publish()
    }

    // ── Agregado de atividade (render-on-demand) ─────────────────────────────
    // Cada rig já sabe se está em repouso; aqui só se agrega. Molas de geometria
    // projetora em movimento também redesenham o atlas de sombra congelado.
    const slotsBusy = [...this.slots.values()].some(
      (rig) =>
        rig.flap.moving ||
        rig.insertion.moving ||
        !rig.approach.isSettled(1e-4) ||
        rig.phase === 'entrando' ||
        rig.phase === 'saindo' ||
        rig.pushing,
    )
    const shadowCastersMoving =
      this.powerSwitch.moving || slotsBusy || this.keyRigs.size > 0 || cablesAwake
    if (shadowCastersMoving) this.ctx.renderer.shadowMap.needsUpdate = true

    const oneShot = this.wakeFrames > 0
    if (oneShot) this.wakeFrames -= 1

    return oneShot || shadowCastersMoving || tubeLit || !this.highlightFade.isSettled()
  }

  /** Runs once, after a failed boot: a dead page must not swallow keys. */
  dispose(): void {
    this.teardown.abort()
    window.clearTimeout(this.noteTimer)
    this.setInputSuspended(true)
    this.stopScreen(false)
  }

  // ── Discovery ──────────────────────────────────────────────────────────────

  private discoverModels(): void {
    const unit = MainUnit.handles!
    this.crt = crtMonitorModule
    this.powerSwitchRest = unit.powerSwitch.position.z
    this.addSlot('A', unit.slotACoverPivot, unit.slotAMouth)
    this.addSlot('B', unit.slotBCoverPivot, unit.slotBMouth)

    this.ctx.scene.traverse((object) => {
      const { userData, parent } = object
      if (userData['keyboard']) this.keyboard = userData['keyboard'] as KeyboardModule
      if (userData['joystick']) this.joystick = userData['joystick'] as Joystick
      if (userData['partId'] === 'voltage-selector') {
        this.voltageSelector = object
        this.voltageRestX = object.position.x
      }
      // The keyboard and monitor cords. The mains cord loses its tube grid when built: it stays still.
      if (object instanceof THREE.Mesh && object.geometry instanceof THREE.TubeGeometry) {
        this.cables.push(new TubeCable(object.geometry))
      }
      // Every part of a cartridge carries the same tag: the outermost one is the cartridge.
      const romId = userData['romId'] as string | undefined
      if (romId === undefined || parent?.userData['romId'] === romId) return
      this.resting.push({
        id: romId,
        name: CARTRIDGE_MANIFEST.find(({ id }) => id === romId)?.nome ?? romId,
        slot: userData['slot'] as SlotId,
        object,
        position: object.position.clone(),
        quaternion: object.quaternion.clone(),
      })
    })
  }

  private addSlot(slot: SlotId, pivot: THREE.Object3D, mouth: THREE.Object3D): void {
    const { coverOpenAngle, coverPushAngle } = MainUnit.handles!
    this.slots.set(slot, {
      slot,
      pivot,
      mouth,
      openAngle: coverOpenAngle,
      pushAngle: coverPushAngle,
      flap: new HingeFlap(coverOpenAngle + 0.05),
      approach: new Spring({ omega: 13, zeta: 1 }),
      insertion: new CartridgeInsertion(),
      phase: 'vazio',
      cartridge: null,
      romId: null,
      pushing: false,
      resetArmed: false,
      releaseAfterReset: false,
      giving: false,
    })
  }

  // ── Pointer behaviour ──────────────────────────────────────────────────────

  private onHover(hit: PickHit | null): void {
    // Trocar de alvo muda realce e dica sem deixar mola ativa quando o fade já está saturado.
    this.markVisualDirty()
    this.hovered = hit && this.labelFor(hit)
    this.setHighlight(hit)
    const onCover = hit?.partId === 'slot-a-cover' || hit?.partId === 'slot-b-cover'
    this.hoveredCover = onCover ? slotOf(hit.partId) : null
    this.publish()
  }

  private onPress(hit: PickHit): void {
    this.markVisualDirty()
    switch (hit.partId) {
      case 'power-switch':
        this.powerSwitch.press()
        break
      case 'slot-a-cover':
      case 'slot-b-cover':
        this.pressCover(slotOf(hit.partId))
        break
      case 'keyboard-key':
        if (hit.keyCode !== undefined) this.pressKey(hit.keyCode)
        break
      case 'joystick-stick':
        this.stickTravel.set(0, 0)
        break
      case 'joystick-button-a':
        this.joystick?.setButton('a', true)
        // Fire = Espaço, a convenção MSX de teclado — também começa a partida.
        this.driveFromJoystick('Space', true)
        break
      case 'joystick-button-b':
        this.joystick?.setButton('b', true)
        break
      default:
        break
    }
  }

  private onDrag(hit: PickHit, dx: number, dy: number): void {
    // Horizontal travel drives every rotary/slider control; a full sweep is ~220 px.
    const delta = (dx - dy) / 220
    switch (hit.partId) {
      case 'joystick-stick':
        this.stickTravel.x += dx
        this.stickTravel.y -= dy
        this.tiltJoystick(clamp(this.stickTravel.x / 90, -1, 1), clamp(this.stickTravel.y / 90, -1, 1))
        break
      case 'crt-knob-brightness':
        this.crt?.setBrightness(this.crt.controls.brightness + delta)
        break
      case 'crt-knob-contrast':
        this.crt?.setContrast(this.crt.controls.contrast + delta)
        break
      case 'speaker-level-knob':
        this.speakerLevel = clamp01(this.speakerLevel + delta)
        // ±140° of usable sweep, like the real detented pot.
        hit.object.rotation.z = (0.5 - this.speakerLevel) * 2 * THREE.MathUtils.degToRad(140)
        break
      case 'voltage-selector':
        if (delta !== 0) this.setVoltage(delta > 0)
        break
      default:
        break
    }
  }

  private onRelease(hit: PickHit, dragged: boolean): void {
    this.markVisualDirty()
    switch (hit.partId) {
      case 'power-switch':
        this.powerSwitch.release()
        break
      case 'slot-a-cover':
      case 'slot-b-cover': {
        const rig = this.slots.get(slotOf(hit.partId))!
        if (rig.phase === 'inserido' && !dragged) this.ejectCartridge(rig.slot)
        else this.releaseCover(rig)
        break
      }
      case 'keyboard-key':
        if (hit.keyCode !== undefined) this.releaseKey(hit.keyCode)
        break
      case 'joystick-stick':
        this.tiltJoystick(0, 0)
        break
      case 'joystick-button-a':
        this.joystick?.setButton('a', false)
        this.driveFromJoystick('Space', false)
        break
      case 'joystick-button-b':
        this.joystick?.setButton('b', false)
        break
      case 'cartridge-a':
      case 'cartridge-b':
        if (!dragged) this.clickCartridge(hit)
        break
      case 'crt-screen':
        if (!dragged) this.focusScreen()
        break
      case 'voltage-selector':
        if (!dragged) this.setVoltage(!this.voltage240)
        break
      default:
        break
    }
    this.picker?.invalidate()
  }

  /** Hover text that depends on state — the userData label cannot know any of this. */
  private labelFor(hit: PickHit): string {
    switch (hit.partId) {
      case 'power-switch':
        return this.powerOn ? TXT.powerOffHint : TXT.powerOnHint
      case 'slot-a-cover':
      case 'slot-b-cover': {
        const { slot, phase } = this.slots.get(slotOf(hit.partId))!
        return `Compartimento ${slot} — ${phase === 'inserido' ? TXT.ejectHint : TXT.coverIsReset}`
      }
      case 'cartridge-a':
      case 'cartridge-b': {
        const name = this.resting.find(({ id }) => id === hit.romId)?.name ?? hit.label
        return `${name} — ${this.slotHolding(hit.romId) ? TXT.ejectHint : TXT.insertHint}`
      }
      default:
        return hit.label
    }
  }

  // ── Highlight ──────────────────────────────────────────────────────────────

  /** Keycaps answer by sinking and the screen is a picture, so neither lights up. */
  private setHighlight(hit: PickHit | null): void {
    const lit =
      hit?.object instanceof THREE.Mesh && hit.partId !== 'keyboard-key' && hit.partId !== 'crt-screen'
    this.highlighted = lit ? hit : null
    if (lit) this.highlight.geometry = hit.object.geometry
    this.highlightFade.target = lit ? 1 : 0
  }

  private stepHighlight(dt: number): void {
    const { highlight, highlighted } = this
    const level = clamp01(this.highlightFade.step(dt))
    highlight.material.opacity = level * 0.022
    highlight.visible = level >= 0.002
    if (!highlight.visible || highlighted === null) return

    const { object, instanceId } = highlighted
    highlight.matrix.copy(object.matrixWorld)
    if (object instanceof THREE.InstancedMesh && instanceId !== undefined) {
      const instance = new THREE.Matrix4()
      object.getMatrixAt(instanceId, instance)
      highlight.matrix.multiply(instance)
    }
    highlight.matrixWorldNeedsUpdate = true
  }

  // ── Power ──────────────────────────────────────────────────────────────────

  private stepPowerSwitch(dt: number): void {
    this.powerSwitch.step(dt)
    const button = MainUnit.handles?.powerSwitch
    if (button) button.position.z = this.powerSwitchRest - this.powerSwitch.travel

    // The contact makes part-way down, like every real momentary push switch.
    const fraction = this.powerSwitch.travel / this.powerSwitch.maxTravel
    if (!this.powerSwitchActuated && fraction > 0.7) {
      this.powerSwitchActuated = true
      this.setPower(!this.powerOn)
    } else if (this.powerSwitchActuated && fraction < 0.35) {
      this.powerSwitchActuated = false
    }
  }

  private get warmth(): number {
    return this.crt?.power.warmth ?? this.localWarmth
  }

  /**
   * O manche também É entrada: a deflexão vira setas para o MSX (o jogo e qualquer ROM que leia
   * cursores respondem — GTSTCK 0 os cobre). Há histerese: entra em ±0,5 e só solta abaixo de
   * ±0,35 — sem isso a mola do manche oscilando no limiar metralharia pressiona/solta na matriz
   * de teclado. Duas setas simultâneas formam as diagonais legítimas do GTSTCK.
   */
  private tiltJoystick(x: number, y: number): void {
    this.joystick?.setDirection(x, y)
    const deflection = { ArrowRight: x, ArrowLeft: -x, ArrowUp: y, ArrowDown: -y }
    for (const [code, value] of Object.entries(deflection)) {
      const held = this.joystickKeys.has(code)
      const wanted = value > (held ? 0.35 : 0.5)
      if (wanted !== held) this.driveFromJoystick(code, wanted)
    }
  }

  private driveFromJoystick(code: string, down: boolean): void {
    if (this.inputSuspended) return
    if (down) this.joystickKeys.add(code)
    else this.joystickKeys.delete(code)
    this.driveMsxKey(code, 'joystick', down)
  }

  /**
   * Acorda o loop para uma mutação que nenhuma mola reporta. `movesShadowCasters` também
   * redesenha o atlas de sombra congelado no próximo render.
   */
  private markVisualDirty(movesShadowCasters = false): void {
    this.wakeFrames = 2
    if (movesShadowCasters) this.ctx.renderer.shadowMap.needsUpdate = true
  }

  setPower(on: boolean): void {
    if (this.powerOn === on) return
    this.powerOn = on
    this.crt?.setPower(on)
    this.keyboard?.setInUse(on)
    this.shakeCables(on ? 0.02 : 0.012)

    if (on) {
      void this.bootScreen()
    } else {
      this.releaseAllKeys()
      this.stopScreen()
    }
    this.publish()
  }

  // ── Emulator ───────────────────────────────────────────────────────────────

  /** The emulator, while it is on and past its boot. */
  private get liveScreen(): ScreenPipeline | null {
    return this.powerOn && this.screenRunning ? this.screen : null
  }

  private async bootScreen(): Promise<void> {
    const boot = new AbortController()
    this.screenBoot = boot
    try {
      await this.startScreen(boot.signal)
    } finally {
      // WebMSX may still be loading with this signal: once booted, only `stop()` may end it.
      if (this.screenBoot === boot) this.screenBoot = null
    }
  }

  private async startScreen(signal: AbortSignal): Promise<void> {
    const source = this.screen ?? (await this.connectScreen(signal))
    if (source === null) return
    try {
      await source.start(signal)
    } catch (error) {
      if (signal.aborted) return
      console.warn(`[Interactions] fonte de vídeo "${source.kind}" recusou iniciar:`, error)
      this.setNote(TXT.emulatorMissing, true)
      // One that has worked before may start next time.
      if (this.screenReady) return
      this.screen = null
      source.dispose()
      this.publish()
      return
    }
    if (signal.aborted) return

    this.emulator = source.kind
    this.screenReady = true
    this.screenRunning = true
    for (const rig of this.slots.values()) {
      const wanted = rig.phase === 'inserido' ? rig.romId : null
      const applied = this.appliedCartridges.get(rig.slot)
      if (applied === wanted) continue
      if (applied) {
        source.ejectCartridge(rig.slot)
        this.appliedCartridges.set(rig.slot, null)
      }
      if (wanted !== null) await this.applyCartridge(rig)
      if (signal.aborted) return
    }
    this.publish()
  }

  /**
   * Builds the video pipeline and points the tube at it, once: its texture keeps its identity
   * while the emulators swap underneath. `null` when the boot was aborted or the import failed.
   */
  private async connectScreen(signal: AbortSignal): Promise<ScreenPipeline | null> {
    let source: ScreenPipeline
    try {
      // Dynamic, so the emulator chunk is fetched on first power-on, never at page load (SPEC §10).
      const { ScreenPipeline } = await import('../emulator/index.ts')
      if (signal.aborted) return null
      source = new ScreenPipeline({
        renderer: this.ctx.renderer,
        // Slots vazios ficam no BASIC procedural; o WebMSX entra quando há cartucho.
        // Sem isto o C-BIOS abre em "No cartridge found" e o teclado não faz nada.
        webMsxNeedsCartridge: true,
        // Falhas do WebMSX (CDN, SRI, tempo, canvas) e do tubo. Sem isto o HUD mostrava
        // "MSX BASIC · interno" com um cartucho inserido, sem motivo.
        onNotice: (message) => {
          if (this.screen === source) this.setNote(message, true)
        },
      })
    } catch (error) {
      console.error('[Interactions] o módulo de vídeo falhou ao importar:', error)
      if (!signal.aborted) this.setNote(TXT.emulatorMissing, true)
      return null
    }

    // Connected before startup settles: `update()` drives it from now on, so the procedural
    // route becomes visible at 500 ms while WebMSX may still promote on its own.
    this.screen = source
    this.emulator = source.kind
    this.crt?.setScreenTexture(source.texture)
    // ROM local carregada com a máquina desligada: aplica agora que há pipeline.
    if (this.pendingLocalRom !== null) source.setLocalRom(this.pendingLocalRom)
    this.publish()
    return source
  }

  /**
   * A pipeline that reached a usable route owns a one-shot WebMSX room, so it is retained for the
   * next power-on. A still-pending one has no reusable contract: it is disposed, so that no stale
   * startup or late promotion can publish behind the dark CRT.
   */
  private stopScreen(retain = this.screenReady): void {
    this.screenGeneration += 1
    this.screenBoot?.abort()
    this.screenRunning = false
    const source = this.screen
    if (!retain) this.screen = null
    attempt('falha ao parar a fonte de vídeo', () => (retain ? source?.stop() : source?.dispose()))
  }

  // ── Reset ──────────────────────────────────────────────────────────────────

  /** Soft reset. Pushes a slot cover in, exactly as the hardware requires. */
  reset(): void {
    const free = this.freeSlot()
    if (free === undefined) this.setNote(TXT.resetBlocked)
    else this.pressCover(free, true)
  }

  private fireReset(): void {
    const screen = this.liveScreen
    if (screen === null) {
      this.setNote(this.powerOn ? TXT.emulatorStarting : TXT.resetPowerOff)
      return
    }
    if (!attempt('a fonte de vídeo não aceitou o reinício', () => screen.reset())) return
    this.releaseAllKeys()
    this.shakeCables(0.008)
    this.setNote(TXT.resetDone)
  }

  // ── Cartridge slot covers ──────────────────────────────────────────────────

  private pressCover(slot: SlotId, releaseAfterReset = false): void {
    const rig = this.slots.get(slot)!
    if (rig.phase !== 'vazio') return
    if (rig.pushing) {
      if (!releaseAfterReset) rig.releaseAfterReset = false
      return
    }
    rig.pushing = true
    rig.giving = false
    rig.resetArmed = true
    rig.releaseAfterReset = releaseAfterReset
    rig.flap.drive(rig.pushAngle)
  }

  /** Hands the flap back to gravity and its return spring — it slaps shut and bounces. */
  private releaseCover(rig: SlotRig): void {
    if (!rig.pushing) return
    rig.pushing = false
    rig.resetArmed = false
    rig.flap.release()
  }

  // ── Cartridges ─────────────────────────────────────────────────────────────

  /** The slot this cartridge is in, or moving into or out of. */
  private slotHolding(romId: string | undefined): SlotId | undefined {
    return [...this.slots.values()].find((rig) => rig.romId === romId)?.slot
  }

  /** An empty slot: `preferred`, if it is one. */
  private freeSlot(preferred: SlotId = 'A'): SlotId | undefined {
    const order: SlotId[] = preferred === 'A' ? ['A', 'B'] : ['B', 'A']
    return order.find((slot) => this.slots.get(slot)?.phase === 'vazio')
  }

  private clickCartridge(hit: PickHit): void {
    const held = this.slotHolding(hit.romId)
    const free = this.freeSlot(slotOf(hit.partId))
    if (held !== undefined) this.ejectCartridge(held)
    else if (free !== undefined) this.insertCartridge(free, hit.romId)
    else this.setNote(TXT.slotOccupied)
  }

  /** Without a `romId`, takes the slot's own cartridge or whichever is on the desk. */
  insertCartridge(slot: SlotId, romId?: string): void {
    const rig = this.slots.get(slot)!
    // Um cartucho saindo ainda ocupa o compartimento até pousar na mesa.
    if (rig.phase !== 'vazio') {
      this.setNote(TXT.slotOccupied)
      return
    }

    const onDesk = this.resting.filter(({ id }) => this.slotHolding(id) === undefined)
    const cartridge =
      romId === undefined
        ? (onDesk.find((entry) => entry.slot === slot) ?? onDesk[0])
        : onDesk.find(({ id }) => id === romId)
    if (cartridge === undefined) {
      this.setNote(romId === undefined ? TXT.cartridgeNone : TXT.cartridgeBusy)
      return
    }

    this.releaseCover(rig)
    rig.cartridge = cartridge
    rig.romId = cartridge.id
    rig.phase = 'entrando'
    rig.approach.target = 1
    rig.insertion.reset()
    rig.flap.drive(rig.openAngle)
    this.orbit?.notifyInteraction()
    this.publish()
  }

  ejectCartridge(slot: SlotId): void {
    const rig = this.slots.get(slot)!
    if (!holds(rig)) return
    this.startLeaving(rig)
    const screen = this.liveScreen
    if (
      screen !== null &&
      attempt('a fonte de vídeo não aceitou a ejeção', () => screen.ejectCartridge(slot))
    ) {
      this.appliedCartridges.set(slot, null)
    }
    this.publish()
  }

  /** Opens the flap and slides the cartridge out; {@link stepSlots} carries it home. */
  private startLeaving(rig: SlotRig): void {
    rig.phase = 'saindo'
    rig.flap.drive(rig.openAngle)
    rig.insertion.push(0)
  }

  toggleCartridge(slot: SlotId, romId?: string): void {
    if (holds(this.slots.get(slot)!)) this.ejectCartridge(slot)
    else this.insertCartridge(slot, romId)
  }

  /**
   * Instala uma ROM do computador do usuário no cartucho preto genérico e o insere ou
   * recarrega. O arquivo nunca sai do navegador. Retorna `false`, com nota no HUD, se o
   * arquivo não parecer uma ROM de MSX.
   */
  loadLocalRom(bytes: Uint8Array, fileName: string): boolean {
    // Validação mínima, com recusa honesta: teto de tamanho e a assinatura "AB"
    // num dos layouts que o WebMSX aceita (header em 0, 0x4000 ou 0x8000 — há
    // imagens de 32–64 KB com a página inteira e dumps pequenos legítimos).
    // Formato/mapper é decisão do emulador: recusas legítimas dele voltam pelo
    // caminho `cartridgeRejected` existente.
    if (bytes.length > LOCAL_ROM_MAX_BYTES) {
      this.setNote(TXT.romTooBig, true)
      return false
    }
    const signed = [0, 0x4000, 0x8000].some(
      (offset) => bytes[offset] === 0x41 && bytes[offset + 1] === 0x42,
    )
    if (bytes.length < 0x10 || !signed) {
      this.setNote(TXT.romInvalid, true)
      return false
    }

    // A máquina NASCE desligada e `screen` só existe depois do primeiro ligar —
    // a ROM fica armada aqui e é aplicada quando o pipeline subir.
    this.pendingLocalRom = bytes
    this.screen?.setLocalRom(bytes)

    // Cartucho preto já no compartimento: recarrega o conteúdo na fonte viva.
    // Fora dele: insere fisicamente no primeiro compartimento livre. Se não der
    // (mesa vazia ou slots ocupados), a ROM fica armada para a próxima inserção.
    const seated = [...this.slots.values()].find((rig) => rig.romId === 'preto-generico' && holds(rig))
    const free = this.freeSlot()
    if (seated === undefined) {
      if (free !== undefined) this.insertCartridge(free, 'preto-generico')
    } else if (this.liveScreen !== null && seated.phase === 'inserido') {
      void this.applyCartridge(seated)
    } else {
      // A fonte retida ainda guarda os bytes antigos: o próximo sync reinsere.
      this.appliedCartridges.set(seated.slot, null)
    }

    const status = this.screen?.kind === 'webmsx' ? TXT.romSelected : TXT.romNeedsEmulator
    this.setNote(`“${fileName}” — ${status}`)
    return true
  }

  /** Publica a recusa de um arquivo que o HUD descartou antes de ler os bytes. */
  rejectLocalRom(reason: 'too-big' | 'unreadable'): void {
    this.setNote(reason === 'too-big' ? TXT.romTooBig : TXT.romUnreadable, true)
  }

  private stepSlots(dt: number): void {
    for (const rig of this.slots.values()) {
      this.stepHoverGive(rig)
      rig.flap.step(dt)
      rig.pivot.rotation.x = rig.flap.angle

      // Reset trips at the bottom of the push, not on release — that is where the
      // switch under the flap actually closes.
      if (rig.resetArmed && rig.flap.angle > rig.pushAngle * 0.9) {
        rig.resetArmed = false
        this.fireReset()
        // A synthetic press waits for the switch, even when frames stall.
        if (rig.releaseAfterReset) this.releaseCover(rig)
      }

      const { cartridge } = rig
      if (cartridge === null) continue
      rig.approach.step(dt)
      if (rig.phase === 'entrando' && rig.approach.value > 0.985) rig.insertion.push(1)
      rig.insertion.step(dt)

      if (rig.insertion.consumeSeated() && rig.phase === 'entrando') this.onCartridgeSeated(rig)
      if (rig.phase === 'saindo' && rig.insertion.u < 0.02) rig.approach.target = 0
      if (rig.phase === 'saindo' && rig.approach.value < 0.02) this.onCartridgeHome(rig, cartridge)
      else this.placeCartridge(rig, cartridge)
    }
  }

  /**
   * The main hover cue on a *mechanical* part is not a glow — it is the part giving under the
   * finger. An empty slot's cover flexes in half a degree, which reads at once as "this pushes".
   * It waits for the flap to be at rest: hovering again mid-rebound would otherwise cancel the
   * bounce the cover makes when it slaps shut, the best half-second of the whole gesture.
   */
  private stepHoverGive(rig: SlotRig): void {
    const wants = rig.slot === this.hoveredCover && !rig.pushing && rig.phase === 'vazio'
    if (wants === rig.giving || (wants && rig.flap.moving)) return
    rig.giving = wants
    if (wants) rig.flap.drive(rig.pushAngle * 0.05)
    else if (!rig.pushing && rig.phase === 'vazio') rig.flap.release()
  }

  private onCartridgeSeated(rig: SlotRig): void {
    rig.phase = 'inserido'
    // A seated cartridge holds the flap open with no give at all.
    rig.flap.block(rig.openAngle)
    this.shakeCables(0.01)
    if (this.liveScreen !== null) void this.applyCartridge(rig)
    this.picker?.invalidate()
    this.publish()
  }

  private onCartridgeHome(rig: SlotRig, { object, position, quaternion }: RestingCartridge): void {
    object.position.copy(position)
    object.quaternion.copy(quaternion)
    rig.cartridge = null
    rig.romId = null
    rig.phase = 'vazio'
    rig.insertion.reset()
    rig.approach.snap(0)
    rig.flap.release()
    this.picker?.invalidate()
    this.publish()
  }

  private async applyCartridge(rig: SlotRig): Promise<void> {
    const { screen, screenGeneration } = this
    const { romId } = rig
    if (screen === null || romId === null) return
    const isCurrent = (): boolean =>
      screenGeneration === this.screenGeneration && rig.phase === 'inserido' && rig.romId === romId
    try {
      await screen.insertCartridge(rig.slot, romId)
    } catch (error) {
      if (isAbortError(error) || !isCurrent()) return
      console.warn('[Interactions] o emulador recusou o cartucho:', error)
      this.startLeaving(rig)
      this.setNote(TXT.cartridgeRejected, true)
      this.picker?.invalidate()
      return
    }
    if (isCurrent()) this.appliedCartridges.set(rig.slot, romId)
  }

  /**
   * Pose the cartridge for this frame: an arced lift from the desk to the mouth, then a
   * straight slide down the rails with the wobble the insertion physics produced.
   */
  private placeCartridge(
    { mouth, approach, insertion }: SlotRig,
    { object, position, quaternion }: RestingCartridge,
  ): void {
    const parent = object.parent!
    mouth.getWorldPosition(this.scratchPos)
    mouth.getWorldQuaternion(this.scratchMouthQuat)
    // Insertion axis: −Z of the mouth frame, pointing into the machine. At u = 0 the
    // nose just touches the mouth; at u = 1 it has travelled the full insertion depth.
    const { noseFrontZ, insertionDepth } = CARTRIDGE_DIMENSIONS
    this.scratchAxis.set(0, 0, -1).applyQuaternion(this.scratchMouthQuat)
    this.scratchPos.addScaledVector(this.scratchAxis, -noseFrontZ - insertion.u * insertionDepth)

    const ease = smooth01(approach.value)
    object.position.copy(position).lerp(parent.worldToLocal(this.scratchPos), ease)
    // Lift over the desk on the way across, so the shell never scrapes the top.
    object.position.y += Math.sin(Math.PI * ease) * 0.028

    parent.getWorldQuaternion(this.scratchLocalQuat).invert().multiply(this.scratchMouthQuat)
    object.quaternion.copy(quaternion).slerp(this.scratchLocalQuat, ease)

    if (insertion.u > 0.001) {
      // Rails have slop: the shell rolls and yaws a little as it seats.
      object.rotateZ(insertion.wobbleRoll)
      object.rotateY(insertion.wobbleYaw)
    }
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────

  pressKey(code: string, owner = '3d'): void {
    if (this.inputSuspended) return
    const rig = this.keyRigs.get(code) ?? {
      travel: new KeycapTravel(),
      actuated: false,
      owners: new Set<string>(),
      tapTimer: 0,
      holdUntil: 0,
    }
    const held = rig.owners.size > 0
    rig.owners.add(owner)
    if (held) return
    this.pendingKeys.push(code)
    rig.travel.press()
    this.keyRigs.set(code, rig)
    this.keyboard?.pressKey(code)
    this.orbit?.notifyInteraction()
  }

  releaseKey(code: string, owner = '3d', cancelled = false): void {
    const rig = this.keyRigs.get(code)
    if (!rig?.owners.delete(owner) || rig.owners.size > 0) return
    if (cancelled) {
      const last = this.pendingKeys.lastIndexOf(code)
      if (last !== -1) this.pendingKeys.splice(last, 1)
    }
    rig.travel.release()
    this.keyboard?.releaseKey(code)
  }

  tapKey(code: string): void {
    // A second scripted tap ends the first stroke, without releasing other sources.
    this.releaseKey(code, 'tap')
    this.pressKey(code, 'tap')
    const rig = this.keyRigs.get(code)
    if (!rig) return
    window.clearTimeout(rig.tapTimer)
    rig.tapTimer = window.setTimeout(() => {
      if (this.keyRigs.get(code) === rig) this.releaseKey(code, 'tap')
    }, 90)
  }

  private stepKeys(dt: number): void {
    const now = performance.now()
    for (const [code, rig] of this.keyRigs) {
      const fraction = rig.travel.step(dt) / rig.travel.maxTravel
      const held = rig.owners.size > 0

      const pending = this.pendingKeys.includes(code)
      if (now < rig.holdUntil) continue
      if (rig.actuated && (pending || (!held && fraction < 0.35))) {
        rig.actuated = false
        rig.holdUntil = now + 20
        this.driveMsxKey(code, 'rig', false)
      }

      if (!held && !rig.actuated && !pending && !rig.travel.moving) {
        this.keyRigs.delete(code)
      }
    }

    // Preserve the order across caps. A second A must reach BASIC before Enter,
    // even if both taps finished while the first A was still held for a scan.
    while (this.pendingKeys.length) {
      const code = this.pendingKeys[0]!
      const rig = this.keyRigs.get(code)
      if (!rig || rig.actuated || now < rig.holdUntil) break
      if (rig.owners.size && rig.travel.travel <= 0.6 * rig.travel.maxTravel) break
      this.pendingKeys.shift()
      rig.actuated = true
      rig.holdUntil = now + MIN_KEY_HOLD_MS
      this.driveMsxKey(code, 'rig', true)
    }
  }

  private sendKey(code: string, down: boolean): void {
    attempt('a fonte de vídeo recusou a tecla', () => this.liveScreen?.sendKey(code, down))
  }

  /**
   * Posse agregada de uma tecla do MSX entre fontes independentes (rig de tecla
   * física/3D e manche). A tecla desce na PRIMEIRA fonte e só sobe quando a
   * ÚLTIMA solta — sem isto, centrar o manche soltava uma seta que o teclado
   * físico ainda segurava, e vice-versa (mesma colisão para o Espaço do botão A).
   */
  private driveMsxKey(code: string, source: 'rig' | 'joystick', down: boolean): void {
    const owners = this.msxKeyOwners.get(code) ?? new Set()
    const wasDown = owners.size > 0
    if (down) owners.add(source)
    else owners.delete(source)
    this.msxKeyOwners.set(code, owners)
    const isDown = owners.size > 0
    if (isDown !== wasDown) this.sendKey(code, isDown)
  }

  setInputSuspended(suspended: boolean): void {
    this.releaseAllKeys()
    this.inputSuspended = suspended
  }

  private releaseAllKeys(): void {
    // A tecla física pode continuar pressionada após reset/power-off/blur. Preserve a
    // posse DOM até keyup para engolir repeats, mas permita um novo keydown não-repeat.
    for (const owned of this.physicalKeys.values()) owned.released = true
    for (const [code, rig] of this.keyRigs) {
      if (rig.owners.size > 0) this.keyboard?.releaseKey(code)
      if (rig.actuated) this.driveMsxKey(code, 'rig', false)
    }
    this.keyRigs.clear()
    this.pendingKeys.length = 0
    // Setas do manche não passam pelos rigs de tecla — soltar explicitamente,
    // senão um blur no meio do arrasto deixa o MSX com a direção presa.
    for (const code of this.joystickKeys) this.driveFromJoystick(code, false)
  }

  /** Map a physical key event onto a cap this machine actually has. */
  private resolveKey({ key, code }: KeyboardEvent): string | undefined {
    const caps = this.keyboard?.keyCodes ?? []
    return [KEY_BY_CHARACTER[key], code, KEY_BY_CODE[code]].find(
      (candidate) => candidate !== undefined && caps.includes(candidate),
    )
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const owned = this.physicalKeys.get(event.code)
    if (owned !== undefined && (event.repeat || !owned.released)) {
      if (SWALLOW.has(owned.code)) event.preventDefault()
      event.stopPropagation()
      return
    }
    this.physicalKeys.delete(event.code)
    if (isBrowserControl(event.target, event.code)) return
    if (event.ctrlKey || event.metaKey) return

    // Alt is the shortcut namespace (and L GRA / R GRA on the MSX, which still pass).
    if (event.altKey && event.code !== 'AltLeft' && event.code !== 'AltRight') {
      if (event.defaultPrevented || event.repeat) return
      if (this.handleShortcut(event.code)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (event.repeat) return

    const code = this.resolveKey(event)
    if (code === undefined) return
    // Only swallow what the *browser* would otherwise steal (scroll, focus, back).
    if (SWALLOW.has(code)) event.preventDefault()
    // Stop the emulator's own global handler from injecting the same key a second time:
    // `ScreenSource.sendKey` is the one documented path in, and this is it.
    event.stopPropagation()
    this.physicalKeys.set(event.code, { code, released: false })
    this.pressKey(code, `physical:${event.code}`)
  }

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    const owned = this.physicalKeys.get(event.code)
    if (owned === undefined) return
    this.physicalKeys.delete(event.code)
    event.stopPropagation()
    if (!owned.released) this.releaseKey(owned.code, `physical:${event.code}`)
  }

  private readonly shortcuts: Readonly<Record<string, () => void>> = {
    KeyL: () => this.setPower(!this.powerOn),
    KeyR: () => this.reset(),
    KeyA: () => this.toggleCartridge('A'),
    KeyB: () => this.toggleCartridge('B'),
    KeyV: () => this.resetView(),
    KeyW: () => this.setWireframe(!this.wireframeOn),
    KeyX: () => this.setXRay(!this.xrayOn),
    KeyG: () => this.setAutoRotate(!this.autoRotate),
  }

  /** Runs what Alt + `code` does. Returns `false` if it does nothing. */
  handleShortcut(code: string): boolean {
    const run = this.shortcuts[code]
    run?.()
    return run !== undefined
  }

  // ── Display modes ──────────────────────────────────────────────────────────

  setWireframe(on: boolean): void {
    if (this.wireframeOn === on) return
    this.wireframeOn = on
    this.applyDisplayMode()
  }

  setXRay(on: boolean): void {
    if (this.xrayOn === on) return
    this.xrayOn = on
    this.applyDisplayMode()
  }

  private applyDisplayMode(): void {
    if (this.solidLooks.size === 0) this.recordSolidLooks()
    for (const [material, solid] of this.solidLooks) {
      const { opacity } = solid
      const xray = { transparent: true, opacity: opacity * 0.22, depthWrite: false, side: THREE.DoubleSide }
      Object.assign(material, this.xrayOn ? xray : solid)
      if ('wireframe' in material) material.wireframe = this.wireframeOn
    }
    this.markVisualDirty(true)
    this.publish()
  }

  private recordSolidLooks(): void {
    this.ctx.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      for (const material of [object.material as THREE.Material | THREE.Material[]].flat()) {
        // The phosphor is the picture, not a surface — it never joins a display mode.
        if (material instanceof THREE.MeshBasicMaterial) continue
        const { transparent, opacity, depthWrite, side } = material
        this.solidLooks.set(material, { transparent, opacity, depthWrite, side })
      }
    })
  }

  // ── View ───────────────────────────────────────────────────────────────────

  focusScreen(): void {
    const screen = this.crt?.screenMesh
    if (!screen || !this.orbit) return
    this.setAutoRotate(false)
    this.orbit.frameScreen(new THREE.Box3().setFromObject(screen))
    this.orbit.notifyInteraction()
  }

  resetView(): void {
    this.orbit?.resetPose(false)
    this.orbit?.notifyInteraction()
  }

  setAutoRotate(on: boolean): void {
    if (this.autoRotate === on) return
    this.autoRotate = on
    this.orbit?.setAutoRotate(on)
    this.publish()
  }

  // ── Misc hardware ──────────────────────────────────────────────────────────

  private setVoltage(on240: boolean): void {
    if (this.voltage240 === on240) return
    this.voltage240 = on240
    this.voltageSelector!.position.x = this.voltageRestX + (on240 ? 0.0028 : 0)
    // Escrita direta de transformação: sem isto o seletor só apareceria movido no
    // próximo quadro que outra coisa acordasse.
    this.markVisualDirty(true)
  }

  private shakeCables(strength: number): void {
    const impulse = new THREE.Vector3(0, -strength, strength * 0.35)
    for (const cable of this.cables) cable.disturb(impulse)
  }

  // ── State ──────────────────────────────────────────────────────────────────

  get cartridges(): readonly CartridgeOption[] {
    return this.resting
  }

  getState(): InteractionsState {
    return this.snapshot
  }

  private takeSnapshot(): InteractionsState {
    const inSlot = (slot: SlotId): CartridgeOption | null => {
      const rig = this.slots.get(slot)
      if (!rig?.cartridge || !holds(rig)) return null
      return { id: rig.cartridge.id, name: rig.cartridge.name }
    }

    return {
      power: { on: this.powerOn, warmth: this.warmth },
      slotA: inSlot('A'),
      slotB: inSlot('B'),
      wireframe: this.wireframeOn,
      xray: this.xrayOn,
      autoRotate: this.autoRotate,
      emulator: this.screen && this.emulator,
      hovered: this.hovered,
      note: this.note?.text ?? null,
      // Present only when it is real: the HUD keys its alert colour off the field, not its value.
      ...(this.note?.isError && { error: this.note.text }),
    }
  }

  subscribe(listener: (state: InteractionsState) => void): () => void {
    this.listeners.add(listener)
    this.notify(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(): void {
    this.snapshot = this.takeSnapshot()
    for (const listener of this.listeners) this.notify(listener)
  }

  private notify(listener: (state: InteractionsState) => void): void {
    attempt('assinante falhou', () => listener(this.snapshot))
  }

  private setNote(text: string, isError = false): void {
    window.clearTimeout(this.noteTimer)
    this.note = { text, isError }
    this.publish()
    this.noteTimer = window.setTimeout(() => {
      this.note = null
      this.publish()
    }, isError ? 9000 : 5200)
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Build the interaction layer and expose its handle to capture tools. */
export function createInteractions(ctx: AppContext): Interactions {
  const interactions = new Interactions(ctx)
  window.__msxInteractions = interactions
  return interactions
}
