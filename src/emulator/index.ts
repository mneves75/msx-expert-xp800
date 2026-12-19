import type * as THREE from 'three'

import type { ScreenSource } from '../core/types.ts'
import {
  CrtProcessor,
  CrtWarmup,
  type CrtProcessorOptions,
  type CrtTuning,
} from './CrtShader.ts'
import { ProceduralScreen } from './ProceduralScreen.ts'
import {
  WebMsxBridge,
  WebMsxUnavailableError,
  type WebMsxBridgeOptions,
  type WebMsxFailure,
} from './WebMsxBridge.ts'

export { CrtProcessor, CrtWarmup, DEFAULT_CRT_TUNING } from './CrtShader.ts'
export type { CrtProcessorOptions, CrtTuning } from './CrtShader.ts'
export { ProceduralScreen, TMS9918_PALETTE } from './ProceduralScreen.ts'
export {
  WebMsxBridge,
  WebMsxUnavailableError,
  WEBMSX_SCRIPT_INTEGRITY,
  WEBMSX_SCRIPT_URL,
  buildDemoRom,
} from './WebMsxBridge.ts'
export type { WebMsxBridgeOptions, WebMsxFailure } from './WebMsxBridge.ts'

function abortError(): DOMException {
  return new DOMException('Inicialização da tela cancelada.', 'AbortError')
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function forwardAbort(
  source: AbortSignal | undefined,
  target: AbortController,
): () => void {
  if (source === undefined) return () => undefined
  const abort = (): void => target.abort()
  if (source.aborted) abort()
  else source.addEventListener('abort', abort, { once: true })
  return () => source.removeEventListener('abort', abort)
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      cleanup()
      reject(abortError())
    }
    const cleanup = (): void => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    void promise.then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

/**
 * Fábrica da fonte de vídeo (SPEC §9).
 *
 * Tenta o WebMSX; se ele não puder ser usado — CDN fora, rede bloqueada, SRI
 * recusada, canvas contaminado — cai no renderer procedural sem baixar o padrão
 * visual. Quem venceu fica exposto em {@link ScreenPipeline.kind}.
 *
 * O download de 1,5 MB só acontece quando há cartucho a rodar (`webMsxNeedsCartridge`):
 * nunca no carregamento da página nem só por ligar a máquina (SPEC §9).
 */

interface ScreenRouteOptions extends WebMsxBridgeOptions {
  /**
   * Força um caminho. `'procedural'` nem tenta a rede (útil para captura de
   * telas determinística e para desenvolvimento offline).
   */
  readonly prefer?: 'webmsx' | 'procedural'
  /**
   * Só busca o WebMSX quando há cartucho inserido.
   *
   * O C-BIOS não traz BASIC — o BASIC do MSX é ROM proprietária da Microsoft e o
   * invariante #1 proíbe embarcá-la. Então, com os slots vazios, o WebMSX só
   * consegue mostrar "No cartridge found" e o teclado não faz nada: um beco sem
   * saída logo na primeira interação. A máquina real faz o contrário — sem
   * cartucho ela cai no BASIC, com cartucho ela dá boot no jogo.
   *
   * Com esta opção a rota reproduz o comportamento real: slots vazios ficam no
   * renderizador procedural, que tem prompt BASIC de verdade, e o WebMSX entra
   * quando há um cartucho para ele rodar (que é o que o C-BIOS sabe fazer).
   */
  readonly webMsxNeedsCartridge?: boolean
  /**
   * Quanto esperar pelo WebMSX antes de acender a tela procedural, em ms.
   * Padrão 500: se a CDN responde rápido, o usuário nunca vê a troca.
   */
  readonly gracePeriodMs?: number
  /** Chamado quando a fonte ativa muda (a textura muda de identidade junto). */
  readonly onSourceChanged?: (source: ScreenSource) => void
}

export interface ScreenPipelineOptions extends ScreenRouteOptions {
  readonly renderer: THREE.WebGLRenderer
  readonly crt?: CrtProcessorOptions
}

type Slot = 'A' | 'B'

// A sala fica dormente após a última ejeção. Só uma tentativa pode usá-la
// por vez, inclusive enquanto o cancelamento anterior termina.
type Route =
  | { phase: 'procedural'; bridge: WebMsxBridge | null }
  | { phase: 'loading'; bridge: WebMsxBridge; controller: AbortController }
  | { phase: 'webmsx'; bridge: WebMsxBridge }
  | { phase: 'failed'; reason: WebMsxFailure }
  | { phase: 'disposed' }

class RoutedScreenSource implements ScreenSource {
  public readonly procedural: ProceduralScreen
  private readonly innerOptions: WebMsxBridgeOptions
  private route: Route = { phase: 'procedural', bridge: null }
  private powered = false
  private graceTimer: number | null = null
  private readonly pendingSlots = new Set<Slot>()
  private readonly desiredCartridges = new Map<Slot, string>()
  private resolveReady: ((kind: 'webmsx' | 'procedural') => void) | null = null

  public readonly ready: Promise<'webmsx' | 'procedural'>

  /**
   * ROM carregada pelo usuário (nunca sai do navegador). Quando presente, o
   * cartucho preto genérico (`preto-generico`) resolve para ela — o provider
   * composto abaixo tem precedência sobre os cartuchos autorais embutidos, e o
   * `romProvider` externo das opções continua valendo para os demais ids.
   */
  private localRom: Uint8Array | null = null

  public constructor(private readonly options: ScreenRouteOptions) {
    this.innerOptions = {
      ...options,
      romProvider: async (romId: string): Promise<Uint8Array | null> => {
        if (romId === 'preto-generico' && this.localRom !== null) return this.localRom
        return (await options.romProvider?.(romId)) ?? null
      },
    }
    this.procedural = new ProceduralScreen()
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve
    })
  }

  /**
   * Instala (ou remove, com `null`) a ROM local do cartucho preto. Só afeta a
   * rota WebMSX — o renderizador procedural não executa Z80 e segue mostrando a
   * própria splash do cartucho genérico.
   */
  public setLocalRom(bytes: Uint8Array | null): void {
    this.localRom = bytes
  }

  private get active(): ScreenSource {
    return this.route.phase === 'webmsx' ? this.route.bridge : this.procedural
  }

  public get fallbackReason(): WebMsxFailure | null {
    return this.route.phase === 'failed' ? this.route.reason : null
  }

  public get kind(): 'webmsx' | 'procedural' {
    return this.active.kind
  }

  public get width(): number {
    return this.active.width
  }

  public get height(): number {
    return this.active.height
  }

  public get texture(): THREE.Texture {
    return this.active.texture
  }

  public async start(signal?: AbortSignal): Promise<void> {
    if (this.route.phase === 'disposed') throw new Error('A fonte de tela já foi descartada.')
    if (signal?.aborted === true) throw abortError()
    this.powered = true
    if (this.resolveReady === null) {
      await this.active.start(signal)
      this.launchWebMsxAttempt(signal)
    } else if (this.route.phase === 'loading' || this.launchWebMsxAttempt(signal)) {
      await raceWithAbort(this.ready, signal)
    } else {
      await this.activateProcedural(signal)
    }
  }

  private launchWebMsxAttempt(signal?: AbortSignal): boolean {
    if (
      this.route.phase !== 'procedural' ||
      !this.powered ||
      this.options.prefer === 'procedural' ||
      !this.webMsxHasWorkToDo()
    ) return false

    const controller = new AbortController()
    const detachAbort = forwardAbort(signal, controller)
    const bridge = this.route.bridge ?? new WebMsxBridge(this.innerOptions)
    const attempt = { phase: 'loading', bridge, controller } as const
    this.route = attempt
    for (const slot of this.desiredCartridges.keys()) this.pendingSlots.add(slot)

    if (this.resolveReady !== null) {
      // Ao fim da carência, `ready` resolve e o chamador já tem uma fonte visível.
      // O WebMSX continua subindo em paralelo e pode promover a rota mais tarde.
      const grace = this.options.gracePeriodMs ?? 500
      this.graceTimer = globalThis.setTimeout(() => {
        this.graceTimer = null
        void this.activateProcedural(controller.signal)
      }, grace)
    }

    void bridge
      .start(controller.signal)
      .then(() => this.promoteToWebMsx(bridge, controller.signal))
      .catch((error: unknown) => this.handleStartupFailure(bridge, error, controller.signal))
      .finally(() => {
        detachAbort()
        if (this.route !== attempt) return
        // Um liga-desliga ou ejeta-reinsere pode ter pedido outra tentativa
        // enquanto a ponte terminava de cancelar esta.
        this.route = { phase: 'procedural', bridge }
        if (this.resolveReady === null || !signal?.aborted) this.launchWebMsxAttempt()
      })
    return true
  }

  private cancelPromotion(): void {
    this.clearGrace()
    if (this.route.phase !== 'loading') return
    // Uma ROM pode já ter chegado à sala antes de o cancelamento ser
    // observado. Reconciliar também se ela sair com a ponte dormente.
    for (const slot of this.desiredCartridges.keys()) this.pendingSlots.add(slot)
    this.route.controller.abort()
    this.route.bridge.stop()
  }

  public stop(): void {
    this.powered = false
    this.cancelPromotion()
    this.active.stop()
  }

  public reset(): void {
    if (!this.powered) return
    this.active.reset()
  }

  public sendKey(code: string, down: boolean): void {
    if (!this.powered) return
    this.active.sendKey(code, down)
  }

  public async insertCartridge(slot: 'A' | 'B', romId: string): Promise<void> {
    if (!this.powered) {
      throw new Error('Ligue o computador antes de carregar o cartucho.')
    }
    const previous = this.desiredCartridges.get(slot)
    this.desiredCartridges.set(slot, romId)
    if (this.route.phase === 'loading') this.pendingSlots.add(slot)
    try {
      await this.active.insertCartridge(slot, romId)
    } catch (error) {
      if (previous === undefined) this.desiredCartridges.delete(slot)
      else this.desiredCartridges.set(slot, previous)
      throw error
    }
    this.launchWebMsxAttempt()
  }

  public ejectCartridge(slot: 'A' | 'B'): void {
    if (!this.powered) return
    this.desiredCartridges.delete(slot)
    this.active.ejectCartridge(slot)
    if (this.route.phase === 'loading') this.pendingSlots.add(slot)
    // Tirou o último cartucho: sem ele o C-BIOS volta a "No cartridge found", que é
    // justamente o beco sem saída que esta rota existe para evitar.
    if (this.options.webMsxNeedsCartridge !== true || this.desiredCartridges.size > 0) return

    this.cancelPromotion()
    if (this.route.phase === 'webmsx') {
      void this.returnToProcedural().catch((error: unknown) => {
        console.warn('[MSX] falha ao voltar para o emulador interno após ejetar.', error)
      })
    }
  }

  /** Existe cartucho a rodar — ou a rota não exige um? */
  private webMsxHasWorkToDo(): boolean {
    if (this.options.webMsxNeedsCartridge !== true) return true
    return this.desiredCartridges.size > 0
  }

  /**
   * Devolve a tela ao renderizador procedural sem marcar o WebMSX como indisponível:
   * não houve falha nenhuma, o usuário só ficou sem cartucho. A ponte fica dormente,
   * desligada (sem CPU nem áudio), e a próxima inserção a religa. Descartá-la obrigava
   * a reavaliar o wmsx.js a cada ciclo: medidos +1,5–2 MB de heap retidos por ejeção.
   */
  private async returnToProcedural(): Promise<void> {
    if (this.route.phase !== 'webmsx') return
    const bridge = this.route.bridge
    bridge.stop()
    this.route = { phase: 'procedural', bridge }
    await this.syncProceduralCartridges()
    if (!this.powered || this.active !== this.procedural) return
    this.options.onSourceChanged?.(this.procedural)
  }

  public update(dt: number): void {
    try {
      this.active.update(dt)
    } catch (error) {
      if (!this.handleRuntimeFailure(error)) throw error
    }
  }

  public dispose(): void {
    if (this.route.phase === 'disposed') return
    this.stop()
    if ('bridge' in this.route) this.route.bridge?.dispose()
    this.route = { phase: 'disposed' }
    this.pendingSlots.clear()
    this.procedural.dispose()
  }

  /**
   * Uma falha depois da promoção derruba o WebMSX uma única vez e mantém o tubo
   * alimentado pelo fallback. Retorna `true` quando houve demotion.
   */
  public handleRuntimeFailure(error: unknown): boolean {
    if (this.route.phase !== 'webmsx') return false
    const { bridge } = this.route
    const reason = error instanceof DOMException && error.name === 'SecurityError'
      ? 'canvas-contaminado'
      : 'erro-interno'
    this.route = { phase: 'failed', reason }
    bridge.dispose()

    if (this.powered) {
      void this.syncProceduralCartridges().catch((fallbackError: unknown) => {
        console.warn('[MSX] falha ao restaurar cartuchos no emulador interno.', fallbackError)
      })
      this.options.onSourceChanged?.(this.procedural)
    }
    this.options.onNotice?.('O emulador externo falhou — alternando para o emulador interno.')
    console.warn('[MSX] WebMSX falhou durante a execução; usando o renderer procedural.', error)
    this.settleFirstUsable('procedural')
    return true
  }

  private clearGrace(): void {
    if (this.graceTimer === null) return
    globalThis.clearTimeout(this.graceTimer)
    this.graceTimer = null
  }

  private settleFirstUsable(kind: 'webmsx' | 'procedural'): void {
    this.resolveReady?.(kind)
    this.resolveReady = null
  }

  private async activateProcedural(signal?: AbortSignal): Promise<void> {
    if (this.resolveReady === null || !this.powered || isSignalAborted(signal)) return
    await this.procedural.start(signal)
    if (this.powered && !isSignalAborted(signal)) this.settleFirstUsable('procedural')
  }

  private async promoteToWebMsx(
    bridge: WebMsxBridge,
    signal: AbortSignal,
  ): Promise<void> {
    // Retire o slot antes de aguardar: uma mudança durante a leitura da ROM
    // o recoloca na fila, mesmo se o outro slot continuar ocupado.
    for (const slot of this.pendingSlots) {
      if (signal.aborted) return
      this.pendingSlots.delete(slot)
      const romId = this.desiredCartridges.get(slot)
      if (romId === undefined) bridge.ejectCartridge(slot)
      else await bridge.insertCartridge(slot, romId)
    }
    if (signal.aborted || !this.webMsxHasWorkToDo()) return
    this.clearGrace()
    this.procedural.stop()
    this.route = { phase: 'webmsx', bridge }
    this.options.onSourceChanged?.(bridge)
    this.settleFirstUsable('webmsx')
  }

  private async handleStartupFailure(
    bridge: WebMsxBridge,
    error: unknown,
    signal: AbortSignal,
  ): Promise<void> {
    this.clearGrace()
    if (signal.aborted || !this.powered) return
    bridge.dispose()
    const reason = error instanceof WebMsxUnavailableError ? error.reason : 'erro-interno'
    this.route = { phase: 'failed', reason }
    this.pendingSlots.clear()
    console.warn(
      `[MSX] WebMSX indisponível (${this.fallbackReason}); usando o renderer procedural.`,
      error,
    )
    this.options.onNotice?.(describeFailure(reason))
    await this.activateProcedural()
  }

  /**
   * Reconcilia os slots da procedural com `desiredCartridges` ao reativá-la.
   *
   * Enquanto o WebMSX manda, a procedural fica dormente e não vê inserções nem
   * ejeções — e o `ejectCartridge` dela é um no-op parada (`!running`). Religar
   * sem reconciliar ressuscitava um cartucho-fantasma: ejetar o último cartucho
   * voltava para a *splash* do cartucho em vez do prompt BASIC vazio.
   *
   * Cada slot é ejetado antes da inserção desejada e uma inserção recusada (ROM
   * sem suporte interno) não aborta o outro slot: melhor o BASIC limpo do que um
   * fantasma sobrevivendo a um `insertCartridge` que rejeitou.
   */
  private async syncProceduralCartridges(): Promise<void> {
    await this.procedural.start()
    for (const slot of ['A', 'B'] as const) {
      if (!this.powered) return
      this.procedural.ejectCartridge(slot)
      const romId = this.desiredCartridges.get(slot)
      if (romId === undefined) continue
      try {
        await this.procedural.insertCartridge(slot, romId)
      } catch (error) {
        console.warn(
          `[MSX] cartucho “${romId}” não pôde ser restaurado no emulador interno.`,
          error,
        )
      }
    }
  }
}

function describeFailure(reason: WebMsxFailure): string {
  switch (reason) {
    case 'offline':
      return 'Sem conexão — rodando o emulador interno.'
    case 'script-bloqueado':
      return 'Emulador externo bloqueado — rodando o emulador interno.'
    case 'tempo-esgotado':
      return 'A CDN demorou demais — rodando o emulador interno.'
    case 'canvas-contaminado':
      return 'Vídeo do emulador externo inacessível — rodando o emulador interno.'
    case 'canvas-ausente':
    case 'api-ausente':
    case 'sem-dom':
    case 'erro-interno':
      return 'Emulador externo indisponível — rodando o emulador interno.'
  }
}

/**
 * Conveniência: fonte + tubo num objeto só.
 *
 * `texture` já é a saída processada pelo {@link CrtProcessor} e tem identidade
 * estável — dá para plugar uma única vez em `CrtMonitorModule.setScreenTexture()`
 * no boot e nunca mais pensar nisso, inclusive quando o WebMSX substituir o
 * renderer procedural no meio do caminho.
 *
 * O passe do tubo anda dentro de `update()` e a rampa de aquecimento se conduz
 * a partir de `start()`/`stop()`:
 * ```ts
 * const tela = new ScreenPipeline({ renderer })
 * monitor.setScreenTexture(tela.texture)   // uma vez, no boot
 * // a cada frame, antes do render da cena:
 * tela.update(dt)
 * ```
 */
export class ScreenPipeline implements ScreenSource {
  private static readonly CRT_FRAME_INTERVAL = 1 / 60
  private static readonly CRT_FRAME_TOLERANCE = 1 / 1000

  public readonly crt: CrtProcessor
  private readonly routed: RoutedScreenSource
  private readonly renderer: THREE.WebGLRenderer
  private readonly autoSizeCrt: boolean
  private readonly warmup = new CrtWarmup()
  private readonly onNotice: ((message: string) => void) | undefined
  private crtFrameDebt = 0
  private crtElapsed = 0
  private crtDirty = true
  private processingFailed = false
  private disposed = false

  public constructor(options: ScreenPipelineOptions) {
    const { renderer, crt, ...routeOptions } = options
    this.routed = new RoutedScreenSource({
      ...routeOptions,
      onSourceChanged: (source) => {
        this.crt.setSource(source.texture, source.width, source.height)
        this.markCrtDirty()
        options.onSourceChanged?.(source)
      },
    })
    this.renderer = renderer
    this.autoSizeCrt = crt?.width === undefined && crt?.height === undefined
    this.onNotice = options.onNotice
    this.crt = new CrtProcessor(this.routed.texture, {
      sourceWidth: this.routed.width,
      sourceHeight: this.routed.height,
      ...crt,
    })
  }

  public get kind(): 'webmsx' | 'procedural' {
    return this.routed.kind
  }

  public get fallbackReason(): WebMsxFailure | null {
    return this.routed.fallbackReason
  }

  public get ready(): Promise<'webmsx' | 'procedural'> {
    return this.routed.ready
  }

  public get width(): number {
    return this.routed.width
  }

  public get height(): number {
    return this.routed.height
  }

  /** Saída do tubo, pronta para o material da tela. Identidade estável. */
  public get texture(): THREE.Texture {
    return this.crt.texture
  }

  /** Textura crua do emulador, antes do vidro. Útil para depuração. */
  public get rawTexture(): THREE.Texture {
    return this.routed.texture
  }

  /** ROM local do cartucho preto — ver {@link RoutedScreenSource.setLocalRom}. */
  public setLocalRom(bytes: Uint8Array | null): void {
    this.routed.setLocalRom(bytes)
  }

  public start(signal?: AbortSignal): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('O pipeline de tela já foi descartado.'))
    this.warmup.powerOn()
    this.markCrtDirty()
    return this.routed.start(signal)
  }

  public stop(): void {
    this.warmup.powerOff()
    this.routed.stop()
    this.markCrtDirty()
  }

  public reset(): void {
    this.routed.reset()
    this.markCrtDirty()
  }

  public sendKey(code: string, down: boolean): void {
    this.routed.sendKey(code, down)
  }

  public insertCartridge(slot: 'A' | 'B', romId: string): Promise<void> {
    return this.routed.insertCartridge(slot, romId)
  }

  public ejectCartridge(slot: 'A' | 'B'): void {
    this.routed.ejectCartridge(slot)
  }

  public update(dt: number): void {
    if (this.disposed) return
    this.routed.update(dt)
    // O VDP pode trocar de modo e mudar o quadro do sinal. Reconciliar aqui é
    // barato e evita que o tubo fique espaçando scanline pelo tamanho errado.
    const size = this.crt.sourceSize
    if (size.x !== this.routed.width || size.y !== this.routed.height) {
      this.crt.setSource(this.routed.texture, this.routed.width, this.routed.height)
      this.markCrtDirty()
    }
    this.updateCrtSize(this.renderer)
    const tickDt = Math.max(dt, 0)
    this.crtFrameDebt += tickDt
    this.crtElapsed += tickDt
    if (
      !this.crtDirty &&
      this.crtFrameDebt + ScreenPipeline.CRT_FRAME_TOLERANCE <
        ScreenPipeline.CRT_FRAME_INTERVAL
    ) {
      return
    }
    const renderDt = this.crtElapsed
    this.crtElapsed = 0
    if (this.crtDirty) this.crtFrameDebt = Math.min(this.crtFrameDebt, ScreenPipeline.CRT_FRAME_INTERVAL)
    this.crtFrameDebt = Math.max(0, this.crtFrameDebt - ScreenPipeline.CRT_FRAME_INTERVAL)
    this.crtDirty = false
    this.crt.setWarmup(this.warmup.update(renderDt))
    this.renderCrt(this.renderer, renderDt)
  }

  public setTuning(patch: Partial<CrtTuning>): void {
    this.crt.setTuning(patch)
    this.markCrtDirty()
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.crt.dispose()
    this.routed.dispose()
  }

  private renderCrt(renderer: THREE.WebGLRenderer, dt: number): void {
    if (this.processingFailed) return
    try {
      const average = this.routed.kind === 'procedural' ? this.routed.procedural.frameAverage : undefined
      this.crt.render(renderer, dt, average)
    } catch (error) {
      if (this.routed.handleRuntimeFailure(error)) {
        this.crt.setSource(this.routed.texture, this.routed.width, this.routed.height)
        this.markCrtDirty()
        return
      }
      this.processingFailed = true
      this.onNotice?.('O processamento do tubo falhou; a imagem foi preservada.')
      console.warn('[MSX] processamento do tubo interrompido após uma falha.', error)
    }
  }

  private markCrtDirty(): void {
    this.crtDirty = true
  }

  private updateCrtSize(renderer: THREE.WebGLRenderer): void {
    if (!this.autoSizeCrt) return
    const sourceWidth = Math.max(this.routed.width, 1)
    const sourceHeight = Math.max(this.routed.height, 1)
    const baseWidth = 1536
    const baseHeight = 1152
    const minScale = Math.max(
      (sourceWidth * 2) / baseWidth,
      (sourceHeight * 2) / baseHeight,
    )
    const scale = Math.min(
      1,
      Math.max(minScale, renderer.domElement.width / baseWidth),
    )
    if (this.crt.setSize(Math.round(baseWidth * scale), Math.round(baseHeight * scale))) {
      this.markCrtDirty()
    }
  }
}
