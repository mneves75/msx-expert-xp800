/**
 * Gradiente Expert XP-800 — teclado destacado ("PERSONAL KEYBOARD"). SPEC §3.
 *
 * Reconstruído a partir de `reference/raw/Gradiente_expert_XP-800_keyboard_correct.jpg` (foto
 * de topo). Para não inventar medidas, a planta é escrita nas *coordenadas de pixel daquela
 * foto* e convertida para metros por {@link mx}/{@link mz}. O teclado mede nela 1915 px para
 * 0,435 m e 755 px para 0,175 m: as duas escalas batem em ~2 %, o que confirma que o
 * enquadramento é praticamente ortográfico.
 *
 * Decisões estruturais:
 *  - O casco é uma extrusão com *furos*: o painel preto encaixado, o poço do teclado
 *    numérico e a moldura do cursor são buracos reais na peça, preenchidos por lajes
 *    pretas rebaixadas (SPEC §3). O chanfro da extrusão dá a parede do rebaixo.
 *  - O entalhe diagonal do painel preto (a assinatura da peça) é um vértice do polígono
 *    do furo, não um degrau: (663,418) → (792,555) em px de foto.
 *  - As 89 teclas são `InstancedMesh` agrupados por geometria e cor. Cada tecla tem uma
 *    célula própria num atlas de legendas, endereçada pelo atributo de instância
 *    `aLegendCell`, e uma malha-proxy invisível para o raycast.
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

import { yieldToMain } from '../core/cooperative'
import { derive, PALETTE, type MaterialLibrary } from '../core/Materials'
import type { InteractiveUserData, ModuleContext, SceneModule } from '../core/types'
import { clamp01 } from '../core/util'
import { catenary } from '../interaction/Physics'
import {
  createRng, dustMap, hashString, retile, silkscreenDecal, type DecalDraw, type DecalMaps,
} from '../textures/procedural'
import { msxLogotype } from './MainUnit'

// ---------------------------------------------------------------------------
// Escala foto → cena
// ---------------------------------------------------------------------------

/** Dimensões externas, SPEC §3. */
const BOARD_W = 0.435
const BOARD_H = 0.03
const BOARD_D = 0.175

/** Recorte útil do teclado na foto de referência (2000 × 1500). */
const PHOTO_X0 = 45
const PHOTO_X1 = 1960
const PHOTO_Z0 = 348
const PHOTO_Z1 = 1103

const PX_M = BOARD_W / (PHOTO_X1 - PHOTO_X0)
const PZ_M = BOARD_D / (PHOTO_Z1 - PHOTO_Z0)
const PHOTO_CX = (PHOTO_X0 + PHOTO_X1) / 2
const PHOTO_CZ = (PHOTO_Z0 + PHOTO_Z1) / 2

/** px da foto → X local (metros, 0 = centro da peça). */
const mx = (px: number): number => (px - PHOTO_CX) * PX_M
/** px da foto → Z local (metros, +Z = frente / borda próxima). */
const mz = (px: number): number => (px - PHOTO_CZ) * PZ_M
/** Largura em px → metros. */
const dx = (px: number): number => px * PX_M
/** Profundidade em px → metros. */
const dz = (px: number): number => px * PZ_M

/** Passo de tecla medido na foto: 88,4 px ≈ 20,1 mm. */
const PITCH = 88.4
/** Folga entre teclas vizinhas, em px de foto. */
const GAP = 2.2

// ---------------------------------------------------------------------------
// Convenções verticais
// ---------------------------------------------------------------------------

/**
 * A peça é uma cunha suave: 30 mm atrás, 24 mm à frente (≈2°, SPEC §3 "slight
 * forward wedge"). Todo o conteúdo de topo mora no grupo `deck`, inclinado nesse
 * ângulo, onde y = 0 é a superfície de plástico prateado.
 */
const WEDGE_DROP = 0.006
const DECK_TILT = Math.atan2(WEDGE_DROP, BOARD_D)
const DECK_Y = BOARD_H - WEDGE_DROP / 2

/** Filete das arestas externas do casco (SPEC §3: 1–2 mm, geometria real). */
const SHELL_BEVEL = 0.0018
/**
 * Filete das lajes pretas encaixadas. Chanfro plano (um segmento): é o que dá o
 * fio de contorno mais claro em volta do rasgo cego e do campo de teclas.
 */
const SLAB_BEVEL = 0.0007

/** Rebaixo do painel preto (SPEC §3). */
const PANEL_INSET = 0.003
/** Espessura das lajes pretas. A mais funda, a do cursor, para só 0,5 mm acima da base do casco. */
const PANEL_THICK = 0.017
/**
 * Quanto a base da capa afunda na laje/casco. Sem isto a face inferior da capa
 * fica coplanar com a superfície de assentamento e briga no z-buffer.
 */
const CAP_SINK = 0.0006

/** Altura da capa padrão acima da laje preta. */
const CAP_H = 0.0088
/**
 * Teclas de perfil baixo (F1..F5, STOP..DELETE). As de função moram 3 mm abaixo
 * do prateado: a esta altura o topo delas fica ~1 mm acima do casco, que é o que
 * a foto mostra — a faixa preta é um platô, não um degrau com blocos em cima.
 */
const CAP_H_LOW = 0.0042
/** Cursor: capas quase rasantes dentro da moldura. */
const CAP_H_CURSOR = 0.0056
/**
 * Recuo da face superior em relação à base, por lado. Na foto as bases quase se tocam e o topo
 * ocupa 68 % do passo: 3,1 mm por lado. São as quatro paredes largas e escuras em volta do topo
 * claro, e não um vão preto, que separam uma tecla da outra.
 */
const CAP_TAPER = 0.0031
/** O mesmo recuo nas teclas baixas (F1..F5, STOP..DELETE). */
const CAP_TAPER_LOW = 0.0013
/** Largura da parte alta do Enter, em px da foto. O resto, à esquerda, é um degrau baixo. */
const ENTER_TALL_W = 1.25 * PITCH - GAP
/** Profundidade da calha cilíndrica no topo da capa. */
const CAP_DISH = 0.00092
/** Curso de acionamento. */
const KEY_TRAVEL = 0.0026

/** Moldura preta em volta do cluster de cursor (SPEC §3.1). */
const CURSOR_BEZEL = 0.0038
/** Fundo do poço do cursor, medido a partir da superfície prateada. */
const CURSOR_FLOOR = -0.007
/** Canal preto entre duas capas de cursor vizinhas. */
const CURSOR_GAP = 0.0025

// ---------------------------------------------------------------------------
// Planta
// ---------------------------------------------------------------------------

/** Famílias de cor de capa (SPEC §3.2). */
type Tone = 'main' | 'mod' | 'stop' | 'gra' | 'cursor' | 'worn'

/** Perfil físico da capa, que define a geometria dela. */
type Profile = 'std' | 'fn' | 'cmd' | 'space' | 'enter'

interface KeyDef {
  /** `KeyboardEvent.code`, consumido direto pela ponte do emulador. */
  readonly code: string
  /** Tooltip pt-BR. */
  readonly label: string
  /** Legenda principal (linha de baixo). Vazio = capa lisa. */
  readonly legend: string
  /** Legenda de shift (linha de cima). */
  readonly legend2?: string | undefined
  /** Centro e lados da capa, em px da foto. */
  readonly cx: number
  readonly cz: number
  readonly w: number
  readonly d: number
  readonly tone: Tone
  readonly profile: Profile
}

/** O que há de texto numa tecla, na ordem de {@link KeyDef}. */
type KeyText = readonly [code: string, label: string, legend: string, legend2?: string]

const letters = (row: string): KeyText[] => [...row].map((letter) => [`Key${letter}`, letter, letter])

/** Borda esquerda do bloco principal, em px da foto. */
const MAIN_L = 70

/** Todas as teclas, menos as do cursor: essas têm planta própria, em {@link CURSOR_PAIRS}. */
function buildLayout(): KeyDef[] {
  const keys: KeyDef[] = []
  const side = PITCH - GAP

  const add = (
    profile: Profile, tone: Tone, cx: number, cz: number, w: number, d: number,
    [code, label, legend, legend2]: KeyText,
  ): void => {
    keys.push({ code, label, legend, legend2, cx, cz, w, d, tone, profile })
  }
  /** Tecla larga (TAB, CONTROL, SHIFT, CAPS…) medida em unidades de passo. */
  const wide = (left: number, cz: number, units: number, tone: Tone, text: KeyText): void => {
    const width = units * PITCH
    add('std', tone, left + width / 2, cz, width - GAP, side, text)
  }
  /** Sequência de teclas claras de um passo. Devolve a borda direita. */
  const run = (left: number, cz: number, texts: readonly KeyText[]): number => {
    for (const text of texts) {
      add('std', 'main', left + PITCH / 2, cz, side, side, text)
      left += PITCH
    }
    return left
  }

  const [z1, z2, z3, z4, z5] = [620, 708.75, 797.5, 886.25, 975] as const

  // ── Linha 1 — ESC 1…0 - = \ BS ────────────────────────────────────────────
  wide(MAIN_L, z1, 1, 'mod', ['Escape', 'ESC — escape', 'ESC'])
  run(MAIN_L + PITCH, z1, [
    ['Digit1', '1 / !', '1', '!'],
    ['Digit2', '2 / @', '2', '@'],
    ['Digit3', '3 / #', '3', '#'],
    ['Digit4', '4 / $', '4', '$'],
    ['Digit5', '5 / %', '5', '%'],
    ['Digit6', '6 / ^', '6', '^'],
    ['Digit7', '7 / &', '7', '&'],
    ['Digit8', '8 / *', '8', '*'],
    ['Digit9', '9 / (', '9', '('],
    ['Digit0', '0 / )', '0', ')'],
    ['Minus', 'hífen / sublinhado', '-', '_'],
    ['Equal', 'igual / mais', '=', '+'],
    ['Backslash', 'barra invertida / pipe', '\\', '|'],
  ])
  wide(MAIN_L + 14 * PITCH, z1, 1, 'mod', ['Backspace', 'BS — apagar à esquerda', 'BS'])

  // ── Linha 2 — TAB Q…] + parte alta do Enter ───────────────────────────────
  wide(MAIN_L, z2, 1.25, 'mod', ['Tab', 'TAB — tabulação', 'TAB'])
  run(MAIN_L + 1.25 * PITCH, z2, [
    ...letters('QWERTYUIOP'),
    ['BracketLeft', 'colchete esquerdo', '[', '{'],
    ['BracketRight', 'colchete direito', ']', '}'],
  ])

  // ── Linha 3 — CONTROL A…' ─────────────────────────────────────────────────
  wide(MAIN_L, z3, 1.5, 'mod', ['ControlLeft', 'CONTROL', 'CONTROL'])
  run(MAIN_L + 1.5 * PITCH, z3, [
    ...letters('ASDFGHJKL'),
    // Identidade semântica própria: a ponte traduz `Cedilla` para a posição
    // VK_BR_CEDILLA do layout brasileiro do WebMSX.
    ['Cedilla', 'Ç — cedilha', 'Ç'],
    ['Semicolon', 'ponto e vírgula / dois-pontos', ';', ':'],
    ['Quote', 'apóstrofo / aspas', "'", '"'],
  ])

  // ── Linha 4 — SHIFT Z…~ SHIFT ─────────────────────────────────────────────
  const row4L = MAIN_L + 0.5 * PITCH
  wide(row4L, z4, 1.5, 'mod', ['ShiftLeft', 'SHIFT esquerdo', 'SHIFT'])
  const row4R = run(row4L + 1.5 * PITCH, z4, [
    ...letters('ZXCVBNM'),
    ['Comma', 'vírgula / menor que', ',', '<'],
    ['Period', 'ponto / maior que', '.', '>'],
    ['Slash', 'barra / interrogação', '/', '?'],
    // Tecla de acentos brasileira: ~ ´ em cima, ` ^ embaixo.
    ['Backquote', 'acentos — til, agudo, grave, circunflexo', '` ^', '~ ´'],
  ])
  wide(row4R, z4, 1.5, 'mod', ['ShiftRight', 'SHIFT direito', 'SHIFT'])

  // ── Linha 5 — CAPS, L GRA, barra de espaço, R GRA ─────────────────────────
  const capsL = MAIN_L + 1.25 * PITCH
  const spaceL = capsL + 2 * PITCH
  const spaceW = 810
  wide(capsL, z5, 1, 'mod', ['CapsLock', 'CAPS LOCK — trava de maiúsculas', 'CAPS\nLOCK'])
  wide(capsL + PITCH, z5, 1, 'gra', ['AltLeft', 'L GRA — gráficos à esquerda', 'L\nGRA'])
  add('space', 'worn', spaceL + spaceW / 2, z5, spaceW - GAP, side, ['Space', 'Barra de espaço', ''])
  wide(spaceL + spaceW + 8, z5, 1, 'gra', ['AltRight', 'R GRA — gráficos à direita', 'R\nGRA'])

  // ── Enter — alto, com um degrau, cobrindo as linhas 2 e 3 ───────────────────────────
  const enterX = MAIN_L + 15 * PITCH - 0.775 * PITCH
  add('enter', 'mod', enterX, (z2 + z3) / 2, 1.55 * PITCH - GAP, 2 * PITCH - GAP, ['Enter', 'Enter', ''])

  // ── Faixa superior — F1/F6…F5/F10 e STOP…DELETE ───────────────────────────
  const topZ = 470
  for (let i = 0; i < 5; i++) {
    const [low, high] = [`F${i + 1}`, `F${i + 6}`]
    add('fn', 'mod', 138 + i * 108, topZ, 107, 48, [low, `${low} / ${high}`, `${low}/${high}`])
  }
  add('cmd', 'stop', 867, topZ, 115, 48, ['Pause', 'STOP — interrompe o programa', 'STOP'])
  add('cmd', 'mod', 984, topZ, 115, 48, ['Home', 'HOME / CLS — cursor ao início, limpa a tela', "HOME 'CLS"])
  add('cmd', 'mod', 1100, topZ, 115, 48, ['End', 'SELECT', 'SELECT'])
  add('cmd', 'mod', 1216, topZ, 115, 48, ['Insert', 'INSERT — inserir', 'INSERT'])
  add('cmd', 'mod', 1332, topZ, 115, 48, ['Delete', 'DELETE — apagar', 'DELETE'])

  // ── Teclado numérico — 4 × 4 ──────────────────────────────────────────────
  const digit = (n: number): KeyText => [`Numpad${n}`, `${n} (numérico)`, `${n}`]
  const pad: readonly (readonly KeyText[])[] = [
    [digit(7), digit(8), digit(9), ['NumpadDivide', 'divisão', '/']],
    [digit(4), digit(5), digit(6), ['NumpadMultiply', 'multiplicação', '*']],
    [digit(1), digit(2), digit(3), ['NumpadSubtract', 'subtração', '-']],
    [
      digit(0),
      ['NumpadDecimal', 'ponto decimal', '.'],
      ['NumpadEqual', 'igual (numérico)', '='],
      ['NumpadAdd', 'adição', '+'],
    ],
  ]
  for (const [row, texts] of pad.entries()) {
    for (const [column, text] of texts.entries()) {
      const tone = column === 3 ? 'mod' : 'main'
      add('std', tone, 1563 + column * PITCH, 543 + row * PITCH, side, side, text)
    }
  }
  return keys
}

/** Dois moldes de capa azul, cada um usado duas vezes: a segunda tecla gira meia-volta. */
const CURSOR_PAIRS = [
  { shape: 'up', keys: [['ArrowUp', 'Cursor para cima'], ['ArrowDown', 'Cursor para baixo']] },
  { shape: 'left', keys: [['ArrowLeft', 'Cursor para a esquerda'], ['ArrowRight', 'Cursor para a direita']] },
] as const

/** Códigos de todas as teclas realmente modeladas, para a checagem cruzada do emulador. */
export function modeledKeyboardKeyCodes(): readonly string[] {
  const cursor = CURSOR_PAIRS.flatMap(({ keys }) => keys.map(([code]) => code))
  return [...buildLayout().map((key) => key.code), ...cursor]
}

// ---------------------------------------------------------------------------
// Contornos das áreas rebaixadas (px da foto)
// ---------------------------------------------------------------------------

/** Retângulo em px da foto: canto de trás/esquerda e canto da frente/direita. */
type PxRect = readonly [x0: number, z0: number, x1: number, z1: number]

/**
 * Painel preto do bloco principal. O segundo e o terceiro vértices formam o
 * **entalhe diagonal** entre o grupo de teclas de função e o grupo STOP — o
 * detalhe de assinatura do XP-800 (SPEC §3).
 */
const PANEL_OUTLINE = [[64, 418], [663, 418], [792, 555], [1420, 555], [1420, 1044], [64, 1044]] as const

/** Poço preto do teclado numérico. */
const PAD_WELL: PxRect = [1508, 490, 1880, 862]
/** Moldura preta do cluster de cursor. */
const CURSOR_WELL: PxRect = [1508, 878, 1878, 1039]
/** Rasgo raso e cego abaixo das teclas de função. */
const BLANK_SLOT: PxRect = [95, 505, 645, 549]
/** Fundo preto de STOP…DELETE: aparece como um fio em volta das cinco teclas encostadas. */
const COMMAND_PLATE: PxRect = [807, 442, 1392, 498]
/** Retângulo gravado do indicador "IN USE". */
const INUSE_SLOT: PxRect = [812, 505, 1392, 549]
/** Barra escura rebaixada acima do teclado numérico. */
const STRIP_SLOT: PxRect = [1500, 372, 1780, 412]
/** Painel vermelho rebaixado do emblema MSX. */
const MSX_SLOT: PxRect = [1786, 372, 1858, 412]
/** Sulco fino que separa o bloco principal do numérico. */
const SEAM_X = 1440

// ---------------------------------------------------------------------------
// Utilidades de forma
// ---------------------------------------------------------------------------

/**
 * Ponto de shape a partir de px da foto. As extrusões são feitas no plano XY do
 * `Shape` e depois giradas −90° em X, o que manda +Y da shape para −Z do mundo;
 * por isso o Z entra negado aqui.
 */
function sp(pxX: number, pxZ: number): THREE.Vector2 {
  return new THREE.Vector2(mx(pxX), -mz(pxZ))
}

/** Item de um contorno fechado: o índice dá a volta nas duas pontas. */
function cyclic<T>(list: readonly T[], index: number): T {
  const item = list[(index + list.length) % list.length]
  if (item === undefined) throw new Error('Keyboard: contorno sem pontos.')
  return item
}

/** Os arcos que arredondam cada vértice de um polígono fechado. */
function roundedCorners(points: readonly THREE.Vector2[], radius: number): THREE.QuadraticBezierCurve[] {
  return points.map((corner, i) => {
    const toPrev = cyclic(points, i - 1).clone().sub(corner)
    const toNext = cyclic(points, i + 1).clone().sub(corner)
    const r = Math.min(radius, toPrev.length() * 0.45, toNext.length() * 0.45)
    const start = corner.clone().addScaledVector(toPrev.normalize(), r)
    const end = corner.clone().addScaledVector(toNext.normalize(), r)
    return new THREE.QuadraticBezierCurve(start, corner, end)
  })
}

/** Polígono com cantos arredondados, em coordenadas de shape. */
function roundedShape(points: readonly THREE.Vector2[], radius: number): THREE.Shape {
  const shape = new THREE.Shape()
  for (const [i, { v0, v1, v2 }] of roundedCorners(points, radius).entries()) {
    if (i === 0) shape.moveTo(v0.x, v0.y)
    else shape.lineTo(v0.x, v0.y)
    shape.quadraticCurveTo(v1.x, v1.y, v2.x, v2.y)
  }
  shape.closePath()
  return shape
}

/** O mesmo polígono arredondado, amostrado como lista de pontos. */
function roundedOutline(points: readonly THREE.Vector2[], radius: number, segments: number): THREE.Vector2[] {
  return roundedCorners(points, radius).flatMap((corner) => corner.getPoints(segments))
}

/** Retângulo arredondado a partir de px da foto. */
function rectShape([x0, z0, x1, z1]: PxRect, radius: number): THREE.Shape {
  return roundedShape([sp(x0, z0), sp(x1, z0), sp(x1, z1), sp(x0, z1)], radius)
}

/** Contorno do painel preto: furo no casco e laje que o preenche. */
function panelShape(): THREE.Shape {
  return roundedShape(PANEL_OUTLINE.map(([x, z]) => sp(x, z)), 0.0015)
}

/**
 * Extrusão vertical: a shape vira uma laje **exatamente** entre y = 0 e y = `depth`.
 * A `ExtrudeGeometry` soma `bevelThickness` para *fora* das duas pontas; sem descontar
 * isso, o casco fica alto demais e enterra tudo o que se posiciona a partir do topo.
 */
function extrudeUp(shape: THREE.Shape, depth: number, bevel: number, bevelSegments = 1): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: depth - 2 * bevel,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments,
    curveSegments: 4,
  })
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, bevel, 0)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Cunha frontal (SPEC §3): escala Y proporcionalmente à profundidade, mantendo a
 * base plana sobre a mesa. O topo passa a ser um plano inclinado ≈2°.
 */
function applyWedge(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position')
  for (let i = 0; i < position.count; i++) {
    const t = (position.getZ(i) + BOARD_D / 2) / BOARD_D
    position.setY(i, position.getY(i) * (1 - (WEDGE_DROP / BOARD_H) * t))
  }
  geometry.computeVertexNormals()
}

// ---------------------------------------------------------------------------
// Geometria das capas
// ---------------------------------------------------------------------------

/** Contorno de tecla arredondado, no plano XZ e centrado na origem. */
function roundedCapOutline(w: number, d: number, radius: number, segments: number): THREE.Vector2[] {
  const a = w / 2
  const b = d / 2
  const r = Math.min(radius, a * 0.9, b * 0.9)
  const out: THREE.Vector2[] = []
  for (const [sx, sz] of [[1, 1], [-1, 1], [-1, -1], [1, -1]] as const) {
    // Ângulo inicial de cada quadrante, percorrido no sentido anti-horário em XZ.
    const base = Math.atan2(sz, sx)
    for (let s = 0; s <= segments; s++) {
      const angle = base - Math.PI / 4 + (s / segments) * (Math.PI / 2)
      out.push(new THREE.Vector2(sx * (a - r) + Math.cos(angle) * r, sz * (b - r) + Math.sin(angle) * r))
    }
  }
  return out
}

/**
 * Deslocamento em mitra de um polígono fechado (sentido anti-horário em XZ).
 * Usado para gerar os anéis da saia da capa a partir do contorno do topo.
 */
function offsetPolygon(points: readonly THREE.Vector2[], amount: number): THREE.Vector2[] {
  // Em XZ com percurso anti-horário, a normal externa de cada aresta é (dz, −dx).
  const normals = points.map((a, i) => {
    const b = cyclic(points, i + 1)
    return new THREE.Vector2(b.y - a.y, -(b.x - a.x)).normalize()
  })
  return points.map((point, i) => {
    const normal = cyclic(normals, i)
    const bisector = cyclic(normals, i - 1).clone().add(normal)
    if (bisector.lengthSq() < 1e-12) return point.clone()
    bisector.normalize()
    // Limite de mitra: cantos muito agudos não podem explodir para fora.
    return point.clone().addScaledVector(bisector, amount / Math.max(0.4, bisector.dot(normal)))
  })
}

/** Centro e tamanho da caixa envolvente de um contorno. */
function boundsOf(outline: readonly THREE.Vector2[]): { mid: THREE.Vector2; size: THREE.Vector2 } {
  const box = new THREE.Box2().setFromPoints([...outline])
  return { mid: box.getCenter(new THREE.Vector2()), size: box.getSize(new THREE.Vector2()) }
}

interface CapSpec {
  /** Contorno do topo, no plano XZ. */
  readonly outline: readonly THREE.Vector2[]
  readonly height: number
  /** Alargamento da base em relação ao topo, por lado. */
  readonly taper: number
  /** Concavidade da calha no eixo X (cilíndrica). */
  readonly dishX: number
  /** Concavidade residual no eixo Z. */
  readonly dishZ: number
  /** Anéis radiais na face superior. */
  readonly rings: number
}

/**
 * Capa esculpida com calha cilíndrica. Malha radial: a fronteira do topo é
 * exatamente o `outline`, o que deixa os anéis da saia costurarem sem fenda.
 *
 * Atributos: `position`, `normal`, `uv` (grão do ABS), `capRise` (0 na base, 1 no
 * topo: o shader deposita sujeira na saia) e `legendUv`, que vale 0..1 só na face
 * superior e −1 no resto, sentinela que diz onde a tampografia é impressa.
 */
function capGeometry({ outline, height, taper, dishX, dishZ, rings }: CapSpec): THREE.BufferGeometry {
  const m = outline.length
  // O centro vem da *caixa envolvente*, não da origem: as capas do cursor são polígonos
  // fora do centro (o zero fica no meio da moldura) e um leque radial a partir da
  // origem cobriria a moldura inteira.
  const { mid, size } = boundsOf(outline)
  const ax = size.x / 2
  const bz = size.y / 2

  const positions: number[] = []
  const uvs: number[] = []
  const legend: number[] = []
  const rise: number[] = []
  const indices: number[] = []

  const dishAt = (x: number, z: number): number =>
    height - dishX * (1 - ((x - mid.x) / ax) ** 2) - dishZ * (1 - ((z - mid.y) / bz) ** 2)

  const push = (x: number, y: number, z: number, onTop: boolean): void => {
    const u = (x - mid.x) / (2 * ax) + 0.5
    const v = (z - mid.y) / (2 * bz) + 0.5
    positions.push(x, y, z)
    uvs.push(u, v)
    if (onTop) legend.push(u, 1 - v)
    else legend.push(-1, -1)
    rise.push(clamp01(y / height))
  }

  /** Costura o anel que começa em `inner` ao seguinte, `m` vértices adiante. */
  const stitch = (inner: number): void => {
    const outer = inner + m
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m
      indices.push(inner + i, inner + j, outer + j)
      indices.push(inner + i, outer + j, outer + i)
    }
  }

  // ── Face superior: leque radial do centro até o contorno ──────────────────
  push(mid.x, dishAt(mid.x, mid.y), mid.y, true)
  for (let r = 1; r <= rings; r++) {
    const t = r / rings
    for (const point of outline) {
      const x = mid.x + (point.x - mid.x) * t
      const z = mid.y + (point.y - mid.y) * t
      push(x, dishAt(x, z), z, true)
    }
  }
  const topCount = 1 + rings * m
  // Enrolamento anti-horário visto de +Y: normais para cima após computeVertexNormals.
  for (let i = 0; i < m; i++) indices.push(0, 1 + ((i + 1) % m), 1 + i)
  for (let r = 0; r < rings - 1; r++) stitch(1 + r * m)

  // ── Saia: dois raios diferentes, como uma capa injetada de verdade ────────
  // Filete de 0,4 mm no perímetro do topo, parede reta (é ela que dá os quatro planos
  // escuros da foto macro) e filete de 0,3 mm na base, que o afundamento esconde quase todo: um chanfro único e uniforme lê
  // como caixa extrudada. O primeiro anel repete o contorno do topo, com a mesma calha.
  const baseFillet = 0.0003
  const skirt: ReadonlyArray<readonly [offset: number, y: number]> = [
    [0.00012, height - 0.00014],
    [0.0004, height - 0.0005],
    [taper - baseFillet, baseFillet * 0.85],
    [taper - baseFillet * 0.3, baseFillet * 0.28],
    [taper, 0],
  ]
  for (const point of outline) push(point.x, dishAt(point.x, point.y), point.y, false)
  for (const [offset, y] of skirt) {
    for (const point of offsetPolygon(outline, offset)) push(point.x, y, point.y, false)
  }
  for (let r = 0; r < skirt.length; r++) stitch(topCount + r * m)

  // ── Fundo fechado: evita vazamento de luz no shadow map ───────────────────
  const base = topCount + skirt.length * m
  for (let i = 1; i < m - 1; i++) indices.push(base, base + i + 1, base + i)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('legendUv', new THREE.Float32BufferAttribute(legend, 2))
  geometry.setAttribute('capRise', new THREE.Float32BufferAttribute(rise, 1))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()

  // Normais analíticas na face superior: a malha radial deixaria uma diagonal
  // facetada visível em cada capa.
  const normal = geometry.getAttribute('normal')
  const position = geometry.getAttribute('position')
  for (let i = 0; i < topCount; i++) {
    const dydx = (2 * dishX * (position.getX(i) - mid.x)) / (ax * ax)
    const dydz = (2 * dishZ * (position.getZ(i) - mid.y)) / (bz * bz)
    const inv = 1 / Math.hypot(dydx, 1, dydz)
    normal.setXYZ(i, -dydx * inv, inv, -dydz * inv)
  }
  return geometry
}

/**
 * Enter: uma capa alta e retangular e, à esquerda dela, um degrau mais baixo com a altura de uma
 * linha. O degrau entra por baixo da parede da capa alta, e as duas viram uma malha só.
 */
function enterGeometry(def: KeyDef, w: number, d: number): THREE.BufferGeometry {
  const total = dx(def.w)
  const tall = capGeometry({
    outline: roundedCapOutline(w, d, 0.0012, 4),
    height: CAP_H, taper: CAP_TAPER, dishX: 0.00028, dishZ: 0.00028, rings: 4,
  })
  tall.translate((total - dx(ENTER_TALL_W)) / 2, 0, 0)

  const taper = 0.002
  const stepW = total * 0.45
  const stepD = dz(PITCH - GAP)
  const step = capGeometry({
    outline: roundedCapOutline(stepW - 2 * taper, stepD - 2 * taper, 0.0008, 4),
    height: CAP_H * 0.6, taper, dishX: 0, dishZ: 0, rings: 1,
  })
  step.translate((stepW - total) / 2, 0, (stepD - dz(def.d)) / 2)
  // O degrau não tem legenda: a face dele lê o canto vazio da célula.
  const legend = step.getAttribute('legendUv')
  for (let i = 0; i < legend.count; i++) if (legend.getX(i) >= 0) legend.setXY(i, 0, 0)
  return mergeGeometries([tall, step])
}

/**
 * As quatro capas do cursor, em **metros**, centradas na moldura. Medidas em
 * `reference/raw/…keyboard_correct.jpg`: esquerda e direita são pentágonos com
 * um vértice apontando para o centro na meia-altura; cima e baixo são trapézios
 * que estreitam em direção ao miolo. Juntas formam o galão da SPEC §3.1.
 *
 * O contorno devolvido já é a *célula* recuada de meio canal, o que abre os
 * corredores pretos de 2,5 mm que a foto mostra. Fora das quatro células sobra a
 * moldura preta de {@link CURSOR_BEZEL}.
 */
function cursorOutline(shape: 'up' | 'left'): THREE.Vector2[] {
  const [x0, z0, x1, z1] = CURSOR_WELL
  const w = dx(x1 - x0) - 2 * CURSOR_BEZEL
  const d = dz(z1 - z0) - 2 * CURSOR_BEZEL
  const a = w / 2
  const b = d / 2
  // Fração da largura ocupada pelas capas laterais, na borda e na ponta central.
  const edge = 0.26 * w
  const tip = 0.34 * w
  const cell =
    shape === 'left'
      ? [
          new THREE.Vector2(-a, -b),
          new THREE.Vector2(-a + edge, -b),
          new THREE.Vector2(-a + tip, 0),
          new THREE.Vector2(-a + edge, b),
          new THREE.Vector2(-a, b),
        ]
      : [
          new THREE.Vector2(-a + edge, -b),
          new THREE.Vector2(a - edge, -b),
          new THREE.Vector2(a - tip, 0),
          new THREE.Vector2(-a + tip, 0),
        ]
  return roundedOutline(offsetPolygon(cell, -CURSOR_GAP / 2), 0.0011, 2)
}

// ---------------------------------------------------------------------------
// Atlas de legendas (tampografia) + serigrafia dos emblemas
// ---------------------------------------------------------------------------

const ATLAS_W = 2048
const ATLAS_H = 1024
/** px de atlas por metro de superfície impressa. */
const ATLAS_PPM = 6200
/** Margem entre células: impede sangramento de uma legenda na vizinha nos mipmaps. */
const ATLAS_PAD = 3
const LEGEND_FONT = '"Arial Narrow", "Helvetica Neue", Helvetica, Arial, sans-serif'
/**
 * Tinta da tampografia. Branco-quente sujo, nunca `#FFFFFF`: a legenda de 1985
 * é um branco-osso que amarelou junto com a capa.
 */
const INK = '#E6E4D8'

interface AtlasItem {
  readonly id: string
  readonly w: number
  readonly h: number
  /** Desenha a partir do canto da célula. O atlas desfaz o que ela mudar no contexto. */
  readonly draw: DecalDraw
}

/** Célula do atlas em espaço UV, pronta para virar atributo de instância. */
type AtlasCell = readonly [u0: number, v0: number, du: number, dv: number]

/** Ajusta o corpo da fonte para caber em `maxWidth`. Devolve o tamanho usado. */
function fitFont(ctx: CanvasRenderingContext2D, text: string, size: number, maxWidth: number): number {
  let px = size
  ctx.font = `${px.toFixed(1)}px ${LEGEND_FONT}`
  let width = ctx.measureText(text).width
  while (width > maxWidth && px > 3) {
    px *= maxWidth / width
    ctx.font = `${px.toFixed(1)}px ${LEGEND_FONT}`
    width = ctx.measureText(text).width
  }
  return px
}

function drawCentred(
  ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, size: number, maxWidth: number,
): void {
  const lines = text.split('\n')
  const lineH = size * 1.1
  const top = cy - ((lines.length - 1) * lineH) / 2
  for (const [i, line] of lines.entries()) {
    const px = fitFont(ctx, line, size, maxWidth)
    ctx.fillText(line, cx - ctx.measureText(line).width / 2, top + i * lineH + px * 0.35)
  }
}

/** Uma legenda de tecla, com o desregistro típico da tampografia. */
function drawKeyLegend(ctx: CanvasRenderingContext2D, w: number, h: number, { code, legend, legend2 }: KeyDef): void {
  const rng = createRng(hashString(`${code}|${legend}`))
  ctx.translate(w / 2 + (rng() - 0.5) * w * 0.02, h / 2 + (rng() - 0.5) * h * 0.02)
  ctx.rotate((rng() - 0.5) * 0.016)
  ctx.translate(-w / 2, -h / 2)
  // Sangria do tampo: a tinta se espalha um fio ao encostar no plástico, o que
  // mata a aresta vetorial que denuncia render num crop 1:1.
  ctx.filter = `blur(${(0.35 + rng() * 0.25).toFixed(2)}px)`

  if (legend.length === 1 && legend2 === undefined && !code.startsWith('Numpad')) {
    // Foto: a letra encosta no canto de baixo, à esquerda. Só o teclado numérico é centrado.
    ctx.globalAlpha = 0.92 + rng() * 0.08
    drawCentred(ctx, legend, w * 0.2, h * 0.7, h * 0.38, w * 0.4)
  } else if (legend2 === undefined) {
    const wide = w / h > 1.7
    const size = wide ? h * 0.56 : h * (legend.includes('\n') ? 0.33 : 0.46)
    ctx.globalAlpha = 0.88 + rng() * 0.12
    drawCentred(ctx, legend, w * 0.5, h * 0.5, size, w * (wide ? 0.84 : 0.8))
  } else {
    // Foto: símbolo de shift em cima e à direita, base embaixo e à esquerda. O
    // símbolo de shift sempre imprime mais fino que o dígito — na referência o
    // "%" e o "&" saem visivelmente mais fracos que os números.
    ctx.globalAlpha = 0.8 + rng() * 0.16
    drawCentred(ctx, legend2, w * 0.7, h * 0.28, h * 0.36, w * 0.5)
    ctx.globalAlpha = 0.9 + rng() * 0.1
    drawCentred(ctx, legend, w * (legend.length > 1 ? 0.36 : 0.22), h * 0.7, h * 0.36, w * 0.56)
  }
}

/**
 * Seta do Enter: haste longa e fina à direita, ponta pequena à esquerda, só o contorno. Eixos
 * do traço em frações da face alta, medidos na foto.
 */
function drawEnterArrow(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const path = [
    [0.68, 0.19], [0.78, 0.19], [0.78, 0.77], [0.43, 0.77], [0.43, 0.81],
    [0.22, 0.74], [0.43, 0.67], [0.43, 0.71], [0.68, 0.71],
  ] as const
  ctx.filter = 'blur(0.4px)'
  ctx.lineWidth = h * 0.0153
  ctx.lineJoin = 'miter'
  ctx.beginPath()
  // Num traçado vazio, o primeiro `lineTo` vale por um `moveTo`.
  for (const [x, y] of path) ctx.lineTo(x * w, y * h)
  ctx.closePath()
  ctx.stroke()
}

/** `⊚gradiente PERSONAL KEYBOARD` — anéis concêntricos e o logotipo em minúsculas pesadas. */
function drawBrand(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const size = h * 0.8
  const x = w * 0.01
  const cy = h * 0.52
  const r = size * 0.46
  ctx.lineWidth = size * 0.075
  for (let i = 0; i < 3; i++) {
    ctx.beginPath()
    ctx.arc(x + r, cy, r - i * size * 0.14, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.beginPath()
  ctx.arc(x + r, cy, size * 0.07, 0, Math.PI * 2)
  ctx.fill()

  const textX = x + r * 2 + size * 0.1
  ctx.font = `700 ${size.toFixed(1)}px ${LEGEND_FONT}`
  ctx.fillText('gradiente', textX, cy + size * 0.36)
  const end = textX + ctx.measureText('gradiente').width

  ctx.font = `700 ${(h * 0.4).toFixed(1)}px ${LEGEND_FONT}`
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(h * 0.02).toFixed(1)}px`
  ctx.fillText('PERSONAL KEYBOARD', end + h * 0.55, cy + h * 0.16)
}

/**
 * `EXPERT` — "E" em caixa cheia, resto em grotesca fina e espaçada.
 *
 * Nas duas fotos ele é serigrafia branca, como a marca, com terminais levemente redondos e um
 * fio de desregistro.
 */
function drawExpert(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const size = h * 0.72
  const boxW = size * 0.78
  const bar = size * 0.17
  ctx.filter = 'blur(0.6px)'
  ctx.fillRect(0, h * 0.5 - size * 0.6, boxW, size * 1.16)
  // O "E" é recortado do quadrado cheio.
  ctx.globalCompositeOperation = 'destination-out'
  ctx.fillRect(boxW * 0.28, h * 0.5 - size * 0.32, boxW * 0.62, bar * 0.75)
  ctx.fillRect(boxW * 0.28, h * 0.5 - bar * 0.35, boxW * 0.5, bar * 0.75)
  ctx.fillRect(boxW * 0.28, h * 0.5 + size * 0.24, boxW * 0.62, bar * 0.75)
  ctx.globalCompositeOperation = 'source-over'

  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(size * 0.1).toFixed(1)}px`
  const left = boxW + size * 0.12
  fitFont(ctx, 'XPERT', size, Math.max(1, w - left))
  ctx.fillText('XPERT', left, h * 0.5 + size * 0.38)
}

/** O logotipo MSX, mais estreito que no console. O fundo é o painel rebaixado de {@link MSX_SLOT}. */
function drawMsx(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.filter = 'blur(0.5px)'
  ctx.scale(0.7, 1)
  msxLogotype(ctx, (w * 0.49) / 0.7, h * 0.8, h * 0.6, '#EDE9E0')
}

/**
 * `IN USE`, em branco, e a segunda linha gravada, escura e concêntrica com o rebaixo.
 */
function drawInUse(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.strokeStyle = '#1E1E1D'
  ctx.lineWidth = Math.max(1, h * 0.055)
  ctx.strokeRect(h * 0.28, h * 0.28, w - h * 0.56, h - h * 0.56)
  ctx.filter = 'blur(0.5px)'
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(h * 0.1).toFixed(1)}px`
  const size = fitFont(ctx, 'IN USE', h * 0.5, w * 0.3)
  ctx.fillText('IN USE', w * 0.62, h * 0.5 + size * 0.36)
}

/** Emblemas serigrafados: retângulo em px da foto e altura no espaço do deck. */
const BADGES: ReadonlyArray<Readonly<{ id: string; rect: PxRect; y: number; draw: DecalDraw }>> = [
  { id: 'marca', rect: [90, 376, 400, 408], y: 0.00012, draw: drawBrand },
  { id: 'expert', rect: [1245, 376, 1395, 408], y: 0.00012, draw: drawExpert },
  // 0,12 mm acima do piso do bolso vermelho (topo em −0,4 mm).
  { id: 'msx', rect: MSX_SLOT, y: -0.00028, draw: drawMsx },
  // Cobre o fundo do rebaixo inteiro.
  { id: 'in-use', rect: [820, 511, 1384, 543], y: -0.00168, draw: drawInUse },
]

/** Empacotador de prateleiras. Itens mais altos primeiro reduzem o desperdício. */
function packAtlas(items: readonly AtlasItem[]): Array<AtlasItem & { readonly x: number; readonly y: number }> {
  const placed = []
  let x = ATLAS_PAD
  let y = ATLAS_PAD
  let rowH = 0
  for (const item of [...items].sort((a, b) => b.h - a.h)) {
    if (x + item.w + ATLAS_PAD > ATLAS_W) {
      x = ATLAS_PAD
      y += rowH + ATLAS_PAD
      rowH = 0
    }
    if (y + item.h + ATLAS_PAD > ATLAS_H) {
      console.warn(`[Keyboard] atlas de legendas estourou em "${item.id}" — legenda omitida.`)
      continue
    }
    placed.push({ ...item, x, y })
    x += item.w + ATLAS_PAD
    rowH = Math.max(rowH, item.h)
  }
  return placed
}

/** Lados da face de cima de uma capa, em metros. É ela que recebe a legenda. */
const topFace = ({ profile, w, d }: KeyDef): [w: number, d: number] => {
  const inset = 2 * (profile === 'fn' || profile === 'cmd' ? CAP_TAPER_LOW : CAP_TAPER)
  return [dx(profile === 'enter' ? ENTER_TALL_W : w) - inset, dz(d) - inset]
}

interface Atlas {
  readonly maps: DecalMaps
  /** Célula de cada legenda ou emblema. Capa lisa não tem. */
  readonly cells: ReadonlyMap<string, AtlasCell>
}

/** Imprime legendas e emblemas, cada um na proporção da superfície que o recebe. */
async function printAtlas(layout: readonly KeyDef[]): Promise<Atlas> {
  const items: AtlasItem[] = []
  const add = (id: string, width: number, depth: number, draw: DecalDraw): void => {
    items.push({ id, w: Math.round(width * ATLAS_PPM), h: Math.round(depth * ATLAS_PPM), draw })
  }
  for (const def of layout) {
    if (def.code === 'Enter') add(def.code, ...topFace(def), drawEnterArrow)
    else if (def.legend !== '') add(def.code, ...topFace(def), (ctx, w, h) => drawKeyLegend(ctx, w, h, def))
  }
  for (const { id, rect: [x0, z0, x1, z1], draw } of BADGES) add(id, dx(x1 - x0), dz(z1 - z0), draw)

  const placed = packAtlas(items)
  const maps = await silkscreenDecal(
    (ctx) => {
      for (const { x, y, w, h, draw } of placed) {
        ctx.save()
        ctx.translate(x, y)
        ctx.beginPath()
        ctx.rect(0, 0, w, h)
        ctx.clip()
        draw(ctx, w, h)
        ctx.restore()
      }
    },
    // Tampografia de 1985 com 41 anos de dedo: falha, mas ainda legível.
    { width: ATLAS_W, height: ATLAS_H, ink: INK, wear: 0.2, relief: 1.5 },
  )
  const cells = new Map<string, AtlasCell>()
  for (const { id, x, y, w, h } of placed) {
    cells.set(id, [x / ATLAS_W, 1 - (y + h) / ATLAS_H, w / ATLAS_W, h / ATLAS_H])
  }
  return { maps, cells }
}

// ---------------------------------------------------------------------------
// Material instanciado com legenda
// ---------------------------------------------------------------------------

const LEGEND_VERT_HEAD = /* glsl */ `
attribute vec2 legendUv;
attribute vec4 aLegendCell;
attribute float capRise;
attribute vec3 aCapVar;
varying vec2 vLegendUv;
varying vec4 vLegendCell;
varying float vCapRise;
varying vec3 vCapVar;
`

const LEGEND_FRAG_HEAD = /* glsl */ `
uniform sampler2D uLegendMap;
varying vec2 vLegendUv;
varying vec4 vLegendCell;
varying float vCapRise;
varying vec3 vCapVar;
vec4 msxInk = vec4(0.0);
float msxGrime = 0.0;
float msxPolish = 0.0;
`

/**
 * Sujeira de fresta + tampografia. A sujeira vem primeiro: numa capa de 41 anos
 * a base da saia é sempre mais escura e mais fosca que o topo, porque é ali que
 * poeira e óleo se acumulam e nenhuma flanela alcança. Sem isso as 89 capas leem
 * como plástico recém-moldado (SPEC §4).
 */
const LEGEND_FRAG_COLOR = /* glsl */ `
// Banda até 0.68 da subida: além da sujeira da base, aproxima a oclusão entre
// capas vizinhas (paredes a 2–4 mm uma da outra quase não recebem luz do softbox)
// que nem shadow map nem SSAO resolvem nesta escala. Sem isso as paredes lavam
// claras em ângulo rasante e as capas parecem flutuar (shots/probe/prod-rest.png).
msxGrime = 1.0 - smoothstep(0.0, 0.68, vCapRise);
diffuseColor.rgb *= mix(1.0, 0.52, msxGrime);
// A parede inteira é mais escura que o topo: na foto, cerca de metade do brilho em sRGB. A
// luz e a oclusão entre capas dão parte disso; o resto é o pó que o dedo não limpa.
if (vLegendUv.x < 0.0) diffuseColor.rgb *= 0.62;
// Polimento de dedo: uma mancha macia na zona de impacto, não uma troca de
// material na capa inteira. A gordura fecha o poro, então o albedo sobe um fio.
if (vCapVar.z > 0.0 && vLegendUv.x >= 0.0) {
  msxPolish = vCapVar.z * (1.0 - smoothstep(0.16, 0.72, distance(vLegendUv, vec2(0.5, 0.56))));
  diffuseColor.rgb *= 1.0 + 0.035 * msxPolish;
}
if (vLegendCell.z > 0.0 &&
    vLegendUv.x >= 0.0 && vLegendUv.x <= 1.0 &&
    vLegendUv.y >= 0.0 && vLegendUv.y <= 1.0) {
  msxInk = texture2D(uLegendMap, vLegendCell.xy + vLegendUv * vLegendCell.zw);
  // vCapVar.y = desgaste da legenda desta tecla específica.
  msxInk.a *= clamp(1.0 - vCapVar.y, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, msxInk.rgb, msxInk.a);
}
`

const LEGEND_FRAG_ROUGH = /* glsl */ `
roughnessFactor = clamp(roughnessFactor + vCapVar.x + msxGrime * 0.34 - msxPolish * 0.16, 0.04, 1.0);
roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.82, msxInk.a);
`

/**
 * Cor de cada família (SPEC §3.2). `pigment` é o multiplicador linear de albedo das capas
 * pigmentadas, calibrado medindo o render contra as fotos: STOP ≈ (170,70,55), L/R GRA ≈
 * (62,93,56) e cursor entre (30,45,58) e (70,119,126).
 */
const TONES: Readonly<Record<Tone, { readonly hex: number; readonly pigment?: readonly [number, number, number] }>> = {
  main: { hex: PALETTE.keycapMain },
  mod: { hex: PALETTE.keycapModifier },
  stop: { hex: PALETTE.keycapStop, pigment: [0.50, 0.26, 0.20] },
  gra: { hex: PALETTE.keycapGra, pigment: [0.22, 0.16, 0.14] },
  cursor: { hex: PALETTE.keycapCursor, pigment: [0.2, 0.2, 0.14] },
  worn: { hex: 0x53524b },
}

/**
 * O material de capa da biblioteca com tampografia, sujeira de saia e variação por
 * instância injetadas. A célula do atlas e o desgaste chegam por atributo de instância, o
 * que mantém as 89 teclas em poucos `InstancedMesh` sem que duas capas fiquem idênticas —
 * a repetição perfeita é o sinal mais óbvio de instanciamento numa foto macro.
 */
function capMaterial(library: MaterialLibrary, tone: Tone, legends: THREE.Texture): THREE.MeshPhysicalMaterial {
  const { hex, pigment } = TONES[tone]
  const base = library.keycap(hex, tone === 'worn')
  const material = derive(base, {
    name: `${base.name}-legendado`,
    // Oclusão especular grosseira: uma capa cercada de vizinhas não vê o céu inteiro. Sem
    // isto o IBL levanta o preto, e o brilho branco por cima do pigmento lava o vermelho do
    // STOP até virar salmão.
    ...(pigment === undefined ? { envMapIntensity: 0.8 } : { envMapIntensity: 0.35, specularIntensity: 0.55 }),
  })
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uLegendMap'] = { value: legends }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${LEGEND_VERT_HEAD}`)
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vLegendUv = legendUv;\n  vLegendCell = aLegendCell;\n  vCapRise = capRise;\n  vCapVar = aCapVar;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${LEGEND_FRAG_HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${LEGEND_FRAG_COLOR}`)
      .replace(
        '#include <roughnessmap_fragment>',
        // Serigrafia é levemente mais lisa que o substrato (SPEC §4).
        `#include <roughnessmap_fragment>\n${LEGEND_FRAG_ROUGH}`,
      )
  }
  material.customProgramCacheKey = () => 'msx-keycap-legend'
  return material
}

// ---------------------------------------------------------------------------
// Envelhecimento por tecla
// ---------------------------------------------------------------------------

/**
 * Teclas que a mão realmente encosta. Ficam polidas (rugosidade menor), um fio
 * mais claras e com a legenda comida — é o mapa de desgaste que a SPEC §4 pede.
 */
const POLISHED = new Set<string>([
  'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL',
  'KeyE', 'KeyN', 'KeyO', 'KeyR', 'KeyT',
  'Enter', 'Space', 'ShiftLeft', 'Backspace', 'ArrowLeft', 'ArrowRight',
])

interface CapAging {
  /** Multiplicador de albedo, em espaço linear. */
  readonly tint: THREE.Color
  /** `aCapVar`: rugosidade somada, quanto da legenda já saiu e polimento no centro da face. */
  readonly variation: readonly [rough: number, wear: number, polish: number]
}

/**
 * Envelhecimento determinístico de uma capa. O ABS cinza de 1985 amarela por fotólise, e
 * amarela *desigual*: o azul cai. Na foto a diferença entre capas é pequena; maior que isto,
 * o teclado vira um mosaico de rosa e oliva. Capas pigmentadas (STOP, GRA, cursor) não
 * amarelam — elas desbotam e escurecem de sujeira.
 */
function capAging(code: string, tone: Tone): CapAging {
  const rng = createRng(hashString(`aging|${code}`))
  const value = 1 + (rng() - 0.5) * 0.12
  const yellow = rng()
  const polished = POLISHED.has(code)
  const { pigment } = TONES[tone]
  const tint = new THREE.Color()

  if (pigment === undefined) {
    // ~60 % das capas puxam para o oliva; o resto fica quase neutro.
    const y = yellow > 0.4 ? 0.45 + yellow * 0.35 : yellow * 0.4
    // 0,80 é sujeira e envelhecimento, não compensação de exposição: 41 anos de
    // sala derrubam o ABS de fábrica cerca de 20 % em linear. Se a exposição do
    // set mudar, mexa na exposição — não aqui.
    const v = value * (polished ? 0.85 : 0.80)
    tint.setRGB(v * (1 - 0.02 * y), v * (1 + 0.02 * y), v * (1 - 0.1 * y), THREE.LinearSRGBColorSpace)
  } else {
    // A curva AgX dessatura o que passa do meio-tom, então um vermelho de fábrica
    // entregue cheio volta salmão: o albedo entra escuro o bastante para a curva
    // devolver o tijolo da foto.
    tint.setRGB(value * pigment[0], value * pigment[1], value * pigment[2], THREE.LinearSRGBColorSpace)
  }

  return {
    tint,
    variation: [
      (rng() - 0.5) * 0.12,
      polished ? 0.16 + rng() * 0.22 : rng() * 0.12,
      polished ? 0.7 + rng() * 0.3 : rng() * 0.25,
    ],
  }
}

// ---------------------------------------------------------------------------
// Plásticos e lajes
// ---------------------------------------------------------------------------

/**
 * Camada de poeira/pigmento no albedo. É *multiplicativa*, então a poeira vale 1 e o resto
 * escurece até `clean`: sujeira assentada num plástico escuro lê como clareamento.
 */
async function grimeMap(clean: number, seed: number, repeat: number): Promise<THREE.Texture> {
  const map = await dustMap({ coverage: 0.55, clean, seed })
  map.repeat.set(repeat, repeat)
  return map
}

/**
 * Cinza metálico do teclado: o plástico da biblioteca com a cor das fotos (SPEC §3.2) e um
 * salpico de pigmento no albedo.
 *
 * As UVs das peças extrudadas estão **em metros** (o gerador do `ExtrudeGeometry` copia x/y
 * da shape), então a densidade é o inverso do lado do ladrilho: 22 dá 45 mm. Com o 6 da
 * biblioteca a pele-de-laranja virava um estuque de 17 cm.
 */
async function silverPlastic(library: MaterialLibrary): Promise<THREE.MeshPhysicalMaterial> {
  const material = derive(library.caseSilver(), {
    name: 'teclado-prata',
    color: 0x706e67,
    // Tinta metálica: nas fotos o casco é salpicado de grãos claros e muda de valor com o ângulo.
    metalness: 0.45,
    map: await grimeMap(0.88, 0x51a7, 6),
    aoMapIntensity: 0.9,
    // SPEC §4: a casca de laranja real quase não aparece — ela é uma quebra do
    // especular em ângulo rasante, não um relevo legível de frente.
    normalScale: new THREE.Vector2(0.16, 0.16),
    envMapIntensity: 0.85,
  }, 22)
  material.aoMap = retile(material.aoMap!, 5)
  return material
}

/**
 * Preto fosco do painel. O problema medido no render era o IBL: sem oclusão especular a luz
 * de preenchimento fria levantava o `#232323` para (59,62,67) e ainda o tingia de azul.
 * Corta-se o env e o especular, e a poeira entra pelo albedo.
 */
async function blackPlastic(library: MaterialLibrary): Promise<THREE.MeshPhysicalMaterial> {
  const material = derive(library.panelBlack(), {
    name: 'teclado-painel',
    // 0x272725 (~15 % de albedo) rendia um painel CINZA sob o softbox, e as capas pareciam
    // flutuar sobre um chão claro (shots/probe/sem-capas-topo.png). ABS preto fosco real
    // reflete 4–6 %; na foto o painel continua quase preto mesmo iluminado. A foto manda
    // (invariante #3).
    color: 0x141414,
    map: await grimeMap(0.62, 0x2f31, 4),
    aoMapIntensity: 1,
    normalScale: new THREE.Vector2(0.12, 0.12),
    roughness: 0.9,
    specularIntensity: 0.08,
    envMapIntensity: 0.1,
  }, 26)
  material.aoMap = retile(material.aoMap!, 6)
  return material
}

/** Laje que preenche um furo do casco, com a face de cima em y = `top` no espaço do deck. */
function slab(
  name: string, shape: THREE.Shape, top: number, depth: number, bevel: number, material: THREE.Material,
): THREE.Mesh {
  const geometry = extrudeUp(shape, depth, bevel)
  geometry.translate(0, top - depth, 0)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = `teclado-${name}`
  mesh.receiveShadow = true
  return mesh
}

// ---------------------------------------------------------------------------
// Grupos de capas
// ---------------------------------------------------------------------------

/** Uma tecla pronta para instanciar, no espaço do deck. */
interface Cap extends CapAging {
  readonly code: string
  readonly label: string
  readonly seat: THREE.Vector3
  readonly yaw: number
  readonly cell: AtlasCell
  /** Centro e lados da área clicável. */
  readonly hit: { readonly x: number; readonly z: number; readonly w: number; readonly d: number }
}

/** Teclas de mesma geometria e cor, que dividem um `InstancedMesh`. */
interface CapGroup {
  readonly name: string
  readonly tone: Tone
  readonly geometry: THREE.BufferGeometry
  readonly height: number
  readonly caps: Cap[]
}

const BLANK_CELL: AtlasCell = [0, 0, 0, 0]

/** Geometria da capa conforme o perfil da tecla. */
function capShapeFor(def: KeyDef): THREE.BufferGeometry {
  const [w, d] = topFace(def)
  const tall = { height: CAP_H, taper: CAP_TAPER }
  switch (def.profile) {
    case 'enter':
      return enterGeometry(def, w, d)
    case 'space':
      // Barra de espaço real é quase plana no eixo longo; a calha é só no curto.
      return capGeometry({ ...tall, outline: roundedCapOutline(w, d, 0.0016, 3), dishX: 0, dishZ: 0.00045, rings: 3 })
    case 'fn':
    case 'cmd':
      return capGeometry({
        outline: roundedCapOutline(w, d, 0.0011, 3),
        height: CAP_H_LOW, taper: CAP_TAPER_LOW, dishX: 0.00022, dishZ: 0.00008, rings: 3,
      })
    default:
      return capGeometry({
        ...tall, outline: roundedCapOutline(w, d, 0.0012, 4), dishX: CAP_DISH, dishZ: CAP_DISH * 0.3, rings: 4,
      })
  }
}

/** As teclas da planta, reunidas por geometria e cor. */
function layoutGroups(layout: readonly KeyDef[], cells: Atlas['cells']): CapGroup[] {
  const groups = new Map<string, CapGroup>()
  for (const def of layout) {
    const { code, label, profile, tone } = def
    const name = `${profile}|${def.w.toFixed(1)}x${def.d.toFixed(1)}|${tone}`
    let group = groups.get(name)
    if (group === undefined) {
      const height = profile === 'fn' || profile === 'cmd' ? CAP_H_LOW : CAP_H
      group = { name, tone, geometry: capShapeFor(def), height, caps: [] }
      groups.set(name, group)
    }
    // STOP…DELETE nascem no prateado; o resto, na laje preta rebaixada.
    const seat = new THREE.Vector3(mx(def.cx), (profile === 'cmd' ? 0 : -PANEL_INSET) - CAP_SINK, mz(def.cz))
    group.caps.push({
      code,
      label,
      seat,
      yaw: 0,
      cell: cells.get(code) ?? BLANK_CELL,
      hit: { x: seat.x, z: seat.z, w: dx(def.w), d: dz(def.d) },
      ...capAging(code, tone),
    })
  }
  return [...groups.values()]
}

/**
 * `down` e `right` são as mesmas peças de `up` e `left` giradas meia-volta em torno do centro da
 * moldura: é assim que o molde real funciona, e garante simetria perfeita no diamante.
 */
function cursorGroups(): CapGroup[] {
  const [x0, z0, x1, z1] = CURSOR_WELL
  const seat = new THREE.Vector3(mx((x0 + x1) / 2), CURSOR_FLOOR - CAP_SINK, mz((z0 + z1) / 2))
  const height = CAP_H_CURSOR
  return CURSOR_PAIRS.map(({ shape, keys }): CapGroup => {
    const outline = cursorOutline(shape)
    const { mid, size } = boundsOf(outline)
    const caps = keys.map(([code, label], i): Cap => {
      const side = i === 0 ? 1 : -1
      const { tint, variation: [rough] } = capAging(code, 'cursor')
      return {
        code,
        label,
        seat,
        yaw: i * Math.PI,
        cell: BLANK_CELL,
        hit: { x: seat.x + side * mid.x, z: seat.z + side * mid.y, w: size.x, d: size.y },
        tint,
        variation: [rough, 0, 0],
      }
    })
    const geometry = capGeometry({ outline, height, taper: 0.0009, dishX: 0, dishZ: 0.00022, rings: 3 })
    return { name: `cursor-${shape}`, tone: 'cursor', geometry, height, caps }
  })
}

/**
 * Malha invisível de raycast: o render é instanciado, mas cada tecla precisa ser
 * individualmente clicável e carregar seu próprio `InteractiveUserData`. `visible = false`
 * mantém o custo de draw call em zero — o `Raycaster` do three não consulta visibilidade.
 */
function keyProxy(
  geometry: THREE.BufferGeometry, material: THREE.Material, { code, label, seat, hit }: Cap, height: number,
): THREE.Mesh {
  const proxy = new THREE.Mesh(geometry, material)
  proxy.name = `tecla-${code}`
  proxy.visible = false
  proxy.scale.set(hit.w, height + 0.0015, hit.d)
  proxy.position.set(hit.x, seat.y + (height + 0.0015) / 2, hit.z)
  proxy.updateMatrix()
  proxy.matrixAutoUpdate = false
  proxy.userData = { partId: 'keyboard-key', keyCode: code, label, cursor: 'pointer' } satisfies InteractiveUserData
  return proxy
}

// ---------------------------------------------------------------------------
// Módulo
// ---------------------------------------------------------------------------

interface KeyRuntime {
  readonly mesh: THREE.InstancedMesh
  readonly index: number
  readonly seat: THREE.Vector3
  readonly yaw: number
  travel: number
  velocity: number
  target: number
}

/** Temporário de `writeInstance()`. */
const pose = new THREE.Object3D()

/** Escreve a pose da capa, afundada em `travel`. */
function writeInstance({ mesh, index, seat, yaw, travel }: KeyRuntime): void {
  pose.position.set(seat.x, seat.y - travel, seat.z)
  pose.rotation.y = yaw
  pose.updateMatrix()
  mesh.setMatrixAt(index, pose.matrix)
  mesh.instanceMatrix.needsUpdate = true
}

export class KeyboardModule implements SceneModule {
  readonly name = 'Keyboard'

  private readonly keys = new Map<string, KeyRuntime>()
  private readonly activeKeys = new Set<KeyRuntime>()
  /** Para levantar `shadowMap.needsUpdate` nos quadros em que teclas se movem. */
  private renderer: THREE.WebGLRenderer | null = null
  private inUse: THREE.MeshPhysicalMaterial | null = null

  async build({ materials, renderer }: ModuleContext): Promise<THREE.Group> {
    this.renderer = renderer
    const silver = await silverPlastic(materials)
    const black = await blackPlastic(materials)

    const group = new THREE.Group()
    group.name = 'teclado'
    // Pés de borracha levantam a peça 2,5 mm da mesa (sombra de contato).
    group.position.set(0, 0.0025, 0.265)

    const deck = new THREE.Group()
    deck.name = 'teclado-superficie'
    deck.position.y = DECK_Y
    deck.rotation.x = DECK_TILT
    group.add(deck)

    this.buildShell(group, silver, black)
    await yieldToMain()
    this.buildWells(deck, black)
    await yieldToMain()
    this.buildDetails(deck, silver)
    await yieldToMain()
    await this.buildCaps(deck, materials)
    await yieldToMain()
    this.buildFeetAndCable(group, materials.rubber())

    group.userData['keyboard'] = this
    return group
  }

  // ── Casco ────────────────────────────────────────────────────────────────

  private buildShell(group: THREE.Group, silver: THREE.Material, black: THREE.Material): void {
    const outer = rectShape([PHOTO_X0, PHOTO_Z0, PHOTO_X1, PHOTO_Z1], 0.006)
    // Nos furos o chanfro abre para fora: dá a parede de entrada do rebaixo.
    outer.holes.push(
      panelShape(),
      rectShape(PAD_WELL, 0.0015),
      rectShape(CURSOR_WELL, 0.0015),
      rectShape(INUSE_SLOT, 0.0008),
      rectShape(STRIP_SLOT, 0.0006),
      rectShape(MSX_SLOT, 0.0006),
    )

    // Dois segmentos de chanfro são uma decisão de leitura, não de custo. Com 3+ o filete
    // vira um rolo suave e a borda de cada rebaixo some, inclusive a do entalhe diagonal, a
    // assinatura da peça (SPEC §3). Com 2, um chanfro plano de ~1,3 mm corre a diagonal
    // inteira e devolve o risco de especular que faz o entalhe existir em 3D.
    const deckMatrix = new THREE.Matrix4().makeTranslation(0, DECK_Y, 0).multiply(new THREE.Matrix4().makeRotationX(DECK_TILT))
    const shellGeometry = extrudeUp(outer, BOARD_H, SHELL_BEVEL, 2)
    applyWedge(shellGeometry)
    const shell = new THREE.Mesh(shellGeometry, silver)
    shell.name = 'teclado-casco'
    shell.castShadow = true
    shell.receiveShadow = true

    const inUse = new THREE.Mesh(
      extrudeUp(rectShape(INUSE_SLOT, 0.0008), 0.004, 0.0003).translate(0, -0.0021 - 0.004, 0).applyMatrix4(deckMatrix),
      silver,
    )
    inUse.name = 'teclado-inuse-rebaixo'
    inUse.receiveShadow = true

    // Fundo + detalhes pretos que recebem sombra (faixa superior, fundo de STOP..DELETE) numa só malha.
    const floorShape = rectShape([PHOTO_X0 + 6, PHOTO_Z0 + 6, PHOTO_X1 - 6, PHOTO_Z1 - 6], 0.005)
    const floorGeometry = extrudeUp(floorShape, 0.0022, 0.0005).translate(0, 0.0004, 0)
    const stripGeometry = extrudeUp(rectShape(STRIP_SLOT, 0.0006), 0.004, 0.0002)
      .translate(0, -0.0008 - 0.004, 0)
      .applyMatrix4(deckMatrix)
    const cmdGeometry = extrudeUp(rectShape(COMMAND_PLATE, 0.0006), 0.002, 0.0001)
      .translate(0, 0.0002 - 0.002, 0)
      .applyMatrix4(deckMatrix)
    const floor = new THREE.Mesh(mergeGeometries([floorGeometry, stripGeometry, cmdGeometry]), black)
    floorGeometry.dispose()
    stripGeometry.dispose()
    cmdGeometry.dispose()
    floor.name = 'teclado-fundo'
    floor.receiveShadow = true

    const seam = new THREE.Mesh(
      new THREE.BoxGeometry(0.0009, 0.0012, dz(PHOTO_Z1 - PHOTO_Z0 - 26))
        .translate(mx(SEAM_X), 0.00005 - 0.0006, 0)
        .applyMatrix4(deckMatrix),
      black,
    )
    seam.name = 'teclado-sulco'
    group.add(shell, inUse, floor, seam)
  }

  // ── Lajes pretas encaixadas ──────────────────────────────────────────────

  private buildWells(deck: THREE.Group, black: THREE.Material): void {
    const panel = panelShape()
    // Rasgo cego abaixo das teclas de função, presente na foto.
    panel.holes.push(rectShape(BLANK_SLOT, 0.0008))

    const parts = ([
      [panel, -PANEL_INSET],
      [rectShape(PAD_WELL, 0.0015), -PANEL_INSET],
      [rectShape(CURSOR_WELL, 0.0015), CURSOR_FLOOR],
      [rectShape(BLANK_SLOT, 0.0008), -PANEL_INSET - 0.0027],
    ] as const).map(([shape, top]) => extrudeUp(shape, PANEL_THICK, SLAB_BEVEL).translate(0, top - PANEL_THICK, 0))
    const wells = new THREE.Mesh(mergeGeometries(parts), black)
    for (const part of parts) part.dispose()
    wells.name = 'teclado-pocos'
    wells.castShadow = true
    wells.receiveShadow = true
    deck.add(wells)
  }

  // ── Detalhes: emblema MSX e LED IN USE ───────────────────────────────────

  private buildDetails(deck: THREE.Group, silver: THREE.MeshPhysicalMaterial): void {
    // Emblema MSX: painel impresso rebaixado 0,4 mm, não um adesivo flutuando.
    const red = derive(silver, {
      name: 'teclado-msx',
      // O `#CC2229` da SPEC entregue direto ao AgX volta rosa; entrando um pouco
      // mais escuro, a curva devolve o tijolo saturado da foto.
      color: 0x7a2210,
      map: null,
      roughness: 0.46,
      specularIntensity: 0.4,
      envMapIntensity: 0.25,
    })
    deck.add(slab('msx', rectShape(MSX_SLOT, 0.0006), -0.0004, 0.004, 0.0002, red))

    // Janela do LED: lente vermelha escura. Com a máquina desligada ela não
    // emite nada — na foto é um vidrinho apagado, não um ponto brilhante.
    this.inUse = new THREE.MeshPhysicalMaterial({
      name: 'teclado-led',
      color: 0x2a0f0d,
      roughness: 0.22,
      emissive: 0xd8422a,
      emissiveIntensity: 0,
    })
    const lensGeometry = new THREE.BoxGeometry(dx(26), 0.0011, dz(14))
    lensGeometry.translate(mx(1014), -0.00175, mz(528))
    const lens = new THREE.Mesh(lensGeometry, this.inUse)
    lens.name = 'teclado-led'
    deck.add(lens)
  }

  private buildFeetAndCable(group: THREE.Group, rubber: THREE.Material): void {
    const feet = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.007, 0.0075, 0.0025, 16), rubber, 4)
    feet.name = 'teclado-pes'
    feet.castShadow = true
    const spots = [[-0.19, -0.068], [0.19, -0.068], [-0.19, 0.068], [0.19, 0.068]] as const
    for (const [i, [x, z]] of spots.entries()) {
      feet.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, -0.00125, z))
    }

    // Cabo de 13 pinos: catenária física até o primeiro apoio; daí em diante,
    // pontos autorais preservam o rabicho em contato com a mesa.
    const cableExit = new THREE.Vector3(-0.128, 0.012, -0.0855)
    const deskTouch = new THREE.Vector3(-0.142, 0.0035, -0.208)
    const curve = new THREE.CatmullRomCurve3([
      ...catenary(cableExit, deskTouch, 0.003, 32),
      new THREE.Vector3(-0.108, 0.0026, -0.256),
      new THREE.Vector3(-0.056, 0.003, -0.281),
    ])
    const cable = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.0024), rubber)
    cable.name = 'teclado-cabo'
    cable.castShadow = true
    group.add(feet, cable)
  }

  // ── Teclas ───────────────────────────────────────────────────────────────

  private async buildCaps(deck: THREE.Group, library: MaterialLibrary): Promise<void> {
    const layout = buildLayout()
    const atlas = await printAtlas(layout)
    const proxyGeometry = new THREE.BoxGeometry(1, 1, 1)
    const proxyMaterial = new THREE.MeshBasicMaterial({ name: 'teclado-proxy', visible: false })
    const materials = new Map<Tone, THREE.MeshPhysicalMaterial>()

    for (const { name, tone, geometry, height, caps } of [...layoutGroups(layout, atlas.cells), ...cursorGroups()]) {
      const cells = new Float32Array(caps.flatMap((cap) => cap.cell))
      const variations = new Float32Array(caps.flatMap((cap) => cap.variation))
      geometry.setAttribute('aLegendCell', new THREE.InstancedBufferAttribute(cells, 4))
      geometry.setAttribute('aCapVar', new THREE.InstancedBufferAttribute(variations, 3))

      const material = materials.get(tone) ?? capMaterial(library, tone, atlas.maps.map)
      materials.set(tone, material)
      const mesh = new THREE.InstancedMesh(geometry, material, caps.length)
      mesh.name = `teclas-${name}`
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      for (const [index, cap] of caps.entries()) {
        const key: KeyRuntime = { mesh, index, seat: cap.seat, yaw: cap.yaw, travel: 0, velocity: 0, target: 0 }
        this.keys.set(cap.code, key)
        writeInstance(key)
        mesh.setColorAt(index, cap.tint)
        deck.add(keyProxy(proxyGeometry, proxyMaterial, cap, height))
      }
      mesh.computeBoundingSphere()
      deck.add(mesh)
    }

    this.buildBadges(deck, atlas)
  }

  /** Emblemas serigrafados: uma malha só, com um retângulo do atlas para cada um. */
  private buildBadges(deck: THREE.Group, { maps, cells }: Atlas): void {
    const position: number[] = []
    const uv: number[] = []
    const normal: number[] = []
    const index: number[] = []
    for (const { id, y, rect: [x0, z0, x1, z1] } of BADGES) {
      const [u0, v0, du, dv] = cells.get(id) ?? BLANK_CELL
      const base = position.length / 3
      for (const [x, z, u, v] of [
        [mx(x0), mz(z1), u0, v0],
        [mx(x1), mz(z1), u0 + du, v0],
        [mx(x1), mz(z0), u0 + du, v0 + dv],
        [mx(x0), mz(z0), u0, v0 + dv],
      ] as const) {
        position.push(x, y, z)
        normal.push(0, 1, 0)
        uv.push(u, v)
      }
      index.push(base, base + 1, base + 2, base, base + 2, base + 3)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setIndex(index)

    const material = new THREE.MeshPhysicalMaterial({
      name: 'teclado-serigrafia',
      ...maps,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 0.18,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      // O termo de *fator* é escalado pela inclinação do fragmento: num plano
      // quase horizontal visto de rasante ele dispara e o decalque atravessa as
      // capas que estão à sua frente. Os 0,12 mm de folga geométrica já separam
      // o decalque do substrato; aqui basta um viés constante mínimo.
      polygonOffsetFactor: 0,
      polygonOffsetUnits: -2,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'teclado-emblemas'
    mesh.renderOrder = 2
    deck.add(mesh)
  }

  // ── Animação ─────────────────────────────────────────────────────────────

  update(dt: number): boolean {
    if (this.activeKeys.size === 0) return false

    // Teclas em curso projetam sombra: este quadro redesenha o atlas congelado (contrato em
    // types.ts), inclusive o de assentamento, que ainda escreve instâncias.
    if (this.renderer !== null) this.renderer.shadowMap.needsUpdate = true

    // Mola criticamente amortecida: sem ressalto, com peso mecânico.
    const omega = 42
    // O Euler semi-implícito diverge com passo acima de 0,828/ω ≈ 19,7 ms, daí os subpassos
    // nos quadros lentos. O teto de 1/55 s mantém um quadro de 60 fps em UM passo: é o
    // comportamento calibrado, com 2,6 mm medidos em 9 classes de tecla.
    const MAX_STABLE_STEP = 1 / 55
    const substeps = Math.max(1, Math.ceil(dt / MAX_STABLE_STEP))
    const step = dt / substeps

    for (const key of this.activeKeys) {
      let settled = false
      for (let i = 0; i < substeps; i++) {
        const delta = key.travel - key.target
        if (Math.abs(delta) < 1e-6 && Math.abs(key.velocity) < 1e-5) {
          if (key.travel !== key.target) {
            key.travel = key.target
            key.velocity = 0
          }
          settled = true
          break
        }
        key.velocity += (-2 * omega * key.velocity - omega * omega * delta) * step
        key.travel += key.velocity * step
        // A 55 Hz a integração é estável, mas ainda pode ultrapassar o batente.
        if (key.travel < 0 || key.travel > KEY_TRAVEL) {
          key.travel = key.travel < 0 ? 0 : KEY_TRAVEL
          key.velocity = 0
        }
      }
      writeInstance(key)
      if (settled) this.activeKeys.delete(key)
    }
    return true
  }

  // ── API pública ──────────────────────────────────────────────────────────

  /** Todos os `KeyboardEvent.code` presentes na peça. */
  get keyCodes(): readonly string[] {
    return [...this.keys.keys()]
  }

  /** Afunda a capa. Códigos desconhecidos são ignorados em silêncio. */
  pressKey(code: string): void {
    this.moveKey(code, KEY_TRAVEL)
  }

  releaseKey(code: string): void {
    this.moveKey(code, 0)
  }

  private moveKey(code: string, target: number): void {
    const key = this.keys.get(code)
    if (key === undefined || key.target === target) return
    key.target = target
    this.activeKeys.add(key)
  }

  /** Acende ou apaga o LED "IN USE". */
  setInUse(on: boolean): void {
    // Baixo de propósito: a SPEC §7 diz que só a tela deve realmente brilhar.
    if (this.inUse !== null) this.inUse.emissiveIntensity = on ? 0.55 : 0
  }
}

export function createKeyboard(): KeyboardModule {
  return new KeyboardModule()
}
