import {
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  Path,
  SRGBColorSpace,
  Shape,
  Vector3,
} from 'three'

export interface Canvas2D {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
}

export function makeCanvas(width: number, height: number, label = 'geom'): Canvas2D {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d')
  if (ctx === null) throw new Error(`${label}: não foi possível obter o contexto 2D do canvas.`)
  return { canvas, ctx }
}

export function texFromCanvas(
  canvas: HTMLCanvasElement,
  srgb: boolean,
  anisotropy = 8,
): CanvasTexture {
  const t = new CanvasTexture(canvas)
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace
  t.wrapS = ClampToEdgeWrapping
  t.wrapT = ClampToEdgeWrapping
  t.magFilter = LinearFilter
  t.minFilter = LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = anisotropy
  t.needsUpdate = true
  return t
}

export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

export function roundedRectShape(w: number, h: number, r: number, cx = 0, cy = 0): Shape {
  const radius = Math.min(r, w / 2, h / 2)
  const x = w / 2
  const y = h / 2
  const s = new Shape()
  s.moveTo(cx - x + radius, cy - y)
  s.lineTo(cx + x - radius, cy - y)
  s.absarc(cx + x - radius, cy - y + radius, radius, -Math.PI / 2, 0, false)
  s.lineTo(cx + x, cy + y - radius)
  s.absarc(cx + x - radius, cy + y - radius, radius, 0, Math.PI / 2, false)
  s.lineTo(cx - x + radius, cy + y)
  s.absarc(cx - x + radius, cy + y - radius, radius, Math.PI / 2, Math.PI, false)
  s.lineTo(cx - x, cy - y + radius)
  s.absarc(cx - x + radius, cy - y + radius, radius, Math.PI, 1.5 * Math.PI, false)
  return s
}

export function roundedRectHole(w: number, h: number, r: number, cx = 0, cy = 0): Path {
  const p = new Path()
  p.curves = roundedRectShape(w, h, r, cx, cy).curves
  p.autoClose = true
  return p
}

export function circlePath(r: number, cx = 0, cy = 0): Path {
  const p = new Path()
  p.absarc(cx, cy, r, 0, Math.PI * 2, false)
  p.autoClose = true
  return p
}

export function planarUV(input: BufferGeometry, scale = 0.08): BufferGeometry {
  const geo = input.index === null ? input : input.toNonIndexed()
  const pos = geo.getAttribute('position')
  const count = pos.count
  const uv = new Float32Array(count * 2)
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  const ab = new Vector3(), ac = new Vector3(), n = new Vector3()
  for (let i = 0; i < count; i += 3) {
    a.fromBufferAttribute(pos, i)
    b.fromBufferAttribute(pos, i + 1)
    c.fromBufferAttribute(pos, i + 2)
    ab.subVectors(b, a)
    ac.subVectors(c, a)
    n.crossVectors(ab, ac)
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z)
    const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? a : k === 1 ? b : c
      uv[(i + k) * 2] = (axis === 0 ? p.z : p.x) / scale
      uv[(i + k) * 2 + 1] = (axis === 1 ? p.z : p.y) / scale
    }
  }
  geo.setAttribute('uv', new BufferAttribute(uv, 2))
  return geo
}

export function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  size: number,
  font: (px: number) => string,
): number {
  ctx.font = font(size)
  const initial = ctx.measureText(text).width
  if (initial <= maxWidth) return size
  let k = Math.max(0, Math.min(40, Math.ceil(Math.log(maxWidth / initial) / Math.log(0.94))) - 2)
  let px = size * Math.pow(0.94, k)
  for (; k < 40; k++) {
    ctx.font = font(px)
    if (ctx.measureText(text).width <= maxWidth) break
    px *= 0.94
  }
  return px
}

export function msxBadge(ctx: CanvasRenderingContext2D, x: number, y: number, h: number): void {
  const w = h * 1.95
  ctx.save()
  ctx.fillStyle = '#CC2229'
  roundRectPath(ctx, x, y, w, h, h * 0.1)
  ctx.fill()
  ctx.fillStyle = '#FFFFFF'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `bold ${Math.round(h * 0.6)}px "Arial Black", "Helvetica Neue", Arial, sans-serif`
  ctx.fillText('MSX', x + w * 0.5, y + h * 0.56)
  ctx.restore()
}
