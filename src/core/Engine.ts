import * as THREE from 'three'
import type { MaterialLibrary, ModuleContext, SceneModule } from './types'
import { CameraRig } from './CameraRig'

/**
 * Renderer, scene, camera rig, clock, module registry and frame loop. Owns nothing visual: every
 * piece of the machine arrives as a {@link SceneModule}, and post-processing as a pipeline.
 */

/**
 * Rendered frames the loop always presents before it is allowed to sleep. Covers the
 * two-tick ready handshake and every render-coupled warm-up that counts *presented*
 * frames — the Desk reads its contact shadows on rendered frame 8.
 */
const WARM_FRAMES = 12
const TARGET_PRESENTATION_MS = 1000 / 60
const MAX_DRAWING_BUFFER_PIXELS = 2560 * 1440
/**
 * Longest step one frame may simulate. Modules integrate all of it, so motion keeps real
 * time down to 4 fps. Past that (a restored tab, a breakpoint) time is dropped, not replayed.
 */
const MAX_FRAME_SECONDS = 1 / 4

/** Presents the scene. */
interface RenderPipeline {
  render(deltaTime: number): void
  /** In drawing-buffer pixels. */
  setSize(width: number, height: number): void
  dispose(): void
}

/**
 * What modules actually receive. Structurally a {@link ModuleContext}, plus the engine
 * and camera rig for the interaction / UI layers that need to drive the view.
 */
export interface AppContext extends ModuleContext {
  readonly engine: Engine
  readonly cameraRig: CameraRig
}

/** Report whether the browser can give us a WebGL2 context at all. */
export function isWebGL2Available(): boolean {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (gl === null) return false
    // Solta o contexto já: navegadores limitam contextos vivos e, no limite, descartam
    // o mais antigo — que pode ser o da cena.
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}

/** A listener that throws must not stop the loop. */
function notify<A extends unknown[]>(what: string, callbacks: readonly ((...args: A) => void)[], ...args: A): void {
  for (const callback of callbacks) {
    try {
      callback(...args)
    } catch (error) {
      console.error(`[Engine] callback de ${what} falhou:`, error)
    }
  }
}

export class Engine {
  readonly renderer: THREE.WebGLRenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  private readonly timer = new THREE.Timer()
  readonly cameraRig: CameraRig
  readonly container: HTMLElement

  /** Permanent devicePixelRatio ceiling. */
  private maxPixelRatio = 2
  private readonly modules: SceneModule[] = []
  private readonly groups = new Map<SceneModule, THREE.Group>()
  private readonly mutedUpdates = new Set<SceneModule>()

  private appContext: AppContext | null = null
  private pipeline: RenderPipeline | null = null

  private rafId = 0
  private running = false
  private frames = 0
  private pendingReady = false
  private ready = false
  private renderFailed = false
  private contextLost = false
  private onInterrupted: (() => void) | null = null
  /** Frames explicitly requested by `requestRender` that must still be presented. */
  private framesRequested = 0
  private lastRafAt = 0
  private presentationBudgetMs = TARGET_PRESENTATION_MS
  private presentationRateLimited = true
  private presentedAt = 0
  /** Reversible resolution cap owned by the adaptive-quality controller. */
  private adaptivePixelRatioCap: number | null = null
  /** Last presented camera state; a change means the frame must be presented. */
  private readonly cameraSnapshot = new Float64Array(32)
  private cameraSnapshotValid = false
  private readonly readyCallbacks: Array<() => void> = []
  private readonly resizeCallbacks: Array<(w: number, h: number, dpr: number) => void> = []
  private readonly frameCallbacks: Array<(dt: number, elapsed: number, willRender: boolean) => void> = []

  private dprQuery: MediaQueryList | null = null
  private disposed = false

  constructor(container: HTMLElement) {
    this.container = container

    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-label', 'Cena 3D do Gradiente Expert XP-800')
    this.container.appendChild(canvas)

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // SMAA smooths edges in the post-processing chain.
      antialias: false,
      powerPreference: 'high-performance',
    })
    // 0,72 permanece como calibração global: após mudanças posteriores de iluminação,
    // a medição atual é rgb(172,169,162), abaixo do alvo rgb(184,181,172). Exposição 1,0
    // acerta as capas mas superexpõe o conjunto; corrija a distribuição de luz com
    // tune-case/tune-exposure, não este valor isoladamente (SPEC §6, MEMORY).
    this.renderer.toneMappingExposure = 0.72
    this.renderer.shadowMap.enabled = true
    // A cena é estática quase sempre, mas com `autoUpdate` o three redesenha o atlas de
    // sombra inteiro TODO quadro — medidos 94 draw calls/quadro (18% do total) parados.
    // Congelado, quem move geometria projetora levanta `shadowMap.needsUpdate` no quadro
    // em que escreve a transformação (contrato em types.ts). Invariante: o flag é
    // consumido pelo PRIMEIRO `renderer.render()` depois de setado, então o RenderPass
    // da cena precisa continuar sendo o primeiro passe do composer — `start()` re-arma o
    // flag porque o aquecimento do boot renderiza com a cena parcialmente oculta.
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.setClearColor(0x08080a, 1)
    // Um contexto restaurado volta com todos os render targets vazios: sombra e quadro
    // precisam ser redesenhados ou a cena congelada fica preta.
    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x08080a)

    // 30° is a product-photography lens, not a game camera.
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 60)
    this.camera.name = 'camera-principal'
    this.scene.add(this.camera)

    this.cameraRig = new CameraRig(this.camera, canvas)

    this.attachResize()
    this.handleResize()
  }

  // ── Materials & context ─────────────────────────────────────────────────────

  /** Must be called before the first {@link register}. */
  setMaterials(materials: MaterialLibrary): void {
    const { scene, renderer, camera, cameraRig } = this
    this.appContext = { scene, renderer, camera, materials, engine: this, cameraRig }
  }

  get context(): AppContext {
    if (!this.appContext) {
      throw new Error('Engine: biblioteca de materiais ausente — chame setMaterials() antes de registrar módulos.')
    }
    return this.appContext
  }

  // ── Module registry ─────────────────────────────────────────────────────────

  /**
   * Build a module and add its group to the scene. Rejects if `build()` throws —
   * callers are expected to catch so a single broken module cannot blank the scene.
   */
  async register(module: SceneModule): Promise<THREE.Group> {
    const refuseIfDisposed = (): void => {
      if (this.disposed) throw new Error(`Engine: registro de "${module.name}" cancelado pelo descarte.`)
    }
    refuseIfDisposed()
    let group: THREE.Group
    try {
      group = await module.build(this.context)
      refuseIfDisposed()
    } catch (error) {
      this.disposeModule(module)
      throw error
    }
    group.name ||= module.name
    this.scene.add(group)
    this.modules.push(module)
    this.groups.set(module, group)
    return group
  }

  get moduleNames(): readonly string[] {
    return this.modules.map((m) => m.name)
  }

  // ── Presentation ────────────────────────────────────────────────────────────

  setPipeline(pipeline: RenderPipeline): void {
    const { width, height } = this.renderer.domElement
    pipeline.setSize(width, height)
    this.pipeline = pipeline
    this.requestRender(2)
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  start(): void {
    if (this.running || this.disposed) return
    this.running = true
    this.lastRafAt = 0
    this.presentationBudgetMs = TARGET_PRESENTATION_MS
    // O aquecimento do boot renderiza com a cena parcialmente revelada e consome o
    // needsUpdate inicial — o primeiro quadro real precisa de um atlas completo.
    this.renderer.shadowMap.needsUpdate = true
    // Recomeça o delta: o tempo parado não vira um passo longo.
    this.timer.reset()
    this.rafId = requestAnimationFrame(this.tick)
  }

  /**
   * Garante que os próximos `frames` quadros sejam apresentados mesmo com a cena
   * assentada. É o canal de acordar para mutações que o loop não enxerga: mudanças
   * externas via `window.__msx` (exposição, efeitos, visibilidade de objetos),
   * resize, restauração de contexto.
   */
  requestRender(frames = 1): void {
    this.framesRequested = Math.max(this.framesRequested, Math.max(1, Math.floor(frames)))
  }

  /** Desliga o teto de 60 Hz durante medições de custo bruto em `tools/profile.mjs`. */
  setPresentationRateLimited(enabled: boolean): void {
    this.presentationRateLimited = enabled
    this.presentationBudgetMs = TARGET_PRESENTATION_MS
    this.requestRender(2)
  }

  /**
   * Teto de pixel ratio REVERSÍVEL, de posse do controlador de qualidade adaptativa.
   * Compõe com `maxPixelRatio` (o teto permanente do caso software-renderer) por
   * `min()`; `null` remove o teto. Passa pelo mesmo `handleResize` de sempre — o único
   * caminho de resize que o postprocessing atravessa sem reter viewport velho.
   */
  setAdaptivePixelRatioCap(limit: number | null): void {
    const next = limit === null ? null : Math.max(0.25, limit)
    if (next === this.adaptivePixelRatioCap) return
    // Só um DPR efetivo novo redimensiona. Degraus 0–2, ou 3→4 sob um teto mais baixo
    // (piso de 0,25, aquecimento), não mudam nada na tela — e o resize dispara callbacks
    // que zeram a referência de cadência do AdaptiveQuality.
    const before = this.viewportSize().pixelRatio
    this.adaptivePixelRatioCap = next
    if (this.viewportSize().pixelRatio === before) return
    this.handleResize()
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    cancelAnimationFrame(this.rafId)
  }

  /** Fires once the first frame has been presented (not merely submitted). */
  onReady(callback: () => void): void {
    if (this.ready) {
      callback()
      return
    }
    this.readyCallbacks.push(callback)
  }

  /** The application owns the recovery UI. A recoverable loss re-arms onReady. */
  onRenderInterrupted(callback: () => void): void {
    this.onInterrupted = callback
  }

  /** False after an unrecoverable renderer or post-processing failure. */
  get isHealthy(): boolean {
    return !this.renderFailed
  }

  get lastPresentedAt(): number {
    return this.presentedAt
  }

  onResize(callback: (width: number, height: number, pixelRatio: number) => void): void {
    this.resizeCallbacks.push(callback)
  }

  /**
   * Per-frame hook for systems that are not scene modules (interaction, HUD).
   * `willRender` diz se ESTE tick vai apresentar um quadro — com render-on-demand um
   * tick ocioso não renderiza, e medições de frame time só valem sobre quadros reais.
   */
  onFrame(callback: (dt: number, elapsed: number, willRender: boolean) => void): void {
    this.frameCallbacks.push(callback)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()
    this.detachResize()
    for (const [module, group] of [...this.groups].reverse()) {
      this.scene.remove(group)
      this.disposeModule(module)
    }
    this.modules.length = 0
    this.groups.clear()
    this.cameraRig.dispose()
    try {
      this.pipeline?.dispose()
    } catch (error) {
      console.error('[Engine] falha ao descartar o pipeline de renderização:', error)
    }
    this.pipeline = null
    this.appContext = null
    this.readyCallbacks.length = 0
    this.resizeCallbacks.length = 0
    this.frameCallbacks.length = 0
    this.onInterrupted = null
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  private readonly tick = (): void => {
    if (!this.running) return
    this.rafId = requestAnimationFrame(this.tick)
    if (this.contextLost) return
    const tickAt = performance.now()
    if (this.lastRafAt > 0) {
      this.presentationBudgetMs = Math.min(
        TARGET_PRESENTATION_MS * 2,
        this.presentationBudgetMs + tickAt - this.lastRafAt,
      )
    } else {
      this.presentationBudgetMs = TARGET_PRESENTATION_MS
    }
    this.lastRafAt = tickAt

    // The previous frame has now been handed to the compositor.
    if (this.pendingReady) {
      this.pendingReady = false
      this.ready = true
      notify('"pronto"', this.readyCallbacks.splice(0))
    }

    this.timer.update(tickAt)
    const dt = Math.min(this.timer.getDelta(), MAX_FRAME_SECONDS)
    const elapsed = this.timer.getElapsed()

    // Rig e updates rodam SEMPRE — custam microssegundos e carregam os relógios de
    // idle/auto-rotate e o acordar das molas. O que o render-on-demand pula é só a
    // apresentação: os ~28 ms/quadro de passes e draw calls medidos no baseline.
    this.cameraRig.update(dt)

    let modulesActive = false
    this.eachModule('update', (module) => {
      // `false` = assentado; `true`/`undefined` mantêm o quadro (conservador).
      if (module.update && module.update(dt, elapsed) !== false) modulesActive = true
    })

    const cameraChanged = this.cameraStateChanged()
    const wantsPresentation =
      this.frames < WARM_FRAMES ||
      this.framesRequested > 0 ||
      modulesActive ||
      !this.cameraRig.isSettled ||
      cameraChanged
    if (!wantsPresentation) this.presentationBudgetMs = TARGET_PRESENTATION_MS
    const present =
      wantsPresentation &&
      (!this.presentationRateLimited ||
        this.presentationBudgetMs + 0.25 >= TARGET_PRESENTATION_MS)

    notify('frame', this.frameCallbacks, dt, elapsed, present)

    if (!present) return
    this.presentationBudgetMs = Math.max(0, this.presentationBudgetMs - TARGET_PRESENTATION_MS)
    if (this.framesRequested > 0) this.framesRequested -= 1
    const presentationDt =
      this.presentedAt > 0 ? Math.min((tickAt - this.presentedAt) / 1000, MAX_FRAME_SECONDS) : dt

    this.eachModule('beforeRender', (module) => module.beforeRender?.(presentationDt, elapsed))

    try {
      this.pipeline?.render(presentationDt)
    } catch (error) {
      this.renderFailed = true
      this.ready = this.pendingReady = false
      this.readyCallbacks.length = 0
      console.error('[Engine] erro de renderização:', error)
      this.stop()
      this.onInterrupted?.()
      return
    }

    this.frames += 1
    this.presentedAt = tickAt
    if (cameraChanged) this.commitCameraSnapshot()
    if (this.frames === 1) this.pendingReady = true
  }

  /** A module that throws is muted, so one bad frame does not kill the loop. */
  private eachModule(hook: string, run: (module: SceneModule) => void): void {
    for (const module of this.modules) {
      if (this.mutedUpdates.has(module)) continue
      try {
        run(module)
      } catch (error) {
        this.mutedUpdates.add(module)
        console.error(`[Engine] ${hook}() do módulo "${module.name}" falhou — silenciado para o resto da sessão:`, error)
      }
    }
  }

  /**
   * A câmera mudou desde o último quadro apresentado? Compara `matrixWorld` e
   * `projectionMatrix` byte a byte — pega o damping do rig, o auto-rotate, o
   * `jumpTo` instantâneo do harness e um override de FOV via console, sem depender
   * de quem causou a mudança. O snap do CameraRig garante convergência em tempo
   * finito, então isto não vira um "sempre true" perseguindo deltas de 1e-16.
   */
  private cameraStateChanged(): boolean {
    const world = this.camera.matrixWorld.elements
    const projection = this.camera.projectionMatrix.elements
    const snapshot = this.cameraSnapshot
    let changed = !this.cameraSnapshotValid
    for (let i = 0; i < 16; i++) {
      const w = world[i] ?? 0
      const p = projection[i] ?? 0
      if (snapshot[i] !== w || snapshot[i + 16] !== p) changed = true
    }
    return changed
  }

  private commitCameraSnapshot(): void {
    const world = this.camera.matrixWorld.elements
    const projection = this.camera.projectionMatrix.elements
    const snapshot = this.cameraSnapshot
    for (let i = 0; i < 16; i++) {
      snapshot[i] = world[i] ?? 0
      snapshot[i + 16] = projection[i] ?? 0
    }
    this.cameraSnapshotValid = true
  }

  get lifecycle(): 'idle' | 'running-warming' | 'ready' | 'context-lost' | 'fatal' | 'disposed' {
    if (this.disposed) return 'disposed'
    if (this.renderFailed) return 'fatal'
    if (this.contextLost) return 'context-lost'
    if (this.ready) return 'ready'
    return this.running ? 'running-warming' : 'idle'
  }

  private readonly onContextLost = (): void => {
    if (this.disposed || this.contextLost || this.renderFailed) return
    this.contextLost = true
    this.frames = 0
    this.ready = this.pendingReady = false
    this.onInterrupted?.()
  }

  private readonly onContextRestored = (): void => {
    if (this.disposed || this.renderFailed || !this.contextLost) return
    this.contextLost = false
    this.renderer.shadowMap.needsUpdate = true
    this.requestRender(2)
  }

  // ── Sizing ──────────────────────────────────────────────────────────────────

  /**
   * Teto permanente de pixel ratio — sobrevive a todo resize futuro. É o
   * mecanismo da qualidade adaptativa (rasterizador de software): mexer só em
   * `renderer.setPixelRatio` seria desfeito pelo próximo `handleResize`.
   */
  capPixelRatio(limit: number): void {
    this.maxPixelRatio = Math.min(this.maxPixelRatio, Math.max(0.25, limit))
    this.handleResize()
  }

  private viewportSize(): { width: number; height: number; pixelRatio: number } {
    const width = Math.max(1, this.container.clientWidth || window.innerWidth)
    const height = Math.max(1, this.container.clientHeight || window.innerHeight)
    const ratioCap = Math.sqrt(MAX_DRAWING_BUFFER_PIXELS / (width * height))
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      this.maxPixelRatio,
      this.adaptivePixelRatioCap ?? Number.POSITIVE_INFINITY,
      ratioCap,
    )
    return { width, height, pixelRatio }
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return
    const { width, height, pixelRatio } = this.viewportSize()

    this.renderer.setPixelRatio(pixelRatio)
    // updateStyle = false: the canvas is sized by CSS (100% of #app).
    this.renderer.setSize(width, height, false)

    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()

    const canvas = this.renderer.domElement
    this.pipeline?.setSize(canvas.width, canvas.height)
    // O quadro congelado ficou com o tamanho velho — apresente um fresco.
    this.requestRender(2)

    notify('resize', this.resizeCallbacks, width, height, pixelRatio)
    this.watchPixelRatio(pixelRatio)
  }

  private readonly resizeObserver = new ResizeObserver(this.handleResize)

  private attachResize(): void {
    window.addEventListener('resize', this.handleResize)
    window.addEventListener('orientationchange', this.handleResize)
    this.resizeObserver.observe(this.container)
  }

  private detachResize(): void {
    window.removeEventListener('resize', this.handleResize)
    window.removeEventListener('orientationchange', this.handleResize)
    this.resizeObserver.disconnect()
    this.dprQuery?.removeEventListener('change', this.handleResize)
    this.dprQuery = null
  }

  /** Catch a window being dragged between a Retina and a non-Retina display. */
  private watchPixelRatio(current: number): void {
    this.dprQuery?.removeEventListener('change', this.handleResize)
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || current}dppx)`)
    query.addEventListener('change', this.handleResize)
    this.dprQuery = query
  }

  private disposeModule(module: SceneModule): void {
    try {
      module.dispose?.()
    } catch (error) {
      console.error(`[Engine] falha ao descartar o módulo "${module.name}":`, error)
    }
  }
}
