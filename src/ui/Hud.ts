import './hud.css'
import { ariaKeyshortcuts, formatShortcut } from '@ui-sdk/core/shortcuts'
import {
  LOCAL_ROM_MAX_BYTES,
  type Interactions,
  type InteractionsState,
  type SlotId,
} from '../interaction/Interactions'
import { TouchControls } from './TouchControls'

/** Native DOM controls over one injected interaction module. */
export type { Hud as HudHandle }

declare global {
  interface Window {
    /** Capture and debug handle. */
    __msxHud?: Hud
  }
}

// ─── Texto (pt-BR) ───────────────────────────────────────────────────────────────

/** O que se repete ou depende do estado; o resto está junto do elemento que o mostra. */
const TXT = {
  powerOff: 'Desligado',
  powerOn: 'Ligado',
  powerWarming: 'Aquecendo',
  emptySlot: 'Sem cartucho',
  solid: 'Sólido',
  wireframe: 'Aramado',
  xray: 'Raio-X',
  turnOn: 'Ligar',
  turnOff: 'Desligar',
  insert: 'Inserir cartucho',
  eject: 'Ejetar',
  loadRom: 'Carregar ROM…',
  reset: 'Reiniciar',
} as const

const EMULATOR_NAME = {
  webmsx: 'WebMSX · C-BIOS',
  // Sem cartucho esta é a rota normal, não uma falha: é o BASIC que roda no
  // renderizador próprio. Uma falha real do WebMSX tem aviso próprio.
  procedural: 'MSX BASIC · interno',
} as const

/** Cada gesto, com o mouse e com os dedos. */
const GESTURES = [
  ['Orbitar', 'arrastar', 'um dedo'],
  ['Deslocar', 'botão direito', 'dois dedos'],
  ['Zoom', 'rolar', 'pinça'],
] as const

/** Rótulos curtos: a tabela é de referência rápida, o rótulo completo está no botão. */
const SHORTCUTS = [
  ['L', 'Liga / desliga'],
  ['A', 'Cartucho A'],
  ['B', 'Cartucho B'],
  ['R', TXT.reset],
  ['V', 'Vista'],
  ['W', TXT.wireframe],
  ['X', TXT.xray],
  ['G', 'Girar'],
  ['H', 'Ocultar'],
  ['P', 'Ir ao painel (Esc volta)'],
] as const

/** No celular o console é uma folha modal. */
const DIALOG_ATTRIBUTES = {
  role: 'dialog',
  'aria-modal': 'true',
  'aria-labelledby': 'hud-sheet-title',
  'aria-describedby': 'hud-notice',
} as const

// Strip Unicode bidi isolates emitted by @ui-sdk/core so visible labels and tests match cleanly.
const fmtKey = (shortcut: string): string => formatShortcut(shortcut).replace(/[\u2066-\u2069]/g, '')

// ─── Helpers de DOM ──────────────────────────────────────────────────────────────

type Attributes = Readonly<Record<string, string>>

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...content: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  node.append(...content)
  return node
}

/** Escreve só quando muda — evita que leitores de tela reanunciem o mesmo valor. */
function setText(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function setAttr(node: Element, name: string, value: string): void {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

/** Grupo com contorno hairline e rótulo encaixado na borda — vide painel traseiro. */
function group(title: string, id: string, ...body: Node[]): HTMLElement {
  const titleId = `hud-grp-${id}`
  const heading = el('h2', { class: 'hud__group-title', id: titleId }, title)
  return el(
    'section',
    { class: 'hud__group', 'aria-labelledby': titleId },
    el('div', { class: 'hud__group-head' }, heading),
    el('div', { class: 'hud__group-body' }, ...body),
  )
}

/** Lista de termos, cada um com o seu `dd`. */
function definitions(className: string, rows: readonly (readonly [string, HTMLElement])[]): HTMLElement {
  return el('dl', { class: className }, ...rows.flatMap(([term, value]) => [el('dt', {}, term), value]))
}

function button(attributes: Attributes, onClick: () => void, ...content: (Node | string)[]): HTMLButtonElement {
  const node = el('button', { type: 'button', ...attributes }, ...content)
  node.addEventListener('click', onClick)
  return node
}

function actionButton(
  label: string,
  shortcut: string | null,
  onClick: () => void,
  attributes: Attributes = {},
): HTMLButtonElement {
  const text = el('span', { class: 'hud__btn-label' }, label)
  if (shortcut === null) return button({ class: 'hud__btn', ...attributes }, onClick, text)
  // O atalho é decoração: o leitor de tela já recebe o rótulo (e o aria-label).
  const key = el('span', { class: 'hud__btn-key', 'aria-hidden': 'true' }, fmtKey(shortcut))
  const keys = ariaKeyshortcuts(shortcut)
  return button({ class: 'hud__btn', 'aria-keyshortcuts': keys, ...attributes }, onClick, text, key)
}

/** Alternador: mesmo corpo do botão de ação, mais um LED de estado à esquerda. */
function toggleButton(label: string, shortcut: string, onClick: () => void): HTMLButtonElement {
  const node = actionButton(label, shortcut, onClick)
  node.prepend(el('span', { class: 'hud__led', 'aria-hidden': 'true' }))
  return node
}

/** A explicação de um botão: visível, na dica e na descrição acessível. */
function hintFor(node: HTMLButtonElement, id: string, text: string): HTMLElement {
  node.title = text
  node.setAttribute('aria-describedby', id)
  return el('p', { class: 'hud__hint', id }, text)
}

// ─── Implementação ───────────────────────────────────────────────────────────────

/** O que o HUD mostra de um compartimento: a leitura em "Estado" e a linha em "Cartuchos". */
interface SlotView {
  readonly readout: HTMLElement
  readonly row: HTMLElement
  readonly select: HTMLSelectElement
  readonly insert: HTMLButtonElement
  readonly eject: HTMLButtonElement
}

class Hud {
  readonly element: HTMLElement

  private state: InteractionsState
  private chromeVisible = true
  private readonly mobile = window.matchMedia('(max-width: 56rem), (max-height: 42rem)')
  private sheetOpen = false
  /**
   * Aberta por Alt+P, a folha devolve o foco a quem o tinha (em geral o `body`, ou seja,
   * o MSX). Aberta pelo botão "Painel", o foco volta ao lançador, como pede o WCAG.
   */
  private sheetReturnFocus: Element | null = null
  /** O `pointerdown` que começou a arrastar a folha. */
  private sheetDrag: PointerEvent | null = null
  /** A última ROM escolhida no seletor de arquivo. */
  private chosenRom: File | null = null

  // Nós que o render atualiza.
  private readonly powerLamp = el('span', { class: 'hud__lamp', 'aria-hidden': 'true' })
  private readonly powerValue = el('span', { class: 'hud__readout-text' })
  private readonly powerReadout = el('dd', {}, this.powerLamp, this.powerValue)
  private readonly displayReadout = el('dd', { 'data-tone': 'live' })
  private readonly emulatorReadout = el('dd')
  private readonly slots: Readonly<Record<SlotId, SlotView>>
  private readonly powerButton = actionButton(
    TXT.turnOn,
    'alt+L',
    () => this.interactions.setPower(!this.state.power.on),
    // Alt+L aciona; Alt+P leva o foco do teclado até aqui (entrada do painel).
    { class: 'hud__btn hud__btn--primary', 'aria-keyshortcuts': 'Alt+L Alt+P' },
  )
  private readonly wireframeButton = toggleButton(TXT.wireframe, 'alt+W', () =>
    this.interactions.setWireframe(!this.state.wireframe),
  )
  private readonly xrayButton = toggleButton(TXT.xray, 'alt+X', () =>
    this.interactions.setXRay(!this.state.xray),
  )
  private readonly autoRotateButton = toggleButton('Rotação automática', 'alt+G', () =>
    this.interactions.setAutoRotate(!this.state.autoRotate),
  )
  private readonly console: HTMLElement
  private readonly sheetClose = button(
    { class: 'hud__sheet-close', 'aria-label': 'Fechar o painel de controles' },
    () => this.closeSheet(),
    'Fechar',
  )
  private readonly sheetToggleState = el('span', { class: 'hud__sheet-toggle-state' })
  private readonly sheetToggle = button(
    { class: 'hud__sheet-toggle', 'aria-controls': 'hud-console', 'aria-keyshortcuts': 'Alt+P' },
    () => this.openSheet(),
    el('span', {}, 'Painel'),
    this.sheetToggleState,
  )
  private readonly toast = el('p', { class: 'hud__toast hud__note', id: 'hud-notice' })
  private readonly announcer = el('p', { class: 'hud__sr', role: 'status', 'aria-live': 'polite' })
  private readonly touch: TouchControls

  constructor(private readonly interactions: Interactions) {
    this.state = interactions.getState()
    this.slots = { A: this.buildSlot('A'), B: this.buildSlot('B') }
    this.console = this.buildConsole()

    const title = el('h1', { class: 'hud__title' }, 'Gradiente Expert XP-800')
    const badge = el('span', { class: 'hud__msx', 'aria-hidden': 'true' }, 'MSX')
    const subtitle = el('p', { class: 'hud__subtitle' }, 'Computador MSX brasileiro · 1985')
    const titleRow = el('div', { class: 'hud__brand-row' }, title, badge)
    const brand = el('header', { class: 'hud__brand' }, titleRow, subtitle)
    const backdrop = el('div', { class: 'hud__sheet-backdrop', 'aria-hidden': 'true' })
    backdrop.addEventListener('click', () => this.closeSheet())
    this.element = el('div', { class: 'hud', 'data-boot': '1' }, brand, backdrop, this.console)
    this.touch = new TouchControls(this.element, interactions)
    // Fora do console: ele fica inert (folha fechada, Alt+H) e levaria junto a região
    // viva e os avisos disparados pela cena.
    this.element.append(this.sheetToggle, this.toast, this.announcer)

    this.element.addEventListener('mousedown', this.onButtonMouseDown)
    window.addEventListener('keydown', this.onKeyDown, { capture: true })
    window.addEventListener('pointerup', this.onSheetDragEnd)
    window.addEventListener('pointercancel', this.onSheetDragEnd)
    this.mobile.addEventListener('change', () => {
      this.forgetSheet()
      this.applySheet()
    })

    document.body.append(this.element)
    this.applySheet()
    interactions.subscribe((state) => {
      this.state = state
      this.render()
    })
  }

  // ── Construção ──────────────────────────────────────────────────────────────

  private buildSlot(slot: SlotId): SlotView {
    const label = el('span', { class: 'hud__row-label' }, `Slot ${slot}`)
    const select = el(
      'select',
      { class: 'hud__select', 'aria-label': `Escolher o cartucho do slot ${slot}` },
      ...this.interactions.cartridges.map(({ id, name }) => el('option', { value: id }, name)),
    )
    const insert = actionButton(
      TXT.insert,
      `alt+${slot}`,
      () => this.interactions.insertCartridge(slot, select.value),
      { 'aria-label': `${TXT.insert} no slot ${slot}` },
    )
    const eject = actionButton(TXT.eject, null, () => this.interactions.ejectCartridge(slot), {
      class: 'hud__btn hud__btn--compact',
      'aria-keyshortcuts': ariaKeyshortcuts(`alt+${slot}`),
      'aria-label': `${TXT.eject} o cartucho do slot ${slot}`,
    })
    const row = el('div', { class: 'hud__slot' }, label, select, insert, eject)
    return { readout: el('dd'), row, select, insert, eject }
  }

  private buildConsole(): HTMLElement {
    const grip = el('span', { class: 'hud__sheet-grip', 'aria-hidden': 'true' })
    const title = el('span', { class: 'hud__group-title', id: 'hud-sheet-title' }, 'Painel')
    const head = el('div', { class: 'hud__sheet-head' }, grip, title, this.sheetClose)
    head.addEventListener('pointerdown', (event) => {
      if (this.modal && event.isPrimary && event.button === 0) this.sheetDrag = event
    })

    const left = [this.buildStatus(), this.buildPower(), this.buildCartridges()]
    const right = [this.buildView(), this.buildShortcuts(), this.buildCredits()]
    return el(
      'div',
      { class: 'hud__console', id: 'hud-console' },
      head,
      el('div', { class: 'hud__dock hud__dock--left' }, ...left),
      el('div', { class: 'hud__dock hud__dock--right' }, ...right),
    )
  }

  private buildStatus(): HTMLElement {
    const readouts = definitions('hud__readouts', [
      ['Alimentação', this.powerReadout],
      ['Slot A', this.slots.A.readout],
      ['Slot B', this.slots.B.readout],
      ['Exibição', this.displayReadout],
      ['Emulação', this.emulatorReadout],
    ])
    return group('Estado', 'estado', readouts)
  }

  private buildPower(): HTMLElement {
    const reset = actionButton(TXT.reset, 'alt+R', () => this.interactions.reset())
    const hint = 'Empurra a tampa de um slot vazio — o Expert não tem tecla de reset.'
    const stack = el('div', { class: 'hud__stack' }, this.powerButton, reset)
    return group('Energia', 'energia', stack, hintFor(reset, 'hud-reset-hint', hint))
  }

  private buildCartridges(): HTMLElement {
    const stack = el('div', { class: 'hud__stack' }, this.slots.A.row, this.slots.B.row)
    // Input de arquivo escondido atrás de um botão normal. O iOS não conhece estas extensões e
    // só deixa escolher o arquivo por causa do tipo genérico.
    const input = el('input', {
      type: 'file',
      accept: '.rom,.bin,.mx1,.mx2,application/octet-stream',
      'aria-label': TXT.loadRom,
      hidden: '',
    })
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      input.value = ''
      if (file !== undefined) void this.loadRom(file)
    })
    const load = actionButton(TXT.loadRom, null, () => input.click())
    const hint = 'Roda um arquivo .rom seu no cartucho preto — o arquivo fica só no seu navegador.'
    return group('Cartuchos', 'cartuchos', stack, load, input, hintFor(load, 'hud-rom-hint', hint))
  }

  private buildView(): HTMLElement {
    const legend = definitions(
      'hud__legend',
      GESTURES.map(([gesture, fine, coarse]) => [
        gesture,
        el(
          'dd',
          {},
          el('span', { class: 'hud__pointer hud__pointer--fine' }, fine),
          el('span', { class: 'hud__pointer hud__pointer--coarse' }, coarse),
        ),
      ]),
    )
    const stack = el(
      'div',
      { class: 'hud__stack' },
      actionButton('Redefinir vista', 'alt+V', () => this.interactions.resetView()),
      this.wireframeButton,
      this.xrayButton,
      this.autoRotateButton,
    )
    return group('Vista', 'vista', legend, stack)
  }

  private buildShortcuts(): HTMLElement {
    const table = definitions(
      'hud__shortcuts',
      SHORTCUTS.map(([key, action]) => [fmtKey(`alt+${key}`), el('dd', {}, action)]),
    )
    const hint = 'Os atalhos exigem Alt/⌥ para não disputar as teclas com o MSX.'
    return group('Atalhos', 'atalhos', table, el('p', { class: 'hud__hint' }, hint))
  }

  private buildCredits(): HTMLElement {
    const credit = el(
      'p',
      { class: 'hud__credit' },
      'Emulação por ',
      el('strong', {}, 'WebMSX'),
      ' com C-BIOS, carregada sob demanda da CDN jsDelivr com verificação SRI — nada é ' +
        'redistribuído aqui. Homenagem sem vínculo oficial: MSX, Gradiente e Expert são ' +
        'marcas de seus respectivos titulares.',
    )
    const privacy = el(
      'p',
      { class: 'hud__credit' },
      el('a', { href: '/privacidade.html', target: '_blank', rel: 'noopener' }, 'Privacidade e medição'),
    )
    return group('Créditos', 'creditos', credit, privacy)
  }

  /** O arquivo nunca sai do navegador: a interação recebe os bytes e os põe no cartucho preto. */
  private async loadRom(file: File): Promise<void> {
    this.chosenRom = file
    // Recusa ANTES de ler: `.bin` aceita seleção acidental de imagens enormes,
    // e `arrayBuffer()` alocaria o arquivo inteiro só para rejeitá-lo depois.
    if (file.size > LOCAL_ROM_MAX_BYTES) {
      this.interactions.rejectLocalRom('too-big')
      return
    }
    const bytes = await file.arrayBuffer().catch(() => undefined)
    // A leitura lenta de um arquivo anterior não desfaz a escolha mais recente.
    if (this.chosenRom !== file) return
    if (bytes === undefined) this.interactions.rejectLocalRom('unreadable')
    else this.interactions.loadLocalRom(new Uint8Array(bytes), file.name)
  }

  // ── Bottom sheet ────────────────────────────────────────────────────────────

  /** A folha está aberta por cima da cena. */
  private get modal(): boolean {
    return this.sheetOpen && this.mobile.matches
  }

  private openSheet(): void {
    this.element.removeAttribute('data-keyboard')
    this.sheetReturnFocus = null
    this.sheetOpen = true
    this.applySheet()
    this.sheetClose.focus()
  }

  private closeSheet(): void {
    const back = this.sheetReturnFocus
    this.forgetSheet()
    this.applySheet()
    if (back === null) {
      this.sheetToggle.focus()
    } else if (back instanceof HTMLElement && back !== document.body && back.isConnected && !this.console.contains(back)) {
      back.focus()
    } else if (document.activeElement instanceof HTMLElement) {
      // O foco ficou na folha que acabou de virar inert: solta para o MSX.
      document.activeElement.blur()
    }
  }

  private forgetSheet(): void {
    this.sheetOpen = false
    this.sheetReturnFocus = null
    this.sheetDrag = null
  }

  private applySheet(): void {
    this.updateTouchControls()
    const mobile = this.mobile.matches
    if (mobile) this.element.dataset['sheet'] = this.sheetOpen ? 'open' : 'closed'
    else delete this.element.dataset['sheet']
    for (const [name, value] of Object.entries(DIALOG_ATTRIBUTES)) {
      if (mobile) setAttr(this.console, name, value)
      else this.console.removeAttribute(name)
    }
    // Fora da tela ⇒ fora da ordem de tabulação.
    this.console.toggleAttribute('inert', !this.chromeVisible || (mobile && !this.sheetOpen))
    setAttr(this.sheetToggle, 'aria-expanded', String(this.sheetOpen))
  }

  /** Um gesto curto para baixo no cabeçalho fecha a folha. */
  private readonly onSheetDragEnd = (event: PointerEvent): void => {
    const start = this.sheetDrag
    if (start?.pointerId !== event.pointerId) return
    this.sheetDrag = null
    const dx = event.clientX - start.clientX
    const dy = event.clientY - start.clientY
    if (event.type === 'pointercancel' || dy < 56 || dy <= Math.abs(dx)) return
    event.preventDefault()
    this.closeSheet()
  }

  /**
   * Clique de mouse foca o botão (Chrome/Firefox). Focado, ele engolia a digitação do
   * MSX e o próximo Espaço — comum numa linha BASIC — acionava o botão de novo. O
   * clique ainda dispara; o teclado e o foco programático da folha modal ficam intactos.
   */
  private readonly onButtonMouseDown = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return
    const pressed = event.target.closest('button')
    if (pressed === null || pressed.closest('[role="dialog"]') !== null) return
    event.preventDefault()
    // Um foco de teclado anterior (Tab, Alt+P) também sai: senão o clique o deixava
    // no botão e o Espaço seguinte acionava o botão em vez de ir para o MSX.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && this.element.contains(focused)) focused.blur()
  }

  setChromeVisible(visible: boolean): void {
    this.chromeVisible = visible
    if (visible) delete this.element.dataset['chrome']
    else this.element.dataset['chrome'] = 'hidden'
    this.sheetToggle.toggleAttribute('inert', !visible)
    if (!visible) this.forgetSheet()
    this.applySheet()
  }

  // ── Teclado ─────────────────────────────────────────────────────────────────

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return
    const focused = document.activeElement

    if (event.key === 'Tab' && this.modal) {
      const stops = [...this.console.querySelectorAll<HTMLElement>('button:enabled, select:enabled, a[href]')]
      if (event.shiftKey) stops.reverse()
      // Da última parada, ou de fora da folha, o foco volta à primeira.
      if (focused === stops.at(-1) || !this.console.contains(focused)) {
        event.preventDefault()
        stops[0]?.focus()
      }
      return
    }
    if (event.repeat) return

    if (event.key === 'Escape') {
      if (this.modal) {
        this.element.setAttribute('data-keyboard', '')
        event.preventDefault()
        this.closeSheet()
      } else if (!this.mobile.matches && focused instanceof HTMLElement && this.console.contains(focused)) {
        // Esc num controle do painel devolve o teclado ao MSX (par do Alt+P).
        event.preventDefault()
        focused.blur()
      }
      return
    }

    if (!event.altKey || event.ctrlKey || event.metaKey || !this.runShortcut(event.code)) return
    event.preventDefault()
    event.stopPropagation()
  }

  /**
   * A camada de interação ouve antes e trata os próprios atalhos, menos com o foco num seletor
   * ou na folha. Eles chegam aqui, e Alt+A e Alt+B usam o cartucho escolhido no painel.
   */
  private runShortcut(code: string): boolean {
    switch (code) {
      case 'KeyA':
        this.interactions.toggleCartridge('A', this.slots.A.select.value)
        return true
      case 'KeyB':
        this.interactions.toggleCartridge('B', this.slots.B.select.value)
        return true
      case 'KeyH':
        this.setChromeVisible(!this.chromeVisible)
        return true
      case 'KeyP':
        this.focusPanel()
        return true
      default:
        return this.interactions.handleShortcut(code)
    }
  }

  /**
   * Entrada só por teclado: o Tab pertence ao MSX (tecla TAB), então sem este atalho
   * o seletor de cartucho e "Carregar ROM…" ficavam fora do alcance do teclado.
   */
  private focusPanel(): void {
    if (!this.chromeVisible) this.setChromeVisible(true)
    if (this.mobile.matches) {
      // Repetido com a folha aberta, o foco está dentro dela: vale o destino já guardado.
      const back = this.modal ? this.sheetReturnFocus : document.activeElement ?? document.body
      this.openSheet()
      this.sheetReturnFocus = back
    } else {
      this.powerButton.focus()
    }
    this.element.setAttribute('data-keyboard', '')
  }

  // ── Estado ──────────────────────────────────────────────────────────────────

  getState(): InteractionsState {
    return this.state
  }

  private updateTouchControls(): void {
    this.touch.update(this.state, this.mobile.matches && this.chromeVisible && !this.sheetOpen)
  }

  private render(): void {
    const { power, slotA, slotB, wireframe, xray, autoRotate, emulator, note, error } = this.state
    const powerState = power.on ? TXT.powerOn : TXT.powerOff
    const powerAction = power.on ? TXT.turnOff : TXT.turnOn
    const warming = power.on && power.warmth < 0.995
    const warmingText = `${TXT.powerWarming} · ${Math.round(power.warmth * 100)}%`
    const display = xray ? TXT.xray : wireframe ? TXT.wireframe : TXT.solid

    setText(this.powerValue, warming ? warmingText : powerState)
    setAttr(this.powerLamp, 'data-lit', power.on ? '1' : '0')
    setAttr(this.powerReadout, 'data-tone', power.on ? 'on' : 'off')
    this.renderSlot(this.slots.A, slotA?.name)
    this.renderSlot(this.slots.B, slotB?.name)
    setText(this.displayReadout, display)
    setText(this.emulatorReadout, emulator === null ? 'Inativa' : EMULATOR_NAME[emulator])
    setAttr(this.emulatorReadout, 'data-tone', emulator === null ? 'off' : 'live')

    setText(this.powerButton.firstElementChild!, powerAction)
    setAttr(this.powerButton, 'data-on', power.on ? '1' : '0')
    setAttr(this.powerButton, 'aria-label', `${powerAction} o computador`)
    setAttr(this.wireframeButton, 'aria-pressed', String(wireframe))
    setAttr(this.xrayButton, 'aria-pressed', String(xray))
    setAttr(this.autoRotateButton, 'aria-pressed', String(autoRotate))

    this.toast.hidden = note === null
    setText(this.toast, note ?? '')
    setAttr(this.toast, 'data-tone', error === undefined ? 'info' : 'alert')

    // The switch stays under the finger while the detailed readout warms up.
    setText(this.sheetToggleState, powerState)
    const sheetLabel = `Abrir o painel de controles — ${powerState.toLowerCase()}`
    setAttr(this.sheetToggle, 'aria-label', sheetLabel)
    this.updateTouchControls()

    // A região viva anuncia só mudanças grossas, sem a porcentagem: a rampa de aquecimento
    // do CRT muda dezenas de vezes por segundo e seria insuportável em leitor de tela.
    const summary = [
      `Alimentação: ${warming ? TXT.powerWarming : powerState}.`,
      `Slot A: ${slotA?.name ?? TXT.emptySlot}.`,
      `Slot B: ${slotB?.name ?? TXT.emptySlot}.`,
      `Exibição: ${display}.`,
    ]
    // O aviso é o evento novo: vem primeiro, antes do resumo que o leitor já ouviu.
    if (note !== null) summary.unshift(note)
    setText(this.announcer, summary.join(' '))
  }

  private renderSlot({ readout, select, insert, eject }: SlotView, cartridge: string | undefined): void {
    const occupied = cartridge !== undefined
    setText(readout, cartridge ?? TXT.emptySlot)
    setAttr(readout, 'title', cartridge ?? TXT.emptySlot)
    setAttr(readout, 'data-tone', occupied ? 'live' : 'off')

    // Ejetar só faz sentido com cartucho dentro; trocar exige ejetar antes.
    const focused = document.activeElement
    eject.disabled = !occupied
    insert.disabled = occupied
    select.disabled = occupied
    // Desabilitar o controle sob o foco jogaria o foco no <body> e quebraria a
    // navegação por teclado: passamos o foco para o par que acabou de habilitar.
    if ((focused === insert || focused === select) && occupied) eject.focus()
    else if (focused === eject && !occupied) insert.focus()
  }
}

/** Build the HUD over the interaction module and expose its handle to capture tools. */
export function createHud(interactions: Interactions): Hud {
  const hud = new Hud(interactions)
  window.__msxHud = hud
  return hud
}
