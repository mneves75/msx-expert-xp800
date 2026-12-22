import './ui/boot.css'
import { Box3, Matrix4, Vector3 } from 'three'
import type { Scene } from 'three'
import { Engine, isWebGL2Available, type AppContext } from './core/Engine'
import type { CameraPose, CameraRig } from './core/CameraRig'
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
import { Warmup } from './core/warmup'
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

/** Liga o AO depois do primeiro quadro, sem que nenhum quadro espere pela compilação dele. */
async function enableDeferredAO(postFX: PostFX, isCancelled: () => boolean): Promise<void> {
  if (isCancelled()) return
  postFX.setAOEnabled(true)
  const linked = postFX.linkEffects()
  postFX.setAOEnabled(false)
  await linked
  if (!isCancelled()) postFX.setAOEnabled(true)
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
    const softwareRenderer = isSoftwareRenderer(engine.renderer)
    if (softwareRenderer) {
      postFX.setQuality('low')
      // Teto no Engine, não `setPixelRatio` direto: o próximo resize desfaria.
      engine.capPixelRatio(0.5)
      console.info('[main] rasterizador de software detectado — resolução e qualidade reduzidas.')
    }
    if (deferAOWarm) postFX.setAOEnabled(false)

    // O compilador de shaders do driver trabalha ao lado do main thread, desde já. Aquecer é
    // otimização: se falhar, o three compila e sobe tudo no primeiro uso.
    const warmup = new Warmup(engine, postFX, () => application.isDisposed)
    const effectsLinked = postFX.linkEffects()
    lightingModule.linkEnvironment(engine.renderer)

    // Pré-aquecimento cooperativo das texturas caras: o trabalho é o mesmo,
    // mas em tarefas curtas — os builds abaixo acham tudo em cache. Falhar
    // aqui não é fatal: o caminho síncrono continua existindo.
    performance.mark('msx:prewarm')
    try {
      await materials.prewarm()
    } catch (error) {
      console.warn('[main] pré-aquecimento de texturas falhou — geração síncrona:', error)
    }

    // Lighting first: every model samples `scene.environment` while building. The monitor
    // follows because its LED is the only other light, and programs depend on the light count:
    // from here on, each module's programs can be requested as soon as it is built.
    const interactions: InteractionsModule = createInteractions(ctx)
    for (const module of [
      lightingModule,
      crtMonitorModule,
      deskModule,
      MainUnit,
      createKeyboard(),
      CartridgeModule,
      joystick,
      // Last: it owns the hover highlight and the cables, and binds to the models above.
      interactions,
    ]) {
      // Fronteira de tarefa entre módulos: mantém o boot em fatias curtas.
      await yieldToMain()
      if (application.isDisposed) return
      const group = await engine.register(module)
      if (application.isDisposed) return
      if (module === lightingModule) continue
      if (module === crtMonitorModule) warmup.add(effectsLinked, () => postFX.primeEffects())
      warmup.addScene(module === crtMonitorModule ? engine.scene : group)
    }
    performance.mark('msx:modules-done')
    await warmup.done
    if (application.isDisposed) return
    performance.mark('msx:warm-done')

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
    // O degrau travado acima religa o AO; ele só entra depois do primeiro quadro.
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
        const cancelled = (): boolean =>
          application.isDisposed || adaptiveQuality === null || adaptiveQuality.tier >= 2
        const warmAO = (): void => {
          enableDeferredAO(postFX, cancelled)
            .then(() => engine.requestRender(2))
            .catch((error: unknown) => {
              postFX.setAOEnabled(false)
              console.warn('[main] ativação adiada do AO falhou — AO permanecerá desligado:', error)
            })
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
