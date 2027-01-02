/**
 * Cartuchos MSX — Gradiente Expert XP-800.
 *
 * Um cartucho MSX de 1985 é uma casca de ABS em duas metades (tampa + fundo) com
 * uma língua de placa impressa saindo pela ponta de inserção. São dois cartuchos,
 * cada um com filete nas arestas, linha de junção das metades, nervuras de pega,
 * etiqueta de PAPEL com espessura visível e canto levantado, e conector de borda
 * com 50 contatos dourados, gastos na ponta que entra no compartimento.
 *
 * Sistema de coordenadas local de cada cartucho (SPEC §1, metros, Y para cima):
 *
 *   +X  largura   (0.090)          origem no centro da casca de plástico
 *   +Y  espessura (0.0155)         etiqueta virada para +Y
 *   -Z  inserção  → o nariz e o conector apontam para -Z, ou seja, para dentro
 *                    da máquina quando o cartucho é empurrado no compartimento
 *
 *   plástico:  z ∈ [-0.035, +0.035]
 *   placa:     z ∈ [-0.047, -0.029]   (0.012 de língua exposta)
 *
 * As artes das etiquetas são desenhadas em canvas 2D simulando impressão offset
 * dos anos 80: chapa de fundo, chapa de tinta e um pequeno erro de registro entre
 * elas. Nada de iluminação assada no albedo: a rugosidade do papel é independente
 * da cor, e o único "escurecimento" pintado é sujeira/envelhecimento de verdade.
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { clamp, smooth01 } from '../core/util'
import { eachRow, yieldToMain } from '../core/cooperative'
import { derive, type MaterialLibrary } from '../core/Materials'
import type { InteractiveUserData, SceneModule } from '../core/types'
import { createRng, hashString, randomGrid } from '../textures/procedural'
import { fitFont, makeCanvas, msxBadge, roundRectPath, texFromCanvas } from './geom'

// ---------------------------------------------------------------------------
// Dimensões (metros)
// ---------------------------------------------------------------------------

/** Largura e espessura da casca. O nariz, a parte que entra na fenda, é mais fino. */
const W = 0.09
const T = 0.0155
const NOSE_T = 0.0105

/** Plano da junção das duas metades — ligeiramente abaixo do meio, como no original. */
const SEAM_Y = -0.0012
/** Folga total da junção. Sem ela a linha de sombra da casca desaparece. */
const SEAM_GAP = 0.00022

const Z_TIP = -0.035
const Z_CHAMFER = Z_TIP + 0.0013
const Z_NOSE_END = -0.0165
const Z_STEP_END = -0.0148
const Z_REAR = 0.035
const REAR_RADIUS = 0.005

/** O que a animação de inserção precisa saber para alinhar o cartucho ao compartimento. */
export const CARTRIDGE_DIMENSIONS = {
  /** z da face frontal do plástico (ponta do nariz). */
  noseFrontZ: Z_TIP,
  /** Avanço do cartucho entre encostar na fenda e o fim de curso. */
  insertionDepth: 0.03,
} as const

/**
 * Densidade do grão do ABS, em repetições por metro. As UVs da extrusão são
 * métricas, então isto é literalmente "quantas vezes o mapa cabe em 1 m": 60
 * põe a casquinha de laranja em ~0,3 mm, que é a escala real do ABS moldado.
 */
const SHELL_TILING = 60

/**
 * Chanfro das arestas da casca. Atenção: no three, o bevel da `ExtrudeGeometry`
 * é somado *para fora* do contorno — a peça acabada fica `BEVEL_SIZE` maior em
 * cada lado. Por isso o perfil é desenhado já recuado desse valor, senão a
 * casca cresce 1 mm, engole a etiqueta e fecha a folga da junção.
 */
const BEVEL_SIZE = 0.0005
const BEVEL_THICKNESS = 0.0006

// ---------------------------------------------------------------------------
// Artes de etiqueta
// ---------------------------------------------------------------------------

type LabelDraw = (ctx: CanvasRenderingContext2D, w: number, h: number) => void

/** Uma arte de etiqueta em duas chapas de impressão, como offset de verdade. */
interface LabelArt {
  /** Resolução horizontal da arte, em px. */
  readonly resolucao: number
  /** 0 = impressão nova, 1 = etiqueta encardida. */
  readonly envelhecimento: number
  /** Deslocamento do desregistro de impressão, em fração da largura. */
  readonly desregistro: number
  /** Chapa de fundo: o papel e os campos de cor chapados. */
  readonly fundo: LabelDraw
  /** Chapa de tinta: linha, tipografia e selos. Desenhada com desregistro. */
  readonly tinta: LabelDraw
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, paint: string | CanvasGradient): void {
  ctx.fillStyle = paint
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
}

/** Cobre o canvas inteiro com um degradê. */
function wash(ctx: CanvasRenderingContext2D, gradient: CanvasGradient, stops: readonly [number, string][]): void {
  for (const [offset, colour] of stops) gradient.addColorStop(offset, colour)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
}

const ARTE_ARCADE: LabelArt = {
  resolucao: 1024,
  envelhecimento: 0.3,
  desregistro: 0.0018,
  fundo: (ctx, w, h) => {
    ctx.fillStyle = '#0B0B12'
    ctx.fillRect(0, 0, w, h)

    // Nebulosa: brilho azul profundo subindo do rodapé.
    wash(ctx, ctx.createRadialGradient(w * 0.5, h * 1.05, h * 0.05, w * 0.5, h * 1.05, h * 1.25), [
      [0, '#25348F'],
      [0.55, '#141B4A'],
      [1, 'rgba(11,11,18,0)'],
    ])

    // Campo de estrelas.
    const rng = createRng(hashString('arcade-fundo'))
    for (let i = 0; i < 190; i++) {
      disc(ctx, rng() * w, rng() * h, 0.6 + rng() * 1.9, `rgba(255,255,255,${(0.5 + rng() * 0.5).toFixed(3)})`)
    }

    // Planeta cortado pela borda direita.
    const pr = h * 0.62
    const px = w * 1.02
    const py = h * 0.9
    const planet = ctx.createRadialGradient(px - pr * 0.5, py - pr * 0.6, pr * 0.05, px, py, pr)
    planet.addColorStop(0, '#F6A72B')
    planet.addColorStop(0.6, '#D2541A')
    planet.addColorStop(1, '#5E1608')
    disc(ctx, px, py, pr, planet)

    // Faixa diagonal quente atrás do título.
    ctx.save()
    ctx.translate(w * 0.5, h * 0.47)
    ctx.rotate(-0.075)
    const band = ctx.createLinearGradient(-w * 0.6, 0, w * 0.6, 0)
    band.addColorStop(0, '#8C0F16')
    band.addColorStop(0.42, '#D8202A')
    band.addColorStop(1, '#F08A16')
    ctx.fillStyle = band
    ctx.fillRect(-w * 0.6, -h * 0.19, w * 1.2, h * 0.38)
    ctx.restore()

    // Barra preta superior com filete amarelo.
    ctx.fillStyle = '#101018'
    ctx.fillRect(0, 0, w, h * 0.19)
    ctx.fillStyle = '#F2C41B'
    ctx.fillRect(0, h * 0.19, w, h * 0.011)
  },
  tinta: (ctx, w, h) => {
    // Moldura de segurança.
    ctx.strokeStyle = 'rgba(255,255,255,0.82)'
    ctx.lineWidth = w * 0.0035
    roundRectPath(ctx, w * 0.012, h * 0.016, w * 0.976, h * 0.968, w * 0.016)
    ctx.stroke()

    // Título em itálico condensado, com sombra dura amarela.
    const title = 'SUPER CÓSMICO'
    const font = (px: number): string =>
      `italic 900 ${Math.round(px)}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`
    ctx.save()
    ctx.translate(w * 0.5, h * 0.5)
    ctx.rotate(-0.055)
    ctx.font = font(fitFont(ctx, title, w * 0.84, h * 0.3, font))
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#1A0B06'
    ctx.fillText(title, w * 0.008, h * 0.02)
    ctx.fillStyle = '#F7D93C'
    ctx.fillText(title, -w * 0.004, -h * 0.012)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillText(title, 0, 0)
    ctx.restore()

    // Selos e créditos.
    msxBadge(ctx, w * 0.038, h * 0.045, h * 0.1)
    ctx.fillStyle = '#FFFFFF'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'right'
    ctx.font = `bold ${Math.round(h * 0.072)}px "Helvetica Neue", Helvetica, Arial, sans-serif`
    ctx.fillText('CARTUCHO DE JOGO', w * 0.962, h * 0.095)

    ctx.textAlign = 'left'
    ctx.fillStyle = '#F7D93C'
    ctx.font = `bold ${Math.round(h * 0.082)}px "Helvetica Neue", Helvetica, Arial, sans-serif`
    ctx.fillText('AVENTURA ESPACIAL', w * 0.045, h * 0.79)

    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.font = `${Math.round(h * 0.058)}px "Helvetica Neue", Helvetica, Arial, sans-serif`
    ctx.fillText('ROM 32 KB · 1 OU 2 JOGADORES', w * 0.045, h * 0.905)
    ctx.textAlign = 'right'
    ctx.fillText('© 1986 SOFTWARE BRASIL', w * 0.955, h * 0.905)
  },
}

const ARTE_GENERICO: LabelArt = {
  resolucao: 640,
  envelhecimento: 0.85,
  desregistro: 0.0026,
  fundo: (ctx, w, h) => {
    ctx.fillStyle = '#E7DEC6'
    ctx.fillRect(0, 0, w, h)
    // Fibra grossa de papel barato: pontinhos escuros na massa.
    const rng = createRng(hashString('generico-fundo'))
    for (let i = 0; i < 420; i++) {
      disc(ctx, rng() * w, rng() * h, 0.4 + rng() * 1.1, `rgba(120,100,70,${(0.05 + rng() * 0.16).toFixed(3)})`)
    }
    // Mancha de café no canto.
    ctx.save()
    ctx.globalAlpha = 0.16
    ctx.strokeStyle = '#6B4A22'
    ctx.lineWidth = h * 0.03
    ctx.beginPath()
    ctx.arc(w * 0.86, h * 0.78, h * 0.28, 0.2, Math.PI * 1.7)
    ctx.stroke()
    ctx.restore()
  },
  tinta: (ctx, w, h) => {
    ctx.strokeStyle = '#1E1B16'
    ctx.lineWidth = w * 0.006
    ctx.strokeRect(w * 0.045, h * 0.09, w * 0.91, h * 0.82)

    ctx.fillStyle = '#1E1B16'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    // Datilografado: cada linha é reduzida até caber dentro do quadro impresso.
    const mono = (px: number): string => `${Math.round(px)}px "Courier New", Courier, monospace`
    const bold = (px: number): string => `bold ${mono(px)}`
    const box = w * 0.83

    ctx.font = bold(fitFont(ctx, 'PROGRAMA 32 KB', box, h * 0.17, bold))
    ctx.fillText('PROGRAMA 32 KB', w * 0.085, h * 0.29)

    ctx.font = mono(fitFont(ctx, 'USO PESSOAL — NÃO COMERCIAL', box, h * 0.115, mono))
    ctx.fillText('USO PESSOAL — NÃO COMERCIAL', w * 0.085, h * 0.52)
    ctx.fillText('N.º 014', w * 0.085, h * 0.7)

    // Carimbo torto, tinta gasta.
    ctx.save()
    ctx.translate(w * 0.74, h * 0.66)
    ctx.rotate(-0.22)
    ctx.globalAlpha = 0.72
    ctx.strokeStyle = '#7A2A22'
    ctx.fillStyle = '#7A2A22'
    ctx.lineWidth = w * 0.007
    roundRectPath(ctx, -w * 0.13, -h * 0.11, w * 0.26, h * 0.22, w * 0.02)
    ctx.stroke()
    ctx.textAlign = 'center'
    ctx.font = bold(h * 0.13)
    ctx.fillText('REV. B', 0, h * 0.01)
    ctx.restore()
  },
}

// ---------------------------------------------------------------------------
// Manifesto
// ---------------------------------------------------------------------------

/** Etiqueta de papel colada na casca, em metros. */
interface LabelSpec {
  readonly largura: number
  readonly profundidade: number
  /** Deslocamento do centro da etiqueta em relação ao da casca. */
  readonly deslocamentoX: number
  readonly deslocamentoZ: number
  /** Quanto o canto de trás, à esquerda, descolou. */
  readonly alturaLevantada: number
}

interface CartridgeInfo {
  readonly id: string
  /** Nome de exibição, pt-BR. */
  readonly nome: string
  /** Compartimento a que o cartucho pertence. */
  readonly slot: 'A' | 'B'
  /**
   * Onde fica largado na mesa: à esquerda do console, fora da pegada do teclado
   * (0.435 de largura, centrado) e do próprio console (0.400).
   */
  readonly repouso: { readonly x: number; readonly z: number; readonly yaw: number }
  readonly arte: LabelArt
  readonly etiqueta: LabelSpec
  /** Cores das metades da casca e rugosidade base do ABS. */
  readonly corSuperior: number
  readonly corInferior: number
  readonly rugosidade: number
  /** 0 = conector novo, 1 = inserido mil vezes (ouro gasto na ponta). */
  readonly desgasteContatos: number
}

/**
 * Biblioteca de cartuchos. Os `id` valem como `romId` no contrato de
 * `ScreenPipeline.setCartridge()` — nenhuma ROM real é distribuída, o emulador
 * decide o que fazer com o id (SPEC §9).
 */
export const CARTRIDGE_MANIFEST: readonly CartridgeInfo[] = [
  {
    id: 'arcade-vermelho',
    nome: 'Super Cósmico',
    slot: 'A',
    repouso: { x: -0.303, z: 0.058, yaw: -0.16 },
    arte: ARTE_ARCADE,
    etiqueta: {
      largura: 0.078,
      profundidade: 0.042,
      deslocamentoX: 0,
      deslocamentoZ: 0.009,
      alturaLevantada: 0.0005,
    },
    corSuperior: 0x37373a,
    corInferior: 0x2b2b2e,
    rugosidade: 0.56,
    desgasteContatos: 0.75,
  },
  {
    id: 'preto-generico',
    nome: 'Cartucho genérico',
    slot: 'B',
    repouso: { x: -0.296, z: 0.152, yaw: 0.11 },
    arte: ARTE_GENERICO,
    etiqueta: {
      largura: 0.05,
      profundidade: 0.03,
      deslocamentoX: -0.009,
      deslocamentoZ: 0.011,
      alturaLevantada: 0.0019,
    },
    corSuperior: 0x1f1f21,
    corInferior: 0x1a1a1c,
    rugosidade: 0.62,
    desgasteContatos: 1,
  },
]

// ---------------------------------------------------------------------------
// Etiqueta: arte, envelhecimento e mapas de papel
// ---------------------------------------------------------------------------

/** A chapa de tinta numa cor só: `source-in` pinta apenas onde há tinta. */
function tintedCopy(ink: HTMLCanvasElement, tint: string): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(ink.width, ink.height, 'Cartridge')
  ctx.drawImage(ink, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = tint
  ctx.fillRect(0, 0, ink.width, ink.height)
  return canvas
}

/** Envelhecimento do papel: amarelado, sujeira de borda e riscos. */
function agePaper(ctx: CanvasRenderingContext2D, amount: number, seed: number): void {
  const { width: w, height: h } = ctx.canvas

  // Amarelado desigual (multiplicativo — é pigmento, não luz).
  ctx.globalCompositeOperation = 'multiply'
  wash(ctx, ctx.createLinearGradient(0, 0, w * 0.8, h), [
    [0, `rgba(226,206,160,${(0.1 + amount * 0.22).toFixed(3)})`],
    [1, `rgba(206,182,132,${(0.06 + amount * 0.3).toFixed(3)})`],
  ])
  // Sujeira acumulada nas bordas (onde os dedos pegam).
  const grime = (alpha: number): string => `rgba(120,104,78,${(amount * alpha).toFixed(3)})`
  wash(ctx, ctx.createLinearGradient(0, 0, 0, h), [
    [0, grime(0.3)], [0.18, grime(0)], [0.82, grime(0)], [1, grime(0.34)],
  ])
  wash(ctx, ctx.createLinearGradient(0, 0, w, 0), [
    [0, grime(0.26)], [0.14, grime(0)], [0.86, grime(0)], [1, grime(0.3)],
  ])

  // Micro-riscos claros: papel esfolado deixa a fibra branca à mostra.
  ctx.globalCompositeOperation = 'source-over'
  const rng = createRng(seed)
  const scratches = Math.round(6 + amount * 22)
  for (let i = 0; i < scratches; i++) {
    const x = rng() * w
    const y = rng() * h
    const len = (0.02 + rng() * 0.16) * w
    const a = (rng() - 0.5) * 0.9
    ctx.strokeStyle = `rgba(255,252,243,${(0.05 + rng() * 0.16 * amount).toFixed(3)})`
    ctx.lineWidth = Math.max(0.6, rng() * 1.6)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len)
    ctx.stroke()
  }
}

function renderLabelArtwork({ id, arte, etiqueta }: CartridgeInfo): HTMLCanvasElement {
  const w = arte.resolucao
  const h = Math.round((w * etiqueta.profundidade) / etiqueta.largura)
  const { canvas, ctx } = makeCanvas(w, h, 'Cartridge')
  arte.fundo(ctx, w, h)
  const ink = makeCanvas(w, h, 'Cartridge')
  arte.tinta(ink.ctx, w, h)

  // Erro de registro entre as chapas: a máquina de 1986 nunca acertava. A franja sai
  // ciano de um lado e magenta do outro.
  const d = arte.desregistro * w
  ctx.save()
  ctx.globalAlpha = 0.32
  ctx.drawImage(tintedCopy(ink.canvas, '#00A6C8'), -d * 1.1, d * 0.45)
  ctx.globalAlpha = 0.24
  ctx.drawImage(tintedCopy(ink.canvas, '#D6006E'), d * 0.9, -d * 0.4)
  ctx.globalAlpha = 0.97
  ctx.drawImage(ink.canvas, 0, 0)
  ctx.restore()

  agePaper(ctx, arte.envelhecimento, hashString(`age:${id}`))
  return canvas
}

/** Oitavas de ruído de valor que fecha nas bordas, somadas e normalizadas em [0, 1]. */
async function fbm(
  w: number,
  h: number,
  cells: number,
  octaves: number,
  gain: number,
  rng: () => number,
): Promise<Float32Array> {
  const out = new Float32Array(w * h)
  const col = new Uint32Array(w)
  const colNext = new Uint32Array(w)
  const weightX = new Float64Array(w)
  const top = new Float64Array(w)
  const bottom = new Float64Array(w)
  let amp = 1
  let total = 0
  for (let octave = 0; octave < octaves; octave++) {
    const n = cells << octave
    const lattice = randomGrid(n, rng)
    const sx = n / w
    const sy = n / h
    for (let x = 0; x < w; x++) {
      const fx = x * sx
      const x0 = Math.floor(fx)
      col[x] = x0
      colNext[x] = x0 + 1 === n ? 0 : x0 + 1
      weightX[x] = smooth01(fx - x0)
    }
    let previous = -1
    const interpolate = (dst: Float64Array, rowOffset: number): void => {
      for (let x = 0; x < w; x++) {
        const tx = weightX[x]!
        dst[x] = lattice[rowOffset + col[x]!]! * (1 - tx) + lattice[rowOffset + colNext[x]!]! * tx
      }
    }
    await eachRow(h, (y) => {
      const fy = y * sy
      const y0 = Math.floor(fy)
      if (previous !== y0) {
        interpolate(top, y0 * n)
        interpolate(bottom, ((y0 + 1) % n) * n)
        previous = y0
      }
      const ty = smooth01(fy - y0)
      const oneMinusTy = 1 - ty
      const row = y * w
      for (let x = 0; x < w; x++) {
        // Cada oitava entra em float32; em precisão dupla alguns texels mudam.
        out[row + x]! += Math.fround(top[x]! * oneMinusTy + bottom[x]! * ty) * amp
      }
    })
    total += amp
    amp *= gain
  }
  const invTotal = 1 / total
  for (let i = 0; i < out.length; i++) out[i]! *= invTotal
  return out
}

/**
 * Rugosidade e normal do papel, derivados da própria arte: onde há tinta o papel
 * fecha e fica um pouco mais brilhante; onde não há, a fibra domina. O relevo é
 * mínimo (tinta offset tem alguns micrômetros), mas é ele que impede a etiqueta
 * de parecer um decalque plano.
 */
async function paperMaps(
  art: HTMLCanvasElement,
  seed: number,
): Promise<Record<'roughnessMap' | 'normalMap', THREE.Texture>> {
  const w = 512
  const h = Math.round((512 * art.height) / art.width)
  const small = makeCanvas(w, h, 'Cartridge')
  small.ctx.drawImage(art, 0, 0, w, h)
  const pixels = small.ctx.getImageData(0, 0, w, h).data

  const rng = createRng(seed)
  const fibre = await fbm(w, h, 110, 3, 0.55, rng)
  const waves = await fbm(w, h, 6, 2, 0.5, rng)

  const height = new Float32Array(w * h)
  const rough = makeCanvas(w, h, 'Cartridge')
  const roughImage = rough.ctx.createImageData(w, h)
  await eachRow(h, (y) => {
    for (let i = y * w; i < (y + 1) * w; i++) {
      const o = i * 4
      // Cobertura de tinta: qualquer canal escuro ou saturado significa pigmento.
      const ink = 1 - Math.min(pixels[o]!, pixels[o + 1]!, pixels[o + 2]!) / 255
      const f = fibre[i]! - 0.5
      height[i] = f * 0.5 + (waves[i]! - 0.5) * 0.85 + ink * 0.22
      // Multiplicador da rugosidade: papel cru ≈ 1, tinta fecha o poro.
      const v = Math.round(clamp(1 - ink * 0.17 + f * 0.1, 0.68, 1) * 255)
      roughImage.data[o] = roughImage.data[o + 1] = roughImage.data[o + 2] = v
      roughImage.data[o + 3] = 255
    }
  })
  rough.ctx.putImageData(roughImage, 0, 0)

  // Relevo → normal. CanvasTexture usa flipY, então +V sobe na imagem: ny = +dy.
  const normal = makeCanvas(w, h, 'Cartridge')
  const normalImage = normal.ctx.createImageData(w, h)
  const strength = 1.35
  await eachRow(h, (y) => {
    const row = y * w
    const above = ((y - 1 + h) % h) * w
    const below = ((y + 1) % h) * w
    for (let x = 0; x < w; x++) {
      const nx = -(height[row + ((x + 1) % w)]! - height[row + ((x - 1 + w) % w)]!) * strength
      const ny = (height[below + x]! - height[above + x]!) * strength
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1)
      const o = (row + x) * 4
      normalImage.data[o] = Math.round((nx * inv * 0.5 + 0.5) * 255)
      normalImage.data[o + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255)
      normalImage.data[o + 2] = Math.round((inv * 0.5 + 0.5) * 255)
      normalImage.data[o + 3] = 255
    }
  })
  normal.ctx.putImageData(normalImage, 0, 0)

  return { roughnessMap: texFromCanvas(rough.canvas, false), normalMap: texFromCanvas(normal.canvas, false) }
}

// ---------------------------------------------------------------------------
// Casca, nervuras e conector de borda
// ---------------------------------------------------------------------------

/**
 * Uma das metades da casca: `side` 1 é a tampa, −1 é o fundo. O perfil lateral, no
 * plano (z, y), segue a ponta chanfrada, o degrau do nariz, a face externa, o canto
 * traseiro arredondado e volta pelo plano de junção. Todas as coordenadas já vêm
 * recuadas de `BEVEL_SIZE`: é o chanfro que devolve a peça à cota nominal.
 */
function halfShellGeometry(side: 1 | -1): THREE.BufferGeometry {
  const seamY = SEAM_Y + (side * SEAM_GAP) / 2 + side * BEVEL_SIZE
  const outerY = side * (T / 2 - BEVEL_SIZE)
  const noseY = side * (NOSE_T / 2 - BEVEL_SIZE)
  const tipY = side * (NOSE_T / 2 - BEVEL_SIZE - 0.0016)
  const tipZ = Z_TIP + BEVEL_SIZE
  const rearZ = Z_REAR - BEVEL_SIZE
  const radius = REAR_RADIUS - BEVEL_SIZE

  const profile = new THREE.Shape()
  profile.moveTo(tipZ, seamY)
  profile.lineTo(tipZ, tipY)
  profile.lineTo(Z_CHAMFER, noseY)
  profile.lineTo(Z_NOSE_END, noseY)
  profile.lineTo(Z_STEP_END, outerY)
  profile.lineTo(rearZ - radius, outerY)
  // Canto traseiro arredondado — é ele que devolve o realce alongado da pega.
  for (let i = 1; i <= 7; i++) {
    const a = (i / 7) * (Math.PI / 2)
    profile.lineTo(
      rearZ - radius + Math.sin(a) * radius,
      outerY - side * radius + side * Math.cos(a) * radius,
    )
  }
  profile.lineTo(rearZ, seamY)

  const depth = W - BEVEL_THICKNESS * 2
  const geometry = new THREE.ExtrudeGeometry(profile, {
    depth,
    bevelThickness: BEVEL_THICKNESS,
    bevelSize: BEVEL_SIZE,
    bevelSegments: 3,
  })
  geometry.translate(0, 0, -depth / 2)
  // A forma vive em (z, y); girar -90° em Y põe a extrusão no eixo X e mantém
  // a profundidade no eixo Z com o mesmo sinal.
  geometry.rotateY(-Math.PI / 2)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

const RIB_COUNT = 7
const RIB_RADIUS = 0.0008
const RIB_PROUD = 0.0005
const RIB_Z0 = 0.0115
/** A faixa termina antes de z = 0.030: dali para trás o perfil arredonda e a
 *  nervura (que atravessa toda a espessura) escaparia da silhueta. */
const RIB_PITCH = 0.0026

/** Combina a tampa com as 14 nervuras laterais (mesmo material e sombras) numa única chamada. */
function topShellWithRibsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [halfShellGeometry(1)]
  const baseRib = new THREE.CylinderGeometry(RIB_RADIUS, RIB_RADIUS, T - 0.0004, 10).toNonIndexed()
  for (let i = 0; i < RIB_COUNT * 2; i++) {
    const side = i < RIB_COUNT ? -1 : 1
    const z = RIB_Z0 + (i % RIB_COUNT) * RIB_PITCH
    parts.push(baseRib.clone().translate(side * (W / 2 - RIB_RADIUS + RIB_PROUD), 0, z))
  }
  baseRib.dispose()
  const merged = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  merged.computeBoundingBox()
  merged.computeBoundingSphere()
  return merged
}

const PCB_WIDTH = 0.066
const PCB_THICKNESS = 0.0016
const PCB_Z_TIP = -0.047
const PCB_Z_BACK = -0.029
const CONTACT_COUNT = 25
const CONTACT_PITCH = 0.00254
const CONTACT_WIDTH = 0.0018
const CONTACT_LENGTH = 0.008
const CONTACT_HEIGHT = 0.00006

/** A placa de circuito. A borda de contato afina na ponta, como toda placa de cartucho. */
function pcbGeometry(): THREE.BufferGeometry {
  const depth = PCB_Z_BACK - PCB_Z_TIP
  const geometry = new THREE.BoxGeometry(PCB_WIDTH, PCB_THICKNESS, depth)
  const position = geometry.getAttribute('position')
  for (let i = 0; i < position.count; i++) {
    if (position.getZ(i) < 0) position.setY(i, position.getY(i) * 0.55)
  }
  geometry.computeVertexNormals()
  return geometry.translate(0, 0, PCB_Z_TIP + depth / 2)
}

/**
 * Um contato dourado. As cores de vértice carregam o desgaste ao longo do
 * comprimento: a ponta, que raspa nos contatos-mola do compartimento, perde o
 * banho de ouro e vira níquel acinzentado.
 */
function contactGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(CONTACT_WIDTH, CONTACT_HEIGHT, CONTACT_LENGTH, 1, 1, 4)
  const position = geometry.getAttribute('position')
  const colors = new Float32Array(position.count * 3)
  for (let i = 0; i < position.count; i++) {
    // z = -L/2 é a ponta de entrada.
    const wear = 1 - smooth01(((position.getZ(i) + CONTACT_LENGTH / 2) / CONTACT_LENGTH) * 1.35)
    colors.set([1 - wear * 0.1, 1 + wear * 0.04, 1 + wear * 0.42], i * 3)
  }
  return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

function buildContacts(geometry: THREE.BufferGeometry, material: THREE.Material, wear: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, CONTACT_COUNT * 2)
  mesh.name = 'cartucho-contatos'
  mesh.receiveShadow = true
  const matrix = new THREE.Matrix4()
  const color = new THREE.Color()
  const rng = createRng(0x51b3d1)
  const x0 = -((CONTACT_COUNT - 1) * CONTACT_PITCH) / 2
  const y = PCB_THICKNESS / 2 + CONTACT_HEIGHT / 2
  const z = PCB_Z_TIP + 0.0015 + CONTACT_LENGTH / 2
  for (let i = 0; i < mesh.count; i++) {
    const side = i < CONTACT_COUNT ? 1 : -1
    mesh.setMatrixAt(i, matrix.makeTranslation(x0 + (i % CONTACT_COUNT) * CONTACT_PITCH, side * y, z))
    // Cada dedo de contato pegou uma dose diferente de uso.
    const v = 1 - wear * (0.03 + rng() * 0.1)
    mesh.setColorAt(i, color.setRGB(v, v * 0.995, v * 0.98))
  }
  return mesh
}

// ---------------------------------------------------------------------------
// Etiqueta de papel
// ---------------------------------------------------------------------------

const LABEL_THICKNESS = 0.00016

/**
 * Placa de papel com espessura real. A malha do topo e do fundo é deslocada
 * junto — a etiqueta se comporta como uma folha que empena, não como uma caixa:
 * ondulação suave da cola em toda a área e um canto descolado.
 */
function labelGeometry(spec: LabelSpec, seed: number): THREE.BufferGeometry {
  const { largura, profundidade, alturaLevantada } = spec
  const geometry = new THREE.BoxGeometry(largura, LABEL_THICKNESS, profundidade, 22, 1, 16)
  const position = geometry.getAttribute('position')
  const phase = createRng(seed)() * Math.PI * 2
  const radius = Math.min(largura, profundidade) * 0.55
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i)
    const z = position.getZ(i)
    // Ondulação da cola: amplitude de 25 µm, invisível de frente e evidente
    // em ângulo rasante — que é exatamente como papel colado se comporta.
    const wave = Math.sin(x * 190 + phase) * 0.000012 + Math.sin(z * 240 + phase * 1.7) * 0.000014
    const peel = 1 - smooth01(Math.hypot(x + largura / 2, z - profundidade / 2) / radius)
    position.setY(i, position.getY(i) + (wave + alturaLevantada * peel * peel))
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()

  // A BoxGeometry vem com 6 grupos (+X, −X, +Y, −Y, +Z, −Z) e o three emite uma
  // chamada de desenho por grupo. Reordenar os índices põe a face +Y (material 1)
  // primeiro e junta as outras cinco (material 0) num único grupo — 2 chamadas.
  const face = geometry.groups[2]!
  const index = geometry.index!
  const src = index.array
  const reordered = new (src.constructor as Uint16ArrayConstructor | Uint32ArrayConstructor)(src.length)
  reordered.set(src.subarray(face.start, face.start + face.count), 0)
  reordered.set(src.subarray(0, face.start), face.count)
  reordered.set(src.subarray(face.start + face.count), face.count + face.start)
  geometry.setIndex(new THREE.BufferAttribute(reordered, 1))
  geometry.clearGroups()
  geometry.addGroup(0, face.count, 1)
  geometry.addGroup(face.count, src.length - face.count, 0)
  return geometry
}

// ---------------------------------------------------------------------------
// Materiais
// ---------------------------------------------------------------------------

type CartridgeMaterials = Record<
  'shellTop' | 'shellBottom' | 'labelFace' | 'labelEdge' | 'pcb' | 'contacts',
  THREE.MeshPhysicalMaterial
>

async function buildMaterials(info: CartridgeInfo, lib: MaterialLibrary): Promise<CartridgeMaterials> {
  const prefix = `cartucho-${info.id}`

  // A casca sai do mesmo ABS da biblioteca (grão pebble, microarranhões, poeira),
  // só com outra cor e outra escala de tiling — assim o cartucho responde à luz
  // igual ao resto da máquina em vez de parecer vindo de outra cena.
  const abs = lib.caseGraphite()
  const shellTop = derive(abs, {
    name: `${prefix}-topo`,
    color: info.corSuperior,
    roughness: info.rugosidade,
    normalScale: new THREE.Vector2(0.22, 0.22),
  }, SHELL_TILING)
  const shellBottom = derive(abs, {
    name: `${prefix}-fundo`,
    color: info.corInferior,
    roughness: info.rugosidade + 0.06,
    normalScale: new THREE.Vector2(0.22, 0.22),
  }, SHELL_TILING)

  const art = renderLabelArtwork(info)
  const labelFace = new THREE.MeshPhysicalMaterial({
    name: `${prefix}-etiqueta`,
    ...(await paperMaps(art, hashString(`paper:${info.id}`))),
    map: texFromCanvas(art, true),
    normalScale: new THREE.Vector2(0.55, 0.55),
    // Papel: mais fosco que o ABS da casca e sem nenhum brilho especular duro.
    roughness: 0.72,
    ior: 1.45,
    specularIntensity: 0.62,
    sheen: 0.22,
    sheenRoughness: 0.9,
    sheenColor: 0xf2ece0,
    dithering: true,
  })
  const labelEdge = new THREE.MeshPhysicalMaterial({
    name: `${prefix}-etiqueta-corte`,
    // O corte da etiqueta mostra o miolo do papel, mais claro que a arte mas
    // encardido pela borda — nunca branco de folha nova.
    color: 0xd8d0be,
    roughness: 0.9,
    ior: 1.45,
    specularIntensity: 0.4,
    dithering: true,
  })

  const pcb = new THREE.MeshPhysicalMaterial({
    name: `${prefix}-placa`,
    color: 0x1c4d2c,
    roughness: 0.48,
    clearcoat: 0.35,
    clearcoatRoughness: 0.45,
    ior: 1.55,
    dithering: true,
  })
  // Ouro de contato: banho fino sobre níquel, um pouco mais áspero que ouro puro.
  const contacts = derive(lib.metal(0xc9a227, 0.3), { name: `${prefix}-contatos`, vertexColors: true }, 0.5)

  return { shellTop, shellBottom, labelFace, labelEdge, pcb, contacts }
}

// ---------------------------------------------------------------------------
// Montagem
// ---------------------------------------------------------------------------

/** Geometrias iguais nos dois cartuchos. */
type SharedGeometry = Record<'top' | 'bottom' | 'pcb' | 'contact', THREE.BufferGeometry>

const buildSharedGeometry = (): SharedGeometry => ({
  top: topShellWithRibsGeometry(),
  bottom: halfShellGeometry(-1),
  pcb: pcbGeometry(),
  contact: contactGeometry(),
})

async function buildCartridge(
  info: CartridgeInfo,
  lib: MaterialLibrary,
  shared: SharedGeometry,
): Promise<THREE.Group> {
  const { id, nome, slot, repouso, etiqueta } = info
  const { shellTop, shellBottom, labelFace, labelEdge, pcb, contacts } = await buildMaterials(info, lib)
  const group = new THREE.Group()
  group.name = `cartucho-${id}`
  // Deitado na mesa: o centro do plástico fica a meia espessura do tampo.
  group.position.set(repouso.x, T / 2, repouso.z)
  group.rotation.y = repouso.yaw

  const add = (
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material | THREE.Material[],
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  add('cartucho-casca-superior', shared.top, shellTop)
  add('cartucho-casca-inferior', shared.bottom, shellBottom)
  add('cartucho-placa', shared.pcb, pcb)
  group.add(buildContacts(shared.contact, contacts, info.desgasteContatos))
  const label = add('cartucho-etiqueta', labelGeometry(etiqueta, hashString(`label:${id}`)), [labelEdge, labelFace])
  // 15 µm de cola entre o papel e o ABS — evita faces coplanares sem abrir vão.
  label.position.set(etiqueta.deslocamentoX, T / 2 + LABEL_THICKNESS / 2 + 0.000015, etiqueta.deslocamentoZ)

  const data: InteractiveUserData & { readonly romId: string; readonly slot: 'A' | 'B' } = {
    partId: slot === 'A' ? 'cartridge-a' : 'cartridge-b',
    label: `${nome} — encaixe no slot ${slot}`,
    cursor: 'grab',
    romId: id,
    slot,
  }
  group.traverse((node) => Object.assign(node.userData, data))
  return group
}

/** Módulo de cena consumido pelo Engine. */
export const CartridgeModule: SceneModule = {
  name: 'Cartridge',

  async build({ materials }) {
    const root = new THREE.Group()
    root.name = 'cartuchos'
    let shared: SharedGeometry | null = null
    for (const info of CARTRIDGE_MANIFEST) {
      // Cada cartucho gera rótulo + papel + geometria: uma fatia por cartucho
      // mantém o boot em tarefas curtas (ver core/cooperative.ts).
      await yieldToMain()
      shared ??= buildSharedGeometry()
      root.add(await buildCartridge(info, materials, shared))
    }
    return root
  },
}
