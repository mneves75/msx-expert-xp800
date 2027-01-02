/**
 * Geradores procedurais de textura — Gradiente Expert XP-800.
 *
 * Tudo aqui é gerado em código (ruído + canvas 2D). Nenhum arquivo binário é
 * baixado, o que mantém o orçamento de assets abaixo de 3 MB gzipado (SPEC §10).
 *
 * Convenções obrigatórias:
 *  - Mapas de cor / decalque (`map`)    → `SRGBColorSpace`
 *  - Normal / rugosidade / AO           → `NoColorSpace` (lineares)
 *  - Todo PRNG é semeado: a saída é determinística entre execuções, e
 *    `tools/verify-textures.mjs` compara os bytes com uma linha de base.
 *
 * Os mapas de ruído são *tileáveis* (a treliça do ruído dá a volta), portanto
 * podem ser repetidos sem costura visível.
 */

import * as THREE from 'three'

import { breathe, eachRow } from '../core/cooperative'
import { clamp01, smooth01 } from '../core/util'

/** mulberry32 — rápido, determinístico, uniforme em [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** FNV-1a — deriva sementes estáveis a partir de rótulos de texto. */
export function hashString(text: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// ---------------------------------------------------------------------------
// Campos escalares (height fields em ponto flutuante)
// ---------------------------------------------------------------------------

interface Field {
  readonly w: number
  readonly h: number
  readonly data: Float32Array
}

export const makeField = (w: number, h = w): Field => ({ w, h, data: new Float32Array(w * h) })

/** Fill in seed order without the per-element mapper calls of TypedArray.from. */
export function randomGrid(side: number, rng: () => number): Float32Array {
  const grid = new Float32Array(side * side)
  for (let i = 0; i < grid.length; i++) grid[i] = rng()
  return grid
}

/** Ruído de valor tileável, somado ao campo com amplitude `amp`. */
export async function addValueNoise({ w, h, data }: Field, freq: number, amp: number, rng: () => number): Promise<void> {
  const lattice = randomGrid(freq, rng)
  const column = new Uint32Array(w)
  const weight = new Float64Array(w)
  for (let x = 0; x < w; x++) {
    const fx = (x / w) * freq
    column[x] = Math.floor(fx)
    weight[x] = smooth01(fx - column[x]!)
  }
  // Adjacent scanlines share the same two interpolated grid rows. Keep them
  // in double precision until the final write to the field.
  const top = new Float64Array(w)
  const bottom = new Float64Array(w)
  let previous = -1
  const interpolate = (out: Float64Array, offset: number): void => {
    for (let x = 0; x < w; x++) {
      const x0 = column[x]!
      const x1 = x0 + 1 === freq ? 0 : x0 + 1
      const a = lattice[offset + x0]!
      out[x] = a + (lattice[offset + x1]! - a) * weight[x]!
    }
  }
  await eachRow(h, (y) => {
    const fy = (y / h) * freq
    const y0 = Math.floor(fy)
    if (previous !== y0) {
      interpolate(top, y0 * freq)
      interpolate(bottom, ((y0 + 1) % freq) * freq)
      previous = y0
    }
    const ty = smooth01(fy - y0)
    const row = y * w
    for (let x = 0; x < w; x++) {
      const a = top[x]!
      data[row + x]! += (a + (bottom[x]! - a) * ty) * amp
    }
  })
}

/** fBm tileável, normalizado para ~[0, 1]. */
async function fbmField(w: number, h: number, baseFreq: number, octaves: number, gain: number, rng: () => number): Promise<Field> {
  const f = makeField(w, h)
  let amp = 1
  let total = 0
  for (let octave = 0; octave < octaves; octave++) {
    await addValueNoise(f, baseFreq << octave, amp, rng)
    total += amp
    amp *= gain
  }
  const k = 1 / total
  for (let i = 0; i < f.data.length; i++) f.data[i]! *= k
  return f
}

/**
 * Worley/celular tileável (distância F1 normalizada). Base do orange-peel:
 * células irregulares, não um padrão regular.
 */
async function worleyField(size: number, cells: number, rng: () => number): Promise<Field> {
  // Tile the one-cell border once. Each pixel can now read three contiguous
  // triples without wrapping nine indices and distances in the inner loop.
  const stride = cells + 2
  const px = new Float64Array(stride * stride)
  const py = new Float64Array(stride * stride)
  for (let y = 1; y <= cells; y++) {
    for (let x = 1; x <= cells; x++) {
      const i = y * stride + x
      px[i] = Math.fround((x - 0.5 + (rng() - 0.5)) / cells)
      py[i] = Math.fround((y - 0.5 + (rng() - 0.5)) / cells)
    }
  }
  for (let y = 0; y < stride; y++) {
    for (let x = 0; x < stride; x++) {
      const dx = x === 0 ? -1 : x > cells ? 1 : 0
      const dy = y === 0 ? -1 : y > cells ? 1 : 0
      if (!dx && !dy) continue
      const i = y * stride + x
      const source = i - (dy * stride + dx) * cells
      px[i] = px[source]! + dx
      py[i] = py[source]! + dy
    }
  }

  const f = makeField(size)
  const norm = cells / 1.15 // aproxima a distância máxima esperada
  const cellOfX = new Uint32Array(size)
  for (let x = 0; x < size; x++) cellOfX[x] = Math.floor(((x + 0.5) / size) * cells)
  const dy2_0 = new Float64Array(stride)
  const dy2_1 = new Float64Array(stride)
  const dy2_2 = new Float64Array(stride)
  const out = f.data
  await eachRow(size, (y) => {
    const v = (y + 0.5) / size
    const cy = Math.floor(v * cells)
    const r0 = cy * stride
    const r1 = r0 + stride
    const r2 = r1 + stride
    for (let k = 0; k < stride; k++) {
      const d0 = py[r0 + k]! - v
      const d1 = py[r1 + k]! - v
      const d2 = py[r2 + k]! - v
      dy2_0[k] = d0 * d0
      dy2_1[k] = d1 * d1
      dy2_2[k] = d2 * d2
    }
    const rowOff = y * size
    let x = 0
    while (x < size) {
      const cx = cellOfX[x]!
      const p00 = px[r0 + cx]!
      const p01 = px[r0 + cx + 1]!
      const p02 = px[r0 + cx + 2]!
      const p10 = px[r1 + cx]!
      const p11 = px[r1 + cx + 1]!
      const p12 = px[r1 + cx + 2]!
      const p20 = px[r2 + cx]!
      const p21 = px[r2 + cx + 1]!
      const p22 = px[r2 + cx + 2]!
      const q00 = dy2_0[cx]!
      const q01 = dy2_0[cx + 1]!
      const q02 = dy2_0[cx + 2]!
      const q10 = dy2_1[cx]!
      const q11 = dy2_1[cx + 1]!
      const q12 = dy2_1[cx + 2]!
      const q20 = dy2_2[cx]!
      const q21 = dy2_2[cx + 1]!
      const q22 = dy2_2[cx + 2]!
      while (x < size && cellOfX[x] === cx) {
        const u = (x + 0.5) / size
        let dx = p00 - u
        let best = dx * dx + q00
        dx = p01 - u
        let d2 = dx * dx + q01
        if (d2 < best) best = d2
        dx = p02 - u
        d2 = dx * dx + q02
        if (d2 < best) best = d2
        dx = p10 - u
        d2 = dx * dx + q10
        if (d2 < best) best = d2
        dx = p11 - u
        d2 = dx * dx + q11
        if (d2 < best) best = d2
        dx = p12 - u
        d2 = dx * dx + q12
        if (d2 < best) best = d2
        dx = p20 - u
        d2 = dx * dx + q20
        if (d2 < best) best = d2
        dx = p21 - u
        d2 = dx * dx + q21
        if (d2 < best) best = d2
        dx = p22 - u
        d2 = dx * dx + q22
        if (d2 < best) best = d2
        out[rowOff + x] = clamp01(Math.sqrt(best) * norm)
        x++
      }
    }
  })
  return f
}

function normalize01({ data }: Field): void {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  const span = hi - lo
  for (let i = 0; i < data.length; i++) data[i] = (data[i]! - lo) / span
}

/** Desfoque box separável com wrap — suaviza o campo antes do Sobel. */
async function blurField({ w, h, data }: Field, activeRow?: Uint8Array): Promise<void> {
  const tmp = new Float32Array(data.length)
  const lastX = w - 1
  await eachRow(h, (y) => {
    if (activeRow !== undefined && activeRow[y] === 0) return
    const row = y * w
    tmp[row] = (data[row + lastX]! + data[row]! + data[row + 1]!) / 3
    for (let x = 1; x < lastX; x++) {
      tmp[row + x] = (data[row + x - 1]! + data[row + x]! + data[row + x + 1]!) / 3
    }
    tmp[row + lastX] = (data[row + lastX - 1]! + data[row + lastX]! + data[row]!) / 3
  })
  await eachRow(h, (y) => {
    const yUp = (y + h - 1) % h
    const yDown = (y + 1) % h
    if (activeRow !== undefined && activeRow[yUp] === 0 && activeRow[y] === 0 && activeRow[yDown] === 0) return
    const above = yUp * w
    const below = yDown * w
    const row = y * w
    for (let x = 0; x < w; x++) {
      data[row + x] = (tmp[above + x]! + tmp[row + x]! + tmp[below + x]!) / 3
    }
  })
}

// ---------------------------------------------------------------------------
// Emissores de textura
// ---------------------------------------------------------------------------

let anisotropy = 1

export function setAnisotropy(value: number): void {
  anisotropy = value
}

/** Cópia com outra densidade de ladrilho. Divide a imagem com a original, também na GPU. */
export function retile<T extends THREE.Texture>(texture: T, u: number, v = u): T {
  const copy = texture.clone()
  copy.repeat.set(u, v)
  return copy
}

function finish<T extends THREE.Texture>(texture: T, wrap: THREE.Wrapping): T {
  texture.wrapS = texture.wrapT = wrap
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = anisotropy
  texture.needsUpdate = true
  return texture
}

/**
 * Decalques não repetem e saem de cabeça para baixo: `DataTexture` usa flipY=false, e o
 * `CanvasTexture` que leva a arte usa flipY=true.
 */
export function dataTexture(rgba: Uint8Array, { w, h }: Field, decal = false): THREE.DataTexture {
  return finish(new THREE.DataTexture(rgba, w, h), decal ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping)
}

/** Height field → normal map tangente (convenção OpenGL, +Y para cima). */
async function normalTexture(f: Field, strength: number, decal = false, activeRow?: Uint8Array): Promise<THREE.DataTexture> {
  const { w, h, data } = f
  const rgba = new Uint8Array(w * h * 4)
  if (activeRow !== undefined) {
    // Pre-fill flat tangent normal (128, 128, 255, 255) endian-safely so empty decal rows skip Sobel.
    rgba[0] = 128
    rgba[1] = 128
    rgba[2] = 255
    rgba[3] = 255
    const view = new Uint32Array(rgba.buffer)
    view.fill(view[0]!)
  }
  const halfStrength = 0.5 * strength
  const lastX = w - 1
  await eachRow(h, (y) => {
    const yUp = (y - 1 + h) % h
    const yDown = (y + 1) % h
    if (activeRow !== undefined && activeRow[yUp] === 0 && activeRow[y] === 0 && activeRow[yDown] === 0) return
    const up = yUp * w
    const down = yDown * w
    const row = y * w
    const outRow = (decal ? h - 1 - y : y) * w
    for (let x = 0; x < w; x++) {
      const left = x === 0 ? lastX : x - 1
      const right = x === lastX ? 0 : x + 1
      const dxRaw = data[row + right]! - data[row + left]!
      const dyRaw = data[down + x]! - data[up + x]!
      const o = (outRow + x) * 4
      if (dxRaw === 0 && dyRaw === 0) {
        rgba[o] = 128
        rgba[o + 1] = 128
        rgba[o + 2] = 255
        rgba[o + 3] = 255
        continue
      }
      const dx = dxRaw * halfStrength
      const dy = dyRaw * halfStrength
      // N = normalize(-dh/du, -dh/dv, 1); v cresce para cima, linha cresce para baixo.
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1)
      rgba[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255)
      rgba[o + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255)
      rgba[o + 2] = Math.round((inv * 0.5 + 0.5) * 255)
      rgba[o + 3] = 255
    }
  })
  return dataTexture(rgba, f, decal)
}

/** Campo escalar → textura cinza (R=G=B=valor). Serve para rugosidade e AO. */
async function grayTexture(f: Field, decal = false): Promise<THREE.DataTexture> {
  const { w, h, data } = f
  const rgba = new Uint8Array(w * h * 4)
  await eachRow(h, (y) => {
    const row = y * w
    const outRow = (decal ? h - 1 - y : y) * w
    for (let x = 0; x < w; x++) {
      const o = (outRow + x) * 4
      rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.round(clamp01(data[row + x]!) * 255)
      rgba[o + 3] = 255
    }
  })
  return dataTexture(rgba, f, decal)
}

function createCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! }
}

// ---------------------------------------------------------------------------
// Superfícies dos plásticos
// ---------------------------------------------------------------------------

/** Lado dos mapas de plástico e metal, em texels. */
const SIZE = 1024

/**
 * Grão de pele-de-laranja (ABS injetado, anos 80): duas camadas Worley em escalas diferentes
 * (células irregulares) + fBm fino, para que o padrão nunca leia como regular.
 */
async function pebbleField(): Promise<Field> {
  const rng = createRng(0x91f2a7)
  const coarse = await worleyField(SIZE, 57, rng)
  const fine = await worleyField(SIZE, 93, rng)
  const micro = await fbmField(SIZE, SIZE, 24, 4, 0.5, rng)
  const f = makeField(SIZE)
  await eachRow(SIZE, (y) => {
    for (let i = y * SIZE; i < (y + 1) * SIZE; i++) {
      // smoothstep nas células achata os topos e arredonda os vales → casca de laranja
      f.data[i] = 0.52 * smooth01(coarse.data[i]!) + 0.3 * smooth01(fine.data[i]!) + 0.18 * micro.data[i]!
    }
  })
  await blurField(f)
  normalize01(f)
  return f
}

/** Campo de arranhões (0 = intacto, 1 = sulco). Desenhado com wrap nos 8 vizinhos. */
async function scratchField(density: number): Promise<Field> {
  const { canvas, ctx } = createCanvas(SIZE, SIZE)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, SIZE, SIZE)
  ctx.lineCap = 'round'
  const rng = createRng(0x7d31c9)

  const stroke = (x: number, y: number, angle: number, length: number, width: number, alpha: number): void => {
    ctx.lineWidth = width
    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`
    const dx = Math.cos(angle) * length
    const dy = Math.sin(angle) * length
    // leve arco: um arranhão real quase nunca é perfeitamente reto
    const bow = (rng() - 0.5) * length * 0.06
    const cpx = x + dx * 0.5 - dy * 0.06 + bow
    const cpy = y + dy * 0.5 + dx * 0.06 + bow
    const ex = x + dx
    const ey = y + dy
    const margin = width + 4
    for (const ox of [-SIZE, 0, SIZE]) {
      if (Math.max(x, cpx, ex) + margin + ox < 0 || Math.min(x, cpx, ex) - margin + ox > SIZE) continue
      for (const oy of [-SIZE, 0, SIZE]) {
        if (Math.max(y, cpy, ey) + margin + oy < 0 || Math.min(y, cpy, ey) - margin + oy > SIZE) continue
        ctx.beginPath()
        ctx.moveTo(x + ox, y + oy)
        ctx.quadraticCurveTo(cpx + ox, cpy + oy, ex + ox, ey + oy)
        ctx.stroke()
      }
    }
  }

  // Banda direcional dominante (sentido do pano de limpeza) + rebeldes.
  for (let i = Math.round(520 * density); i > 0; i--) {
    if (i % 32 === 0) await breathe()
    const angle = rng() < 0.14 ? rng() * Math.PI : (rng() - 0.5) * 0.34
    const t = rng()
    stroke(rng() * SIZE, rng() * SIZE, angle, SIZE * (0.015 + t * t * t * 0.42), 0.5 + rng() * 1.1, 0.05 + rng() * 0.26)
  }
  // Poucos riscos profundos, bem visíveis em ângulo rasante.
  for (let i = Math.round(9 * density); i > 0; i--) {
    stroke(rng() * SIZE, rng() * SIZE, (rng() - 0.5) * 0.5, SIZE * (0.18 + rng() * 0.5), 0.9 + rng() * 1.4, 0.45 + rng() * 0.4)
  }

  const { data } = ctx.getImageData(0, 0, SIZE, SIZE)
  const f = makeField(SIZE)
  for (let i = 0; i < f.data.length; i++) f.data[i] = data[i * 4]! / 255
  // Devolve a memória já: o Safari limita a soma dos canvas vivos.
  canvas.width = canvas.height = 0
  return f
}

/** Poeira assentada: manchas macias em escala grande + salpico fino. */
async function dustField(size: number, seed: number, exponent: number): Promise<Field> {
  const rng = createRng(seed)
  const clouds = await fbmField(size, size, 4, 5, 0.55, rng)
  const speck = await worleyField(size, size / 8, rng)
  const f = makeField(size)
  await eachRow(size, (y) => {
    for (let i = y * size; i < (y + 1) * size; i++) {
      const c = clouds.data[i]!
      // grãozinhos: só o núcleo das células vira partícula
      const g = 1 - smooth01(speck.data[i]! * 1.6)
      f.data[i] = clamp01(Math.pow(c, exponent) * 0.82 + g * 0.28 * c)
    }
  })
  normalize01(f)
  return f
}

/** Variação larga da rugosidade. */
async function blotchField(): Promise<Field> {
  const rng = createRng(0x2c5be1)
  const blotch = await fbmField(SIZE, SIZE, 3, 4, 0.5, rng)
  const mid = await fbmField(SIZE, SIZE, 11, 3, 0.5, rng)
  const f = makeField(SIZE)
  await eachRow(SIZE, (y) => {
    for (let i = y * SIZE; i < (y + 1) * SIZE; i++) f.data[i] = Math.pow(0.72 * blotch.data[i]! + 0.28 * mid.data[i]!, 1.35)
  })
  normalize01(f)
  return f
}

/** Os mapas de um plástico, prontos para um `MeshPhysicalMaterial`. */
export interface SurfaceMaps {
  readonly normalMap: THREE.DataTexture
  /** O three lê a rugosidade no canal G e a oclusão no R: uma imagem só serve às duas. */
  readonly roughnessMap: THREE.DataTexture
  readonly aoMap: THREE.DataTexture
}

export interface SurfaceSpec {
  /** Multiplicador do relevo do grão. */
  readonly grain: number
  /** 0..1 — quantidade de microarranhões. */
  readonly scratches: number
  /** 0..1 — quanta poeira/sujeira entra na rugosidade e na oclusão. */
  readonly dust: number
  /** Menor multiplicador da rugosidade. O maior é 1. */
  readonly smoothest: number
}

/** Quantiza um valor de 0 a 1 como os campos `Float32Array` das outras texturas. */
const toByte = (value: number): number => Math.round(clamp01(Math.fround(value)) * 255)

/**
 * Compõe grão + arranhões + poeira nos mapas de cada plástico. Compor os campos
 * *antes* do Sobel evita empilhar samplers e mantém o custo de GPU baixo,
 * além de dar um normal fisicamente coerente (um único height field).
 */
export async function surfaceMaps<K extends string>(specs: Record<K, SurfaceSpec>): Promise<Record<K, SurfaceMaps>> {
  const pebble = await pebbleField()
  const dirt = await dustField(SIZE, DUST_SEED, 1.7)
  const blotch = await blotchField()
  // Segunda oitava, ~5× mais fina que o grão pebble e **exclusiva da rugosidade**. Na escala de
  // tiling usada pelo gabinete (um tile a cada 10 mm) ela fica em torno de 0.03 mm: sub-pixel em
  // qualquer enquadramento realista, portanto entra como quebra de brilho e nunca como normal — é
  // isso que dá o lustro macio e desigual do ABS real, sem aliasing especular. 9 px por célula é
  // o piso: abaixo disso a grade de amostragem quantiza a distância Worley e o padrão deixa de
  // ser celular para virar uma treliça de losangos visível.
  const micro = await worleyField(SIZE, 114, createRng(0x2c5be1 ^ 0x5a5a5a))

  const maps: Partial<Record<K, SurfaceMaps>> = {}
  for (const name in specs) {
    const { grain, scratches, dust, smoothest } = specs[name]
    const scratch = await scratchField(scratches)
    const height = makeField(SIZE)
    const response = new Uint8Array(SIZE * SIZE * 4)
    await eachRow(SIZE, (y) => {
      for (let i = y * SIZE; i < (y + 1) * SIZE; i++) {
        const s = scratch.data[i]!
        const d = dirt.data[i]! * dust
        height.data[i] = pebble.data[i]! * grain - s * 0.14
        // Base manchada, sulco polido (cai), poeira fosca (sobe) — depois recortada
        // na faixa multiplicativa para que o pico continue igual ao do material.
        const base = smoothest + (1 - smoothest) * blotch.data[i]!
        const fine = 0.94 + 0.06 * micro.data[i]!
        response[i * 4] = toByte(1 - d * 0.22)
        response[i * 4 + 1] = toByte(base * fine * (1 - s * 0.42) * (1 + d * 0.14))
      }
    })
    const responseMap = dataTexture(response, height)
    maps[name] = { normalMap: await normalTexture(height, 6.5), roughnessMap: responseMap, aoMap: responseMap }
  }
  return maps as Record<K, SurfaceMaps>
}

/** Arranhões finos e direcionais para o metal. O sulco é raso e polido: a rugosidade cai nele. */
export async function scratchMaps(): Promise<Pick<SurfaceMaps, 'normalMap' | 'roughnessMap'>> {
  const { data } = await scratchField(0.7)
  const height = makeField(SIZE)
  const rough = makeField(SIZE)
  for (let i = 0; i < data.length; i++) {
    height.data[i] = -data[i]!
    rough.data[i] = 1 - data[i]! * 0.45
  }
  return { normalMap: await normalTexture(height, 1.6), roughnessMap: await grayTexture(rough) }
}

const DUST_SEED = 0x4ab6f3

export interface DustOptions {
  /** Concentração das manchas, 0..1. */
  readonly coverage: number
  /** Valor onde não há poeira. Onde ela é mais densa o valor é 1. */
  readonly clean: number
  readonly seed: number
}

export async function dustMap({ coverage, clean, seed }: DustOptions): Promise<THREE.DataTexture> {
  const f = await dustField(512, seed, 2.1 - coverage)
  await blurField(f)
  for (let i = 0; i < f.data.length; i++) f.data[i] = clean + (1 - clean) * f.data[i]!
  return grayTexture(f)
}

// ---------------------------------------------------------------------------
// Decalques (silkscreen e legendas de tecla)
// ---------------------------------------------------------------------------

/**
 * Conjunto de mapas de um decalque. A arte fica em `map` (com alfa), e a tinta
 * é levemente *saliente* (`normalMap`). A redução de rugosidade da tinta entra
 * como escalar no material do decalque (onde `map.a == 0` a malha já é transparente).
 */
export interface DecalMaps {
  readonly map: THREE.CanvasTexture
  readonly normalMap: THREE.DataTexture
}

/** Coordenadas em px do canvas, origem no canto superior esquerdo. */
export type DecalDraw = (ctx: CanvasRenderingContext2D, width: number, height: number) => void

export interface DecalOptions {
  readonly width: number
  readonly height: number
  /** Cor da tinta. Serigrafia branca real nunca é branco puro. */
  readonly ink: string
  /** Força do relevo da tinta no normal map. */
  readonly relief: number
  /** 0 = impressão perfeita, 1 = muito gasta/falhada. */
  readonly wear: number
  readonly seed?: number
}

/** Renderiza a arte de serigrafia. `draw` recebe um contexto já com a cor da tinta. */
export async function silkscreenDecal(
  draw: DecalDraw,
  { width: w, height: h, ink, relief, wear, seed = 0x1e9d44 }: DecalOptions,
): Promise<DecalMaps> {
  const { canvas, ctx } = createCanvas(w, h)
  ctx.fillStyle = ctx.strokeStyle = ink
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.textAlign = 'left'
  draw(ctx, w, h)
  await breathe()

  const image = ctx.getImageData(0, 0, w, h)
  // Tileable 256×256 wear grain preserves the exact ~12/6/3 px pinhole wavelengths
  // without allocating multi-million-element lattices for pixels whose alpha is 0.
  const tileSide = 256
  const grain = await fbmField(tileSide, tileSide, Math.max(8, Math.round(tileSide / 12)), 3, 0.55, createRng(seed))
  normalize01(grain)
  const grainData = grain.data

  const height = makeField(w, h)
  const hData = height.data
  const activeRow = new Uint8Array(h)
  const imgData = image.data
  const wearScale = wear * 1.6

  for (let y = 0; y < h; y++) {
    const row = y * w
    const gy = (y & 255) << 8
    let rowHasInk = 0
    for (let x = 0; x < w; x++) {
      const i = row + x
      const rawAlpha = imgData[i * 4 + 3]!
      if (rawAlpha === 0) continue
      // Falhas do tampo de impressão: bordas comem primeiro, com micro-furos.
      const n = 1 - grainData[gy | (x & 255)]!
      const alpha = Math.round(rawAlpha * clamp01(1 - wearScale * n * n))
      imgData[i * 4 + 3] = alpha
      if (alpha === 0) continue
      rowHasInk = 1
      hData[i] = alpha / 255
    }
    activeRow[y] = rowHasInk
  }
  ctx.putImageData(image, 0, 0)

  let normalActive = activeRow
  if (Math.min(w, h) >= 512) {
    await blurField(height, activeRow)
    // Vertical blur expands active rows by ±1.
    const expanded = new Uint8Array(h)
    for (let y = 0; y < h; y++) {
      if (activeRow[y] === 0) continue
      expanded[(y + h - 1) % h] = 1
      expanded[y] = 1
      expanded[(y + 1) % h] = 1
    }
    normalActive = expanded
  }

  const map = finish(new THREE.CanvasTexture(canvas), THREE.ClampToEdgeWrapping)
  map.colorSpace = THREE.SRGBColorSpace
  return {
    map,
    normalMap: await normalTexture(height, relief, true, normalActive),
  }
}
