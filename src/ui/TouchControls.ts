import type { InteractionsHandle, InteractionsState } from '../interaction/Interactions'

const GAME = 'arcade-vermelho'
const KEYS = [
  ['ArrowLeft', '←', 'Esquerda'],
  ['ArrowUp', '↑', 'Cima'],
  ['ArrowRight', '→', 'Direita'],
  ['ArrowDown', '↓', 'Baixo'],
  ['Space', 'Espaço', 'Espaço · iniciar ou jogar de novo'],
] as const

/** Each captured finger owns its key independently of the 3D and physical keyboards. */
export class TouchControls {
  private readonly play = document.createElement('button')
  private readonly pad = document.createElement('div')
  private readonly held = new Map<number, string>()

  constructor(root: HTMLElement, private readonly interactions: InteractionsHandle) {
    this.play.className = 'hud__play'
    this.play.type = 'button'
    this.play.textContent = 'Jogar Super Cósmico'
    this.play.addEventListener('click', () => {
      this.interactions.insertCartridge('A', GAME)
      if (this.interactions.getState().slotA?.id !== GAME) return
      this.interactions.setPower(true)
      this.interactions.focusScreen()
    })
    this.pad.className = 'hud__pad'
    this.pad.setAttribute('role', 'group')
    this.pad.setAttribute('aria-label', 'Controle do jogo')
    for (const [code, text, label] of KEYS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.setAttribute('aria-label', label)
      button.dataset['key'] = code
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return
        button.setPointerCapture(event.pointerId)
        this.held.set(event.pointerId, code)
        this.interactions.pressKey(code, `pad:${event.pointerId}`)
      })
      // Keyboard and assistive activation have no pointer sequence.
      button.addEventListener('click', (event) => {
        if (event.detail === 0) this.interactions.tapKey(code)
      })
      this.pad.appendChild(button)
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.pad.addEventListener(type, (event) => this.release(event.pointerId, type !== 'pointerup'))
    }
    root.append(this.play, this.pad)
    window.addEventListener('blur', this.releaseAll)
    document.addEventListener('visibilitychange', this.releaseAll)
  }

  update(state: InteractionsState, visible: boolean): void {
    const empty = !state.slotA && !state.slotB
    this.play.toggleAttribute('hidden', !visible || !empty)
    this.pad.toggleAttribute('hidden', !visible || empty || !state.power.on || state.emulator !== 'webmsx')
    if (this.pad.hidden) this.releaseAll()
  }

  private release(id: number, cancelled: boolean): void {
    const code = this.held.get(id)
    if (!code) return
    this.held.delete(id)
    this.interactions.releaseKey(code, `pad:${id}`, cancelled)
  }

  private readonly releaseAll = (): void => {
    for (const id of this.held.keys()) this.release(id, true)
  }

  dispose(): void {
    this.releaseAll()
    window.removeEventListener('blur', this.releaseAll)
    document.removeEventListener('visibilitychange', this.releaseAll)
  }
}
