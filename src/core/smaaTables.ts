/**
 * Procedural SMAA 1x lookup textures (AreaTex 160x560, SearchTex 64x16).
 *
 * Implements the analytical orthogonal and sampling diagonal area formulas
 * and last-step search length table from Jorge Jimenez et al.'s SMAA
 * reference scripts (MIT license). Only subsample 0 (rows 0..79) plus the
 * subsample 1 guard band (rows 80..95) are populated; rows 96..559 stay zero,
 * because the shader of SMAA 1x has no other subsample to read.
 */

export const AREA_WIDTH = 160
export const AREA_HEIGHT = 560
const ORTHO_SIZE = 16
const DIAG_SIZE = 20
const DIAG_SAMPLES = 30
const SMOOTH_MAX_DISTANCE = 32

const EDGES_ORTHO: readonly (readonly [number, number])[] = [
  [0, 0], [3, 0], [0, 3], [3, 3], [1, 0], [4, 0], [1, 3], [4, 3],
  [0, 1], [3, 1], [0, 4], [3, 4], [1, 1], [4, 1], [1, 4], [4, 4],
]

const EDGES_DIAG: readonly (readonly [number, number])[] = [
  [0, 0], [1, 0], [0, 2], [1, 2], [2, 0], [3, 0], [2, 2], [3, 2],
  [0, 1], [1, 1], [0, 3], [1, 3], [2, 1], [3, 1], [2, 3], [3, 3],
]

function orthoSeg(
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  x: number,
): readonly [number, number] {
  const dx = p2x - p1x
  const dy = p2y - p1y
  const x1 = x
  const x2 = x + 1
  const y1 = p1y + (dy * (x1 - p1x)) / dx
  const y2 = p1y + (dy * (x2 - p1x)) / dx
  const inside = (x1 >= p1x && x1 < p2x) || (x2 > p1x && x2 <= p2x)
  if (!inside) return [0, 0]
  if ((y1 >= 0 && y2 >= 0) || (y1 <= 0 && y2 <= 0) || Math.abs(y1) < 1e-4 || Math.abs(y2) < 1e-4) {
    const a = (y1 + y2) * 0.5
    return a < 0 ? [Math.abs(a), 0] : [0, Math.abs(a)]
  }
  const cx = (-p1y * dx) / dy + p1x
  const frac = cx - Math.floor(cx)
  const a1 = cx > p1x ? (y1 * frac) * 0.5 : 0
  const a2 = cx < p2x ? (y2 * (1 - frac)) * 0.5 : 0
  const dominant = Math.abs(a1) > Math.abs(a2) ? a1 : -a2
  return dominant < 0 ? [Math.abs(a1), Math.abs(a2)] : [Math.abs(a2), Math.abs(a1)]
}

function smoothArea(
  d: number,
  a1: readonly [number, number],
  a2: readonly [number, number],
): readonly [number, number] {
  const p = Math.min(Math.max(d / SMOOTH_MAX_DISTANCE, 0), 1)
  const b1x = Math.sqrt(a1[0] * 2) * 0.5
  const b1y = Math.sqrt(a1[1] * 2) * 0.5
  const b2x = Math.sqrt(a2[0] * 2) * 0.5
  const b2y = Math.sqrt(a2[1] * 2) * 0.5
  return [
    (b1x + (a1[0] - b1x) * p) + (b2x + (a2[0] - b2x) * p),
    (b1y + (a1[1] - b1y) * p) + (b2y + (a2[1] - b2y) * p),
  ]
}

function areaOrtho(
  pattern: number,
  left: number,
  right: number,
  offset: number,
): readonly [number, number] {
  const d = left + right + 1
  const half = d * 0.5
  const o1 = 0.5 + offset
  const o2 = o1 - 1
  const hasOffset = Math.abs(offset) > 0
  switch (pattern) {
    case 1: return left <= right ? orthoSeg(0, o2, half, 0, left) : [0, 0]
    case 2: return left >= right ? orthoSeg(half, 0, d, o2, left) : [0, 0]
    case 3: return smoothArea(d, orthoSeg(0, o2, half, 0, left), orthoSeg(half, 0, d, o2, left))
    case 4: return left <= right ? orthoSeg(0, o1, half, 0, left) : [0, 0]
    case 6: {
      const full = orthoSeg(0, o1, d, o2, left)
      if (!hasOffset) return full
      const a = orthoSeg(0, o1, half, 0, left)
      const b = orthoSeg(half, 0, d, o2, left)
      return [(full[0] + a[0] + b[0]) * 0.5, (full[1] + a[1] + b[1]) * 0.5]
    }
    case 7:
    case 14:
      return orthoSeg(0, o1, d, o2, left)
    case 8: return left >= right ? orthoSeg(half, 0, d, o1, left) : [0, 0]
    case 9: {
      const full = orthoSeg(0, o2, d, o1, left)
      if (!hasOffset) return full
      const a = orthoSeg(0, o2, half, 0, left)
      const b = orthoSeg(half, 0, d, o1, left)
      return [(full[0] + a[0] + b[0]) * 0.5, (full[1] + a[1] + b[1]) * 0.5]
    }
    case 11:
    case 13:
      return orthoSeg(0, o2, d, o1, left)
    case 12: return smoothArea(d, orthoSeg(0, o1, half, 0, left), orthoSeg(half, 0, d, o1, left))
    default: return [0, 0]
  }
}

function diagPixelCoverage(
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  px: number,
  py: number,
): number {
  if (p1x === p2x && p1y === p2y) return 1
  const xm = (p1x + p2x) * 0.5
  const ym = (p1y + p2y) * 0.5
  const a = p2y - p1y
  const b = p1x - p2x

  // Linear half-plane over [px, px+1] × [py, py+1]: check the two extremal corners first.
  const fMin = a * (px + (a < 0 ? 1 : 0) - xm) + b * (py + (b < 0 ? 1 : 0) - ym)
  if (fMin > 0) return 1
  const fMax = a * (px + (a > 0 ? 1 : 0) - xm) + b * (py + (b > 0 ? 1 : 0) - ym)
  if (fMax <= 0) return 0

  const inv = 1 / (DIAG_SAMPLES - 1)
  const last = DIAG_SAMPLES - 1
  const invB = b === 0 ? 0 : -1 / (b * inv)
  let hits = 0
  for (let x = 0; x < DIAG_SAMPLES; x++) {
    const ax = a * (px + x * inv - xm)
    if (b === 0) {
      if (ax > 0) hits += DIAG_SAMPLES
      continue
    }
    const v0 = ax + b * (py - ym)
    const v1 = ax + b * (py + last * inv - ym)
    if (b < 0) {
      if (v0 <= 0) continue
      if (v1 > 0) {
        hits += DIAG_SAMPLES
        continue
      }
      let k = Math.min(last, Math.max(0, Math.floor(v0 * invB)))
      while (k >= 0 && !(ax + b * (py + k * inv - ym) > 0)) k--
      while (k < last && ax + b * (py + (k + 1) * inv - ym) > 0) k++
      hits += k + 1
    } else {
      if (v1 <= 0) continue
      if (v0 > 0) {
        hits += DIAG_SAMPLES
        continue
      }
      let k = Math.min(last, Math.max(0, Math.ceil(v0 * invB)))
      while (k > 0 && ax + b * (py + (k - 1) * inv - ym) > 0) k--
      while (k <= last && !(ax + b * (py + k * inv - ym) > 0)) k++
      hits += DIAG_SAMPLES - k
    }
  }
  return hits / (DIAG_SAMPLES * DIAG_SAMPLES)
}

function diagPair(
  pattern: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  left: number,
  ox: number,
  oy: number,
): readonly [number, number] {
  const edge = EDGES_DIAG[pattern]!
  const ax = p1x + (edge[0] > 0 ? ox : 0)
  const ay = p1y + (edge[0] > 0 ? oy : 0)
  const bx = p2x + (edge[1] > 0 ? ox : 0)
  const by = p2y + (edge[1] > 0 ? oy : 0)
  return [
    1 - diagPixelCoverage(ax, ay, bx, by, 1 + left, left),
    diagPixelCoverage(ax, ay, bx, by, 1 + left, 1 + left),
  ]
}

const DIAG_CASES: readonly (readonly [number, number, number, number])[] = [
  [1, 1, 1, 1], // 0: (1,1)->(1,1) + (1,0)->(1,0)
  [1, 0, 1, 0], // 1
  [1, 0, 0, 0], // 2
  [0, 0, 1, 0], // 3
  [1, 1, 0, 0], // 4
  [1, 1, 1, 0], // 5
  [1, 0, 1, 1], // 6
  [0, 0, 1, 1], // 7
]

// Compact index pairs into DIAG_CASES for each of the 16 diagonal patterns.
const DIAG_PATTERNS: readonly (readonly [number, number])[] = [
  [0, 1], [2, 1], [3, 1], [1, 1],
  [4, 5], [4, 1], [5, 5], [5, 1],
  [7, 6], [6, 6], [7, 1], [6, 1],
  [0, 0], [0, 6], [0, 5], [0, 1],
]

function areaDiag(
  pattern: number,
  left: number,
  right: number,
  ox: number,
  oy: number,
): readonly [number, number] {
  const d = left + right + 1
  const [i1, i2] = DIAG_PATTERNS[pattern]!
  const c1 = DIAG_CASES[i1]!
  const a1 = diagPair(pattern, c1[0], c1[1], c1[2] + d, c1[3] + d, left, ox, oy)
  if (i1 === i2) return a1
  const c2 = DIAG_CASES[i2]!
  const a2 = diagPair(pattern, c2[0], c2[1], c2[2] + d, c2[3] + d, left, ox, oy)
  return [(a1[0] + a2[0]) * 0.5, (a1[1] + a2[1]) * 0.5]
}

export function buildSmaaAreaData(): Uint8Array {
  const data = new Uint8Array(AREA_WIDTH * AREA_HEIGHT * 4)
  // Fill only rows 0..95 (subsample 0 + guard band from subsample 1).
  for (let i = 3; i < 96 * AREA_WIDTH * 4; i += 4) data[i] = 255
  const writePixel = (x: number, y: number, r: number, g: number): void => {
    if (y >= 96) return
    const i = (y * AREA_WIDTH + x) * 4
    data[i] = Math.round(255 * r)
    data[i + 1] = Math.round(255 * g)
  }

  for (let sub = 0; sub < 2; sub++) {
    const orthoOffset = sub === 0 ? 0 : -0.25
    const baseY = sub * 5 * ORTHO_SIZE
    for (let pattern = 0; pattern < 16; pattern++) {
      const slot = EDGES_ORTHO[pattern]!
      const sx = slot[0] * ORTHO_SIZE
      const sy = baseY + slot[1] * ORTHO_SIZE
      if (sy >= 96) continue
      for (let right = 0; right < ORTHO_SIZE; right++) {
        for (let left = 0; left < ORTHO_SIZE; left++) {
          const [r, g] = areaOrtho(pattern, left * left, right * right, orthoOffset)
          writePixel(sx + left, sy + right, r, g)
        }
      }
    }

    const ox = sub === 0 ? 0 : 0.25
    const oy = sub === 0 ? 0 : -0.25
    const diagBaseY = sub * 4 * DIAG_SIZE
    if (sub === 0) {
      // With zero subsample offset every pattern indexes the same 8 diagonal basis cases.
      const caseR = new Float64Array(8)
      const caseG = new Float64Array(8)
      for (let right = 0; right < DIAG_SIZE; right++) {
        for (let left = 0; left < DIAG_SIZE; left++) {
          const d = left + right + 1
          for (let ci = 0; ci < 8; ci++) {
            const c = DIAG_CASES[ci]!
            caseR[ci] = 1 - diagPixelCoverage(c[0], c[1], c[2] + d, c[3] + d, 1 + left, left)
            caseG[ci] = diagPixelCoverage(c[0], c[1], c[2] + d, c[3] + d, 1 + left, 1 + left)
          }
          for (let pattern = 0; pattern < 16; pattern++) {
            const slot = EDGES_DIAG[pattern]!
            const [i1, i2] = DIAG_PATTERNS[pattern]!
            const r = i1 === i2 ? caseR[i1]! : (caseR[i1]! + caseR[i2]!) * 0.5
            const g = i1 === i2 ? caseG[i1]! : (caseG[i1]! + caseG[i2]!) * 0.5
            writePixel(80 + slot[0] * DIAG_SIZE + left, diagBaseY + slot[1] * DIAG_SIZE + right, r, g)
          }
        }
      }
    } else {
      for (let pattern = 0; pattern < 16; pattern++) {
        const slot = EDGES_DIAG[pattern]!
        const sx = 80 + slot[0] * DIAG_SIZE
        const sy = diagBaseY + slot[1] * DIAG_SIZE
        if (sy >= 96) continue
        const maxRight = Math.min(DIAG_SIZE, 96 - sy)
        for (let right = 0; right < maxRight; right++) {
          for (let left = 0; left < DIAG_SIZE; left++) {
            const [r, g] = areaDiag(pattern, left, right, ox, oy)
            writePixel(sx + left, sy + right, r, g)
          }
        }
      }
    }
  }
  return data
}

export function buildSmaaSearchData(): Uint8Array {
  const w = 66
  const h = 33
  const full = new Uint8Array(w * h)
  const edgesByKey = new Map<number, readonly [number, number, number, number]>()
  for (let mask = 0; mask < 16; mask++) {
    const e0 = (mask >> 3) & 1
    const e1 = (mask >> 2) & 1
    const e2 = (mask >> 1) & 1
    const e3 = mask & 1
    const a = e0 + (e1 - e0) * 0.75
    const b = e2 + (e3 - e2) * 0.75
    const key = Math.round((a + (b - a) * 0.875) / 0.03125)
    edgesByKey.set(key, [e0, e1, e2, e3])
  }
  for (let x = 0; x < 33; x++) {
    const left = edgesByKey.get(x)
    if (!left) continue
    for (let y = 0; y < 33; y++) {
      const top = edgesByKey.get(y)
      if (!top) continue
      let dl = top[3] === 1 ? 1 : 0
      if (dl === 1 && top[2] === 1 && left[1] !== 1 && left[3] !== 1) dl = 2
      full[y * w + x] = 127 * dl

      let dr = top[3] === 1 && left[1] !== 1 && left[3] !== 1 ? 1 : 0
      if (dr === 1 && top[2] === 1 && left[0] !== 1 && left[2] !== 1) dr = 2
      full[y * w + (33 + x)] = 127 * dr
    }
  }
  // Crop [0, 17, 64, 33] to match SearchTex PNG layout (flipY = true on upload).
  const out = new Uint8Array(64 * 16 * 4)
  for (let y = 0; y < 16; y++) {
    const srcY = 17 + y
    for (let x = 0; x < 64; x++) {
      const v = full[srcY * w + x] ?? 0
      const i = (y * 64 + x) * 4
      out[i] = v
      out[i + 1] = v
      out[i + 2] = v
      out[i + 3] = 255
    }
  }
  return out
}
