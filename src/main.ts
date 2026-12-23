import './ui/boot.css'
import { Matrix4, Vector3, type Scene } from 'three'
import { createAdaptiveQuality, type AdaptiveQualityHandle } from './core/AdaptiveQuality'
import type { CameraPose, CameraRig } from './core/CameraRig'
import { afterFirstPaint, yieldToMain } from './core/cooperative'
import { Engine } from './core/Engine'
import { lightingModule } from './core/Lighting'
import { createMaterialLibrary } from './core/Materials'
import { PostFX } from './core/PostFX'
import { Warmup } from './core/warmup'
import { createInteractions, type InteractionsModule } from './interaction/Interactions'
import { CartridgeModule } from './models/Cartridge'
import { crtMonitorModule } from './models/CrtMonitor'
import { deskModule } from './models/Desk'
import { joystick } from './models/Joystick'
import { createKeyboard } from './models/Keyboard'
import { MainUnit } from './models/MainUnit'
import { createHud, type HudHandle } from './ui/Hud'

/**
 * Bootstrap: monta o motor, os materiais, os módulos da cena, o pós-processamento e o HUD, e
 * publica o contrato que as ferramentas de `tools/` usam (`window.__msxReady`,
 * `window.__msxCamera` e `window.__msx`).
 */

declare global {
  interface Window {
    /** `true` once the scene is built AND the first frame has been presented. */
    __msxReady?: boolean
    /**
     * Jump the camera to a pose instantly (no damping), for screenshot capture.
     * Angles in degrees, distance in metres, `target` as `[x, y, z]` or `{x, y, z}`.
     */
    __msxCamera?: (pose: CameraPose) => void
    /** Debug handle for the tools and the console. */
    __msx?: {
      readonly engine: Engine
      readonly cameraRig: CameraRig
      readonly scene: Scene
      readonly interactions: InteractionsModule
      readonly hud: HudHandle
      readonly postFX: PostFX
      /**
       * Controlador de qualidade adaptativa. Sob automação nasce travado no tier 0;
       * tools podem `lock(n)`/`unlock()` para A/B de degraus.
       */
      readonly adaptiveQuality: AdaptiveQualityHandle
      /** Re-exported subset so tooling can measure the scene without disabling tree-shaking. */
      readonly three: { readonly Vector3: typeof Vector3; readonly Matrix4: typeof Matrix4 }
    }
  }
}

function hideBootVeil(): void {
  const veil = document.getElementById('boot')!
  veil.hidden = true
  window.setTimeout(() => veil.remove(), 1200)
}

function showBootFailure(message: string): void {
  const paragraph = document.querySelector('#boot p')!
  // O papel muda antes do texto para o leitor de tela anunciar já.
  paragraph.setAttribute('role', 'alert')
  paragraph.textContent = message
}

function showRecoveryDialog(): HTMLDialogElement {
  const dialog = document.createElement('dialog')
  dialog.id = 'graphics-recovery'
  dialog.setAttribute('closedby', 'none')
  dialog.setAttribute('aria-labelledby', 'graphics-title')
  dialog.setAttribute('aria-describedby', 'graphics-message')
  dialog.innerHTML = `
    <h1 id="graphics-title">Cena 3D interrompida</h1>
    <p id="graphics-message">A cena 3D parou de responder. Se recarregar, você perderá a partida e precisará abrir novamente qualquer ROM local.</p>
    <button type="button">Recarregar página</button>`
  dialog.addEventListener('cancel', (event) => event.preventDefault())
  dialog.querySelector('button')!.addEventListener('click', () => window.location.reload())
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}

/**
 * Oferece recarregar quando a cena para. Um reset passageiro da GPU tem cinco segundos para
 * se recuperar, e contexto restaurado não basta: só um quadro novo na tela conta como volta.
 * Devolve o que retira a oferta.
 */
function watchInterruptions(engine: Engine): () => void {
  let timer: number | undefined
  let dialog: HTMLDialogElement | null = null
  let armed = false
  const show = (): void => { dialog ??= showRecoveryDialog() }
  const withdraw = (): void => {
    window.clearTimeout(timer)
    dialog?.close()
    dialog?.remove()
    dialog = null
  }

  engine.onRenderInterrupted(() => {
    window.__msxReady = false
    window.__msx?.interactions.setInputSuspended(true)
    window.clearTimeout(timer)
    if (!engine.isHealthy) {
      show()
      return
    }
    timer = window.setTimeout(show, 5000)
    if (armed) return
    armed = true
    engine.onReady(() => {
      armed = false
      withdraw()
      window.__msx?.interactions.setInputSuspended(false)
      window.__msxReady = true
    })
  })
  return withdraw
}

/**
 * WebGL rodando em rasterizador de software (SwiftShader/llvmpipe — VMs,
 * desktops remotos, auditores headless sem GPU). Nesses clientes um quadro
 * 1080p custa 200–300 ms de CPU: o app "roda" a 3 fps e cada quadro é uma
 * long task. Reduzir resolução e tier de qualidade devolve interatividade
 * real — é adaptação, não maquiagem.
 */
function isSoftwareRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  // Firefox não expõe a extensão; o RENDERER mascarado ainda denuncia
  // llvmpipe/software nas plataformas em que isso importa.
  const name = String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER))
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)
}

async function assemble(engine: Engine): Promise<void> {
  // No celular o AO só entra depois do primeiro quadro: compilá-lo antes atrasaria a cena.
  const deferAO = window.matchMedia('(pointer: coarse)').matches && !navigator.webdriver

  // Gera as tabelas do SMAA: uma tarefa só dela.
  await yieldToMain()
  const postFX = new PostFX(engine.renderer, engine.scene, engine.camera)
  engine.setPipeline(postFX)
  const software = isSoftwareRenderer(engine.renderer.getContext())
  if (software) {
    postFX.setQuality('low')
    engine.capPixelRatio(0.5)
    console.info('[main] rasterizador de software detectado — resolução e qualidade reduzidas.')
  }
  if (deferAO) postFX.passes.ao.enabled = false

  // O compilador de shaders do driver trabalha ao lado do main thread, desde já.
  const warmup = new Warmup(engine, postFX)
  const effectsLinked = postFX.linkEffects()
  lightingModule.linkEnvironment(engine.renderer)

  performance.mark('msx:prewarm')
  engine.setMaterials(await createMaterialLibrary(engine.renderer))

  // Lighting first: every model samples `scene.environment` while building. The monitor
  // follows because its LED is the only other light, and programs depend on the light count:
  // from here on, each module's programs can be requested as soon as it is built.
  const interactions = createInteractions(engine.context)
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
    const group = await engine.register(module)
    if (module === lightingModule) continue
    if (module === crtMonitorModule) warmup.add(effectsLinked, () => postFX.primeEffects())
    warmup.addScene(module === crtMonitorModule ? engine.scene : group)
  }
  performance.mark('msx:modules-done')
  await warmup.done
  performance.mark('msx:warm-done')

  const hud = createHud(interactions)
  // Qualidade adaptativa por medição (Windows/iGPU em D3D11 é o alvo típico). No rasterizador
  // de software nasce travada no degrau que o boot já aplicou, para não medir por cima.
  const adaptiveQuality = createAdaptiveQuality(engine, postFX)
  if (software) adaptiveQuality.lock(1)
  // O degrau travado acima religa o AO.
  if (deferAO) postFX.passes.ao.enabled = false

  window.__msx = {
    engine,
    cameraRig: engine.cameraRig,
    scene: engine.scene,
    interactions,
    hud,
    postFX,
    adaptiveQuality,
    three: { Vector3, Matrix4 },
  }

  /** Nenhum quadro espera pela compilação do AO. */
  const enableAO = async (): Promise<void> => {
    if (adaptiveQuality.tier >= 2) return
    const { ao } = postFX.passes
    ao.enabled = true
    const linked = postFX.linkEffects()
    ao.enabled = false
    await linked
    // Lido de novo: a qualidade pode ter mudado durante a espera.
    postFX.passes.ao.enabled = adaptiveQuality.tier < 2
    engine.requestRender(2)
  }

  engine.onReady(() => {
    window.__msxReady = true
    delete hud.element.dataset['boot']
    hideBootVeil()
    if (!deferAO) return
    // Sem timeout um thread ocupado adia o ócio indefinidamente, e a escada adaptativa
    // (≥ 120 quadros) religaria o AO a frio em meio à interação. O Safari não tem a função.
    if ('requestIdleCallback' in window) window.requestIdleCallback(() => void enableAO(), { timeout: 1000 })
    else setTimeout(() => void enableAO(), 250)
  })
  engine.start()
}

async function bootstrap(): Promise<void> {
  // O véu de boot pinta antes de qualquer trabalho pesado (contexto WebGL,
  // texturas, cena): primeiro quadro estável e imediato, boot logo em seguida.
  await afterFirstPaint()

  let engine: Engine
  try {
    engine = new Engine(document.getElementById('app')!)
  } catch (error) {
    console.error('[main] sem contexto WebGL2:', error)
    showBootFailure('Seu navegador não suporta WebGL2 — não é possível montar a cena.')
    return
  }
  const withdrawRecovery = watchInterruptions(engine)
  // Published before the scene is built so the capture harness never races the loader.
  window.__msxReady = false
  window.__msxCamera = (pose) => engine.cameraRig.jumpTo(pose)

  try {
    await assemble(engine)
  } catch (error) {
    console.error('[main] falha ao inicializar a cena:', error)
    showBootFailure('Não foi possível montar a cena. Verifique o console para detalhes.')
    engine.dispose()
    withdrawRecovery()
  }
}

void bootstrap()
