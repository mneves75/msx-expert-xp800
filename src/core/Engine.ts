import * as THREE from 'three'
import type { MaterialLibrary } from './Materials'
import type { ModuleContext, SceneModule } from './types'
import { CameraRig } from './CameraRig'

/**
 * Renderer, scene, camera rig, module registry and frame loop. Owns nothing visual: every piece
 * of the machine arrives as a {@link SceneModule}, and post-processing as a pipeline.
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
}

/** What modules receive, plus the engine and camera rig for the layers that drive the view. */
export interface AppContext extends ModuleContext {
  readonly engine: Engine
  readonly cameraRig: CameraRig
}

/** `formal/EngineLifecycle.tla` checks the transitions between these. */
type Lifecycle = 'idle' | 'running-warming' | 'ready' | 'context-lost' | 'fatal' | 'disposed'

export class Engine {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  /** 30° is a product-photography lens, not a game camera. */
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.01, 60)
  readonly cameraRig: CameraRig
  /** Set by {@link setMaterials}, before the first {@link register}. */
  context!: AppContext

  private state: Lifecycle = 'idle'
  /** {@link start} was called. It may find the context already lost. */
  private started = false
  private readonly modules: SceneModule[] = []
  private readonly mutedModules = new Set<SceneModule>()
  private pipeline: RenderPipeline | null = null
  private onInterrupted: (() => void) | null = null
  private readonly readyCallbacks: (() => void)[] = []
  private readonly resizeCallbacks: (() => void)[] = []
  private readonly presentedCallbacks: ((at: number) => void)[] = []

  private rafId = 0
  private tickedAt = 0
  private presentedAt = 0
  /** Frames presented since the start or the last lost context. */
  private frames = 0
  /** Frames explicitly requested by {@link requestRender} that must still be presented. */
  private framesRequested = 0
  /** `tools/profile.mjs` turns the 60 Hz cap off to measure raw cost. */
  private presentationRateLimited = true
  private presentationBudgetMs = TARGET_PRESENTATION_MS
  /** Camera state on screen; a difference means the frame must be presented. */
  private readonly shownView = new THREE.Matrix4()
  private readonly shownProjection = new THREE.Matrix4()

  /** Permanent ceiling, which survives every resize. */
  private maxPixelRatio = 2
  /** Reversible ceiling, owned by the adaptive-quality controller. */
  private adaptivePixelRatio = Infinity
  private dprQuery: MediaQueryList | null = null
  private readonly resizeObserver = new ResizeObserver(() => this.handleResize())

  constructor(readonly container: HTMLElement) {
    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-label', 'Cena 3D do Gradiente Expert XP-800')
    container.appendChild(canvas)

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
    // em que escreve a transformação (contrato em types.ts). O flag é consumido pelo
    // PRIMEIRO `renderer.render()` depois de setado.
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.setClearColor(0x08080a, 1)
    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene.background = new THREE.Color(0x08080a)
    this.camera.name = 'camera-principal'
    this.scene.add(this.camera)
    this.cameraRig = new CameraRig(this.camera, canvas)

    // A janela avisa antes do quadro, e ele já sai no tamanho novo; o observador cobre o resto.
    window.addEventListener('resize', this.handleResize)
    this.resizeObserver.observe(container)
    this.handleResize()
  }

  setMaterials(materials: MaterialLibrary): void {
    const { scene, renderer, camera, cameraRig } = this
    this.context = { scene, renderer, camera, materials, engine: this, cameraRig }
  }

  /** Builds a module and adds its group to the scene. */
  async register(module: SceneModule): Promise<THREE.Group> {
    // First, so that `dispose` also reaches a module that fails halfway.
    this.modules.push(module)
    const group = await module.build(this.context)
    group.name ||= module.name
    this.scene.add(group)
    return group
  }

  setPipeline(pipeline: RenderPipeline): void {
    const { width, height } = this.renderer.domElement
    pipeline.setSize(width, height)
    this.pipeline = pipeline
  }

  start(): void {
    this.started = true
    if (this.state === 'idle') this.state = 'running-warming'
    // O aquecimento do boot renderiza com a cena parcialmente revelada e consome o
    // needsUpdate — o primeiro quadro real precisa de um atlas completo.
    this.renderer.shadowMap.needsUpdate = true
    this.tickedAt = performance.now()
    this.rafId = requestAnimationFrame(this.tick)
  }

  /**
   * Garante que os próximos `frames` quadros sejam apresentados mesmo com a cena
   * assentada. É o canal de acordar para mutações que o loop não enxerga: mudanças
   * externas via `window.__msx` (exposição, efeitos, visibilidade de objetos),
   * resize, restauração de contexto.
   */
  requestRender(frames: number): void {
    this.framesRequested = Math.max(this.framesRequested, frames)
  }

  /** Fires once the first frame has been presented (not merely submitted). */
  onReady(callback: () => void): void {
    if (this.state === 'ready') callback()
    else this.readyCallbacks.push(callback)
  }

  /** The application owns the recovery UI. A recoverable loss re-arms onReady. */
  onRenderInterrupted(callback: () => void): void {
    this.onInterrupted = callback
  }

  onResize(callback: () => void): void {
    this.resizeCallbacks.push(callback)
  }

  /** `at` is the time of the tick. A settled scene presents nothing, so it never calls. */
  onPresented(callback: (at: number) => void): void {
    this.presentedCallbacks.push(callback)
  }

  get lifecycle(): Lifecycle {
    return this.state
  }

  /** False after an unrecoverable renderer or post-processing failure. */
  get isHealthy(): boolean {
    return this.state !== 'fatal'
  }

  get lastPresentedAt(): number {
    return this.presentedAt
  }

  /** For a boot that failed: stops listening and gives the GPU memory back. */
  dispose(): void {
    this.state = 'disposed'
    this.readyCallbacks.length = 0
    cancelAnimationFrame(this.rafId)
    window.removeEventListener('resize', this.handleResize)
    this.resizeObserver.disconnect()
    this.dprQuery?.removeEventListener('change', this.handleResize)
    const canvas = this.renderer.domElement
    canvas.removeEventListener('webglcontextlost', this.onContextLost)
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    for (const module of this.modules) module.dispose?.()
    this.renderer.dispose()
    // Losing the context frees every buffer, texture and program at once: no module lists its own.
    this.renderer.forceContextLoss()
    canvas.remove()
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  private readonly tick = (): void => {
    this.rafId = requestAnimationFrame(this.tick)
    if (this.state === 'context-lost') return
    const now = performance.now()
    const sinceTick = now - this.tickedAt
    this.tickedAt = now
    const dt = Math.min(sinceTick / 1000, MAX_FRAME_SECONDS)

    // The previous frame has now been handed to the compositor.
    if (this.state === 'running-warming' && this.frames > 0) {
      this.state = 'ready'
      for (const callback of this.readyCallbacks.splice(0)) callback()
    }

    // Rig e updates rodam SEMPRE — custam microssegundos e carregam os relógios de
    // idle/auto-rotate e o acordar das molas. O que o render-on-demand pula é só a
    // apresentação: os ~28 ms/quadro de passes e draw calls medidos no baseline.
    this.cameraRig.update(dt)
    let modulesActive = false
    this.eachModule('update', (module) => {
      // `false` = assentado; `true`/`undefined` mantêm o quadro (conservador).
      if (module.update && module.update(dt) !== false) modulesActive = true
    })

    // Comparar matrizes pega o damping do rig, o auto-rotate, o `jumpTo` instantâneo do
    // harness e um override de FOV via console, sem depender de quem causou a mudança.
    const { matrixWorld, projectionMatrix } = this.camera
    const wanted =
      this.frames < WARM_FRAMES ||
      this.framesRequested > 0 ||
      modulesActive ||
      !this.cameraRig.isSettled ||
      !this.shownView.equals(matrixWorld) ||
      !this.shownProjection.equals(projectionMatrix)
    this.presentationBudgetMs = wanted
      ? Math.min(TARGET_PRESENTATION_MS * 2, this.presentationBudgetMs + sinceTick)
      : TARGET_PRESENTATION_MS
    if (!wanted) return
    if (this.presentationRateLimited && this.presentationBudgetMs + 0.25 < TARGET_PRESENTATION_MS) return
    this.presentationBudgetMs = Math.max(0, this.presentationBudgetMs - TARGET_PRESENTATION_MS)
    if (this.framesRequested > 0) this.framesRequested -= 1

    const presentationDt =
      this.presentedAt > 0 ? Math.min((now - this.presentedAt) / 1000, MAX_FRAME_SECONDS) : dt
    this.eachModule('beforeRender', (module) => module.beforeRender?.(presentationDt))
    try {
      this.pipeline?.render(presentationDt)
    } catch (error) {
      console.error('[Engine] erro de renderização:', error)
      this.state = 'fatal'
      this.readyCallbacks.length = 0
      cancelAnimationFrame(this.rafId)
      this.onInterrupted?.()
      return
    }

    this.frames += 1
    this.presentedAt = now
    this.shownView.copy(matrixWorld)
    this.shownProjection.copy(projectionMatrix)
    for (const callback of this.presentedCallbacks) callback(now)
  }

  /** A module that throws is muted, so one bad frame does not kill the loop. */
  private eachModule(hook: string, run: (module: SceneModule) => void): void {
    for (const module of this.modules) {
      if (this.mutedModules.has(module)) continue
      try {
        run(module)
      } catch (error) {
        this.mutedModules.add(module)
        console.error(`[Engine] ${hook}() do módulo "${module.name}" falhou — silenciado para o resto da sessão:`, error)
      }
    }
  }

  private readonly onContextLost = (): void => {
    if (this.state === 'context-lost' || this.state === 'fatal') return
    this.state = 'context-lost'
    this.frames = 0
    this.onInterrupted?.()
  }

  /** O contexto volta com todos os render targets vazios: sombra e quadro são redesenhados. */
  private readonly onContextRestored = (): void => {
    if (this.state !== 'context-lost') return
    this.state = this.started ? 'running-warming' : 'idle'
    this.renderer.shadowMap.needsUpdate = true
  }

  // ── Sizing ──────────────────────────────────────────────────────────────────

  capPixelRatio(limit: number): void {
    this.maxPixelRatio = limit
    this.handleResize()
  }

  /** `Infinity` lifts it. */
  setAdaptivePixelRatioCap(limit: number): void {
    // Só um DPR efetivo novo redimensiona. Degraus 0–2, ou 3→4 sob um teto mais baixo
    // (piso de 0,25, aquecimento), não mudam nada na tela — e o resize dispara callbacks
    // que zeram a referência de cadência do AdaptiveQuality.
    const before = this.viewportSize().pixelRatio
    this.adaptivePixelRatio = Math.max(0.25, limit)
    if (this.viewportSize().pixelRatio !== before) this.handleResize()
  }

  private viewportSize(): { width: number; height: number; pixelRatio: number } {
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    const pixelRatio = Math.min(
      window.devicePixelRatio,
      this.maxPixelRatio,
      this.adaptivePixelRatio,
      Math.sqrt(MAX_DRAWING_BUFFER_PIXELS / (width * height)),
    )
    return { width, height, pixelRatio }
  }

  private readonly handleResize = (): void => {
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
    for (const callback of this.resizeCallbacks) callback()

    // Catches a window dragged between a Retina and a non-Retina display.
    this.dprQuery?.removeEventListener('change', this.handleResize)
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    this.dprQuery.addEventListener('change', this.handleResize)
  }
}
