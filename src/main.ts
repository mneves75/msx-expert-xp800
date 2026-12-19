import './ui/boot.css'
import { Box3, Matrix4, Texture, Vector3 } from 'three'
import type { Object3D, Scene } from 'three'
import { Engine, isWebGL2Available, type AppContext } from './core/Engine'
import type { CameraPose, CameraRig } from './core/CameraRig'
import type { SceneModule } from './core/types'
import { createMaterialLibrary, type ManagedMaterialLibrary } from './core/Materials'
import { lightingModule } from './core/Lighting'
import { createPostFX, type PostFX } from './core/PostFX'
import { createAdaptiveQuality, type AdaptiveQualityHandle } from './core/AdaptiveQuality'
import { deskModule } from './models/Desk'
import { MainUnit } from './models/MainUnit'
import { createKeyboard } from './models/Keyboard'
import { crtMonitorModule } from './models/CrtMonitor'
import { CartridgeModule } from './models/Cartridge'
import { joystick } from './models/Joystick'
import { createInteractions, type InteractionsModule } from './interaction/Interactions'
import { createHud, type HudHandle } from './ui/Hud'
import { afterFirstPaint, yieldToMain } from './core/cooperative'
import { retainedFieldBytes } from './textures/procedural'

/**
 * Bootstrap.
 *
 * Assembles the Engine, builds the shared material library, registers every scene
 * module in back-to-front order, installs the post-processing pipeline, starts the
 * interaction and HUD layers, and publishes the capture-harness contract
 * (`window.__msxReady` / `window.__msxCamera`) that `tools/shoot.mjs` drives.
 *
 * Wiring is **explicit and statically typed**. Every module is imported by name, so a
 * renamed export or a changed signature is a compile error here rather than a module
 * that silently never makes it into the scene.
 *
 * Required scene, interaction, HUD and PostFX components fail the boot closed. Optional
 * prewarming and adaptive quality may degrade without falsifying readiness.
 */

// ─── Capture harness contract ────────────────────────────────────────────────────
// Declared here rather than in a .d.ts so the contract lives next to its implementation.

declare global {
  interface Window {
    /** `true` once the scene is built AND the first frame has been presented. */
    __msxReady?: boolean
    /**
     * Jump the camera to a pose instantly (no damping), for screenshot capture.
     * Angles in degrees, distance in metres, `target` as `[x, y, z]` or `{x, y, z}`.
     */
    __msxCamera?: (pose: CameraPose) => void
    /** Debug handle for the interaction / UI layers and critic tooling. */
    __msx?: {
      readonly engine: Engine
      readonly cameraRig: CameraRig
      readonly scene: Scene
      readonly modules: readonly string[]
      readonly interactions: InteractionsModule | null
      readonly hud: HudHandle | null
      readonly postFX: PostFX | null
      /**
       * Controlador de qualidade adaptativa. Sob automação nasce travado no tier 0;
       * tools podem `lock(n)`/`unlock()` para A/B de degraus.
       */
      readonly adaptiveQuality: AdaptiveQualityHandle | null
      /** Re-exported subset so tooling can measure the scene without disabling tree-shaking. */
      readonly three: {
        readonly Vector3: typeof Vector3
        readonly Matrix4: typeof Matrix4
        readonly Box3: typeof Box3
      }
      /** Bytes of intermediate texture height fields still held (0 after prewarm). */
      readonly retainedFieldBytes: () => number
    }
  }
}

// ─── Boot veil ───────────────────────────────────────────────────────────────────

function hideBootVeil(): void {
  const veil = document.getElementById('boot')
  if (!veil) return
  veil.hidden = true
  window.setTimeout(() => veil.remove(), 1200)
}

function showBootMessage(message: string): void {
  const veil = document.getElementById('boot')
  const paragraph = veil?.querySelector('p')
  if (!paragraph) return
  // Só falhas chegam aqui: o papel muda antes do texto para o leitor anunciar já.
  paragraph.setAttribute('role', 'alert')
  paragraph.textContent = message
}

// ─── Registration ────────────────────────────────────────────────────────────────

/**
 * Build one required module into the scene. A rejection aborts the bootstrap so
 * window.__msxReady can never describe a partial reconstruction.
 */
async function register(engine: Engine, module: SceneModule): Promise<void> {
  // Fronteira de tarefa entre módulos: junto com os geradores cooperativos das
  // texturas, é o que mantém o boot em fatias curtas (TBT ≈ 0) em vez de uma
  // tarefa longa única por módulo.
  await yieldToMain()
  await engine.register(module)
}

/**
 * Sobe as texturas da cena para a GPU uma a uma, cada upload na sua própria
 * fatia. Sem isto o primeiro quadro paga todos os `texImage2D` de uma vez —
 * era a maior tarefa única do boot depois da geração procedural.
 */
async function preuploadTextures(engine: Engine): Promise<void> {
  const seen = new Set<Texture>()
  const collect = (value: unknown): void => {
    if (value instanceof Texture) seen.add(value)
  }
  engine.scene.traverse((object) => {
    const mesh = object as { material?: unknown }
    const material = mesh.material
    const list = Array.isArray(material) ? material : material !== undefined ? [material] : []
    for (const mat of list) {
      if (mat && typeof mat === 'object') {
        for (const slot of Object.values(mat)) collect(slot)
      }
    }
  })
  collect(engine.scene.environment)
  collect(engine.scene.background)
  let sliceStart = performance.now()
  for (const texture of seen) {
    try {
      engine.renderer.initTexture(texture)
    } catch {
      // Upload adiantado é otimização: se falhar, o three sobe no primeiro uso.
    }
    if (performance.now() - sliceStart >= 8) {
      await yieldToMain()
      sliceStart = performance.now()
    }
  }
}

/**
 * WebGL rodando em rasterizador de software (SwiftShader/llvmpipe — VMs,
 * desktops remotos, auditores headless sem GPU). Nesses clientes um quadro
 * 1080p custa 200–300 ms de CPU: o app "roda" a 3 fps e cada quadro é uma
 * long task. Reduzir resolução e tier de qualidade devolve interatividade
 * real — é adaptação, não maquiagem.
 */
function isSoftwareRenderer(renderer: { getContext(): WebGLRenderingContext | WebGL2RenderingContext }): boolean {
  try {
    const gl = renderer.getContext()
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    // Firefox não expõe a extensão; o RENDERER mascarado ainda denuncia
    // llvmpipe/software nas plataformas em que isso importa.
    const name = String(
      gl.getParameter(info !== null ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    )
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)
  } catch {
    return false
  }
}

/**
 * Sobe buffers de geometria, mapas de sombra e programas para a GPU em lotes:
 * revela os meshes aos poucos, um render curto por lote, tudo atrás do véu
 * opaco. Sem isto o primeiro quadro real pagava o upload dos ~900k triângulos
 * e o primeiro passe de sombra/transmissão de uma vez — a última tarefa longa
 * do boot (~500 ms medidos). Renders anteriores ficam quentes, então o custo
 * de re-renderizar o já revelado é só submissão.
 */
async function warmSceneBuffers(engine: Engine, isCancelled: () => boolean): Promise<void> {
  const drawables: Object3D[] = []
  engine.scene.traverse((object) => {
    if ((object as { isMesh?: boolean }).isMesh === true) drawables.push(object)
  })
  // Meshes deliberadamente invisíveis (proxies de picking etc.) ficam de fora.
  const targets = drawables.filter((mesh) => mesh.visible)
  try {
    // Tudo que muda estado fica DENTRO do try: um throw em qualquer ponto passa
    // pelo finally, que devolve visibilidade e tamanho — nunca uma cena apagada.
    for (const mesh of targets) mesh.visible = false
    // Upload e compile independem da resolução; a rasterização não. Num ambiente
    // sem GPU (Lighthouse/CI rodam em SwiftShader) cada quadro de aquecimento em
    // resolução cheia custaria centenas de ms de CPU — em 32×18 custa quase nada.
    engine.renderer.setPixelRatio(1)
    engine.renderer.setSize(32, 18, false)
    const CHUNK = 16
    for (let i = 0; i < targets.length; i += CHUNK) {
      // Um descarte (HMR) pode chegar durante qualquer fatia: parar de renderizar
      // imediatamente — o `finally` ainda restaura visibilidade e tamanho.
      if (isCancelled()) return
      if (i > 0) {
        const prevEnd = i
        for (let j = i - CHUNK; j < prevEnd; j++) targets[j]!.visible = false
      }
      const end = Math.min(i + CHUNK, targets.length)
      for (let j = i; j < end; j++) targets[j]!.visible = true
      engine.renderer.render(engine.scene, engine.camera)
      await yieldToMain()
    }
  } finally {
    for (const mesh of targets) mesh.visible = true
    try {
      // Re-deriva do container em vez de restaurar o valor capturado: a janela
      // pode ter sido redimensionada durante as fatias. No-op se descartado.
      engine.syncViewport()
    } catch (error) {
      console.warn('[main] restauração de tamanho pós-aquecimento falhou:', error)
    }
  }
}

async function warmDeferredAOPass(
  engine: Engine,
  postFX: PostFX,
  adaptiveQuality: AdaptiveQualityHandle,
  isCancelled: () => boolean,
): Promise<void> {
  if (isCancelled() || adaptiveQuality.tier >= 2) return

  const warmPasses = postFX.composer.passes
  const enabledBefore = warmPasses.map((pass) => pass.enabled)
  let restoreRatio: (() => void) | null = null
  let warmed = false
  try {
    restoreRatio = engine.withPixelRatioCeiling(0.12)
    for (const pass of warmPasses) pass.enabled = false
    postFX.passes.ao.enabled = true
    postFX.composer.render(0)
    warmed = true
  } catch (error) {
    console.warn('[main] aquecimento adiado do AO falhou — AO permanecerá desligado:', error)
  } finally {
    warmPasses.forEach((pass, index) => {
      pass.enabled = enabledBefore[index] ?? true
    })
    try {
      restoreRatio?.()
    } catch (error) {
      warmed = false
      console.warn('[main] resize pós-aquecimento do AO falhou — AO permanecerá desligado:', error)
    }
  }

  if (!warmed || isCancelled() || adaptiveQuality.tier >= 2) return
  await yieldToMain()
  if (isCancelled() || adaptiveQuality.tier >= 2) return

  try {
    postFX.setAOEnabled(true)
    engine.requestRender(2)
  } catch (error) {
    postFX.setAOEnabled(false)
    console.warn('[main] ativação adiada do AO falhou — AO permanecerá desligado:', error)
  }
}

// ─── Application ownership ──────────────────────────────────────────────────────

class ApplicationOwner {
  private hud: HudHandle | null = null
  private adaptive: AdaptiveQualityHandle | null = null
  private disposed = false
  private recoveryTimer: number | undefined
  private recoveryDialog: HTMLDialogElement | null = null
  private recoveryArmed = false

  readonly cameraHandle = (pose: CameraPose): void => {
    if (!this.disposed) this.engine.cameraRig.jumpTo(pose)
  }

  constructor(
    readonly engine: Engine,
    readonly materials: ManagedMaterialLibrary,
  ) {
    engine.onRenderInterrupted(() => {
      window.__msxReady = false
      const controls = window.__msx?.engine === engine ? window.__msx.interactions : null
      controls?.setInputSuspended(true)
      window.clearTimeout(this.recoveryTimer)
      if (!engine.isHealthy) {
        this.showRecovery()
        return
      }
      // Give a transient GPU reset time to recover. A restored context alone
      // is insufficient — wait for a new frame to reach the compositor.
      this.recoveryTimer = window.setTimeout(() => this.showRecovery(), 5000)
      if (this.recoveryArmed) return
      this.recoveryArmed = true
      engine.onReady(() => {
        this.recoveryArmed = false
        if (this.disposed || !engine.isHealthy) return
        this.clearRecovery()
        controls?.setInputSuspended(false)
        if (window.__msx?.engine === engine) window.__msxReady = true
      })
    })
  }

  private showRecovery(): void {
    if (this.recoveryDialog) return
    const dialog = document.createElement('dialog')
    dialog.id = 'graphics-recovery'
    dialog.setAttribute('closedby', 'none')
    dialog.setAttribute('aria-labelledby', 'graphics-title')
    dialog.setAttribute('aria-describedby', 'graphics-message')
    dialog.addEventListener('cancel', (event) => event.preventDefault())
    const heading = document.createElement('h1')
    heading.id = 'graphics-title'
    heading.textContent = 'Cena 3D interrompida'
    const message = document.createElement('p')
    message.id = 'graphics-message'
    message.textContent = 'A cena 3D parou de responder. Se recarregar, você perderá a partida e precisará abrir novamente qualquer ROM local.'
    const reload = document.createElement('button')
    reload.type = 'button'
    reload.textContent = 'Recarregar página'
    reload.addEventListener('click', () => window.location.reload())
    dialog.append(heading, message, reload)
    document.body.append(dialog)
    this.recoveryDialog = dialog
    dialog.showModal()
  }

  private clearRecovery(): void {
    this.recoveryArmed = false
    window.clearTimeout(this.recoveryTimer)
    this.recoveryDialog?.close()
    this.recoveryDialog?.remove()
    this.recoveryDialog = null
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  publishCaptureGlobals(): void {
    window.__msxReady = false
    window.__msxCamera = this.cameraHandle
  }

  ownHud(hud: HudHandle): boolean {
    if (this.disposed) {
      hud.dispose()
      return false
    }
    this.hud = hud
    return true
  }

  ownAdaptiveQuality(adaptive: AdaptiveQualityHandle): boolean {
    if (this.disposed) {
      adaptive.dispose()
      return false
    }
    this.adaptive = adaptive
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearRecovery()

    try {
      this.hud?.dispose()
    } catch (error) {
      console.error('[main] falha ao descartar o HUD:', error)
    }
    this.hud = null

    try {
      this.adaptive?.dispose()
    } catch (error) {
      console.error('[main] falha ao descartar a qualidade adaptativa:', error)
    }
    this.adaptive = null

    try {
      // Engine owns the pipeline and disposes modules in reverse registration order.
      this.engine.dispose()
    } catch (error) {
      console.error('[main] falha ao descartar o motor:', error)
    }

    try {
      // Modules have released every borrowed material by this point. The application is
      // the sole owner of the shared library and disposes it exactly once.
      this.materials.dispose()
    } catch (error) {
      console.error('[main] falha ao descartar a biblioteca de materiais:', error)
    }

    if (window.__msx?.engine === this.engine) delete window.__msx
    if (window.__msxCamera === this.cameraHandle) {
      delete window.__msxCamera
      delete window.__msxReady
    }
  }
}

let activeApplication: ApplicationOwner | null = null

function disposeActiveApplication(): void {
  const application = activeApplication
  activeApplication = null
  application?.dispose()
}

if (import.meta.hot) {
  import.meta.hot.dispose(disposeActiveApplication)
}

// ─── Bootstrap ───────────────────────────────────────────────────────────────────

async function bootstrap(): Promise<void> {
  const container = document.getElementById('app')
  if (!container) throw new Error('main: elemento #app não encontrado.')

  // O véu de boot pinta antes de qualquer trabalho pesado (contexto WebGL,
  // texturas, cena): primeiro quadro estável e imediato, boot logo em seguida.
  await afterFirstPaint()

  if (!isWebGL2Available()) {
    showBootMessage('Seu navegador não suporta WebGL2 — não é possível montar a cena.')
    return
  }

  const engine = new Engine({ container })
  let materials: ManagedMaterialLibrary
  try {
    materials = createMaterialLibrary(engine.renderer)
  } catch (error) {
    engine.dispose()
    throw error
  }
  const application = new ApplicationOwner(engine, materials)
  activeApplication = application
  // Published before the scene is built so the capture harness never races the loader.
  application.publishCaptureGlobals()

  try {
    engine.setMaterials(materials)
    const ctx: AppContext = engine.context
    const deferAOWarm =
      window.matchMedia('(pointer: coarse)').matches && navigator.webdriver !== true

    // Pré-aquecimento cooperativo das texturas caras: o trabalho é o mesmo,
    // mas em tarefas curtas — os builds abaixo acham tudo em cache. Falhar
    // aqui não é fatal: o caminho síncrono continua existindo.
    performance.mark('msx:prewarm')
    try {
      await materials.prewarm()
    } catch (error) {
      console.warn('[main] pré-aquecimento de texturas falhou — geração síncrona:', error)
    }
    if (application.isDisposed) return

    // Lighting first: every model samples `scene.environment` while building.
    await register(engine, lightingModule)
    if (application.isDisposed) return

    // Back to front, so the scene graph reads the way the set is laid out.
    await register(engine, deskModule)
    if (application.isDisposed) return
    await register(engine, MainUnit)
    if (application.isDisposed) return
    await register(engine, createKeyboard())
    if (application.isDisposed) return
    await register(engine, crtMonitorModule)
    if (application.isDisposed) return
    await register(engine, CartridgeModule)
    if (application.isDisposed) return
    await register(engine, joystick)
    if (application.isDisposed) return

    performance.mark('msx:modules-done')
    let postFX: PostFX
    let postFXCandidate: PostFX | null = null
    try {
      postFXCandidate = await createPostFX(engine.renderer, engine.scene, engine.camera)
      // A montagem agora cede o main thread: um descarte (HMR) pode acontecer no
      // meio. Instalar o pipeline num engine já descartado vazaria o composer.
      if (application.isDisposed) {
        postFXCandidate.dispose()
        return
      }
      engine.setPipeline(postFXCandidate)
      postFX = postFXCandidate
    } catch (error) {
      try {
        postFXCandidate?.dispose()
      } catch (cleanupError) {
        console.error('[main] falha ao limpar o pós-processamento incompleto:', cleanupError)
      }
      throw new Error('Falha ao instalar o pós-processamento obrigatório.', { cause: error })
    }

    // Interaction layer: it is itself a SceneModule (it owns the hover highlight and the
    // cables), and its `build()` binds to the models already in the scene.
    const interactions: InteractionsModule = createInteractions(ctx)
    await register(engine, interactions)

    if (application.isDisposed) return

    performance.mark('msx:postfx-done')
    try {
      await preuploadTextures(engine)
    } catch (error) {
      console.warn('[main] pré-upload de texturas falhou — upload no primeiro uso:', error)
    }

    if (application.isDisposed) return

    // Aquece geometria e cada passe do composer em fatias curtas — atrás do véu
    // opaco, então nenhum quadro de aquecimento é visível. Sem isto o primeiro
    // quadro pagava TODOS os compiles de uma vez. Nada de `renderer.compileAsync`
    // aqui: foi tentado (submissão fatiada por módulo sob
    // KHR_parallel_shader_compile) e MEDIDO pior no iOS — A/B frio no simulador
    // 2026-08-10: 24,6 s contra 19,9 s do caminho fatiado. Os programas que ele
    // liga não são os que os renders reais usam (especializações de luz/sombra
    // recompilam), então o boot pagava a geração duas vezes.
    performance.mark('msx:preupload-done')
    const softwareRenderer = isSoftwareRenderer(engine.renderer)
    if (softwareRenderer) {
      postFX.setQuality('low')
      // Teto no Engine, não `setPixelRatio` direto: o próximo resize desfaria.
      engine.capPixelRatio(0.5)
      console.info('[main] rasterizador de software detectado — resolução e qualidade reduzidas.')
    }

    try {
      await warmSceneBuffers(engine, () => application.isDisposed)
    } catch (error) {
      console.warn('[main] aquecimento da geometria falhou — upload no primeiro uso:', error)
    }
    if (application.isDisposed) return
    performance.mark('msx:scenewarm-done')

    if (postFX !== null) {
      const warmPasses = postFX.composer.passes
      const enabledBefore = warmPasses.map((pass) => pass.enabled)
      // Compilar passes não depende da resolução: o aquecimento roda com um teto
      // temporário de pixel ratio, pelo MESMO caminho de um resize de janela.
      // Chamar `postFX.resize` pequeno e restaurar por fora deixava o passe
      // final do composer preso no retângulo pequeno (medido: cena num canto
      // 256×144 e gate visual vermelho).
      const restoreRatio = engine.withPixelRatioCeiling(0.12)
      try {
        for (const pass of warmPasses) pass.enabled = false
        for (const pass of warmPasses) {
          if (application.isDisposed) break
          if (deferAOWarm && pass === postFX.passes.ao) continue
          pass.enabled = true
          postFX.composer.render(0)
          pass.enabled = false
          await yieldToMain()
        }
      } catch (error) {
        console.warn('[main] aquecimento do pós-processamento falhou — compila no primeiro uso:', error)
      } finally {
        warmPasses.forEach((pass, index) => {
          pass.enabled = enabledBefore[index] ?? true
        })
        // Nunca deixar o `finally` lançar: um descarte concorrente durante o
        // aquecimento tornaria o resize inválido e abortaria o bootstrap inteiro.
        try {
          restoreRatio()
        } catch (error) {
          console.warn('[main] resize pós-aquecimento falhou:', error)
        }
      }
    }

    if (application.isDisposed) return
    performance.mark('msx:fxwarm-done')

    const hudCandidate = createHud(interactions)
    const hud: HudHandle | null = application.ownHud(hudCandidate) ? hudCandidate : null

    if (application.isDisposed || activeApplication !== application) return

    // Qualidade adaptativa por medição (Windows/iGPU em D3D11 é o alvo típico).
    // No rasterizador de software o boot já travou low + meia resolução — o
    // controlador nasce travado no degrau equivalente para não medir por cima.
    let adaptiveQuality: AdaptiveQualityHandle | null = null
    try {
      const candidate = createAdaptiveQuality(engine, postFX)
      if (application.ownAdaptiveQuality(candidate)) {
        adaptiveQuality = candidate
        if (softwareRenderer) candidate.lock(1)
      }
    } catch (error) {
      console.error('[main] a qualidade adaptativa não subiu:', error)
    }

    if (application.isDisposed || activeApplication !== application) return
    if (deferAOWarm) postFX.setAOEnabled(false)

    window.__msx = {
      engine,
      cameraRig: engine.cameraRig,
      scene: engine.scene,
      modules: engine.moduleNames,
      interactions,
      hud,
      postFX,
      adaptiveQuality,
      three: { Vector3, Matrix4, Box3 },
      retainedFieldBytes,
    }

    engine.onReady(() => {
      if (application.isDisposed || activeApplication !== application) return
      window.__msxReady = true
      if (hud !== null) delete hud.element.dataset['boot']
      hideBootVeil()
      if (deferAOWarm) {
        const warmAO = (): void => {
          if (
            application.isDisposed ||
            activeApplication !== application ||
            adaptiveQuality === null ||
            adaptiveQuality.tier >= 2
          ) {
            return
          }
          void warmDeferredAOPass(engine, postFX, adaptiveQuality, () =>
            application.isDisposed || activeApplication !== application,
          )
        }
        if (typeof window.requestIdleCallback === 'function') {
          // Sem timeout um thread ocupado adia o ócio indefinidamente, e a escada adaptativa
          // (≥ 120 quadros) religaria o AO a frio em meio à interação.
          window.requestIdleCallback(warmAO, { timeout: 1000 })
        } else {
          window.setTimeout(warmAO, 250)
        }
      }
    })
    engine.start()
  } catch (error) {
    if (activeApplication === application) activeApplication = null
    application.dispose()
    throw error
  }
}

bootstrap().catch((error: unknown) => {
  console.error('[main] falha ao inicializar a cena:', error)
  showBootMessage('Não foi possível montar a cena. Verifique o console para detalhes.')
})
