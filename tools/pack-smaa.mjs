import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'

const W = 160
const USED_H = 96
const FULL_H = 560

// Decode 2-channel 2D delta + zero-RLE area rows into the full 160×560 canvas
// so SMAA 1x UVs stay identical while dropping unused rows and base64 PNG bloat.
function unpackSmaaArea(encoded) {
  const bytes = atob(encoded)
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 560
  const ctx = canvas.getContext('2d')
  const img = ctx.createImageData(160, 560)
  const out = img.data
  const size = 160 * 96
  const total = size * 2
  const delta = new Uint8Array(total)
  for (let p = 0, o = 0; p < bytes.length; p++) {
    const v = bytes.charCodeAt(p)
    if (v === 0) {
      o += bytes.charCodeAt(++p)
    } else {
      delta[o++] = v
    }
  }
  for (let c = 0; c < 2; c++) {
    const ch = new Uint8Array(size)
    const off = c * size
    for (let i = 0; i < size; i++) {
      const x = i % 160
      const y = (i / 160) | 0
      const a = x > 0 ? ch[i - 1] : 0
      const b = y > 0 ? ch[i - 160] : 0
      const d = x > 0 && y > 0 ? ch[i - 161] : 0
      const v = (delta[off + i] + a + b - d) & 0xff
      ch[i] = v
      out[i * 4 + c] = v
    }
  }
  for (let i = 3; i < size * 4; i += 4) out[i] = 255
  ctx.putImageData(img, 0, 0)
  return canvas
}

// SMAA 1x uses offset zero for every lookup. Preserve the first 80-row
// subtexture plus a 16-row guard band for filtering and keep the original UV scale.
export function packSmaa(source) {
  const match = /var areaImageDataURL_default = "data:image\/png;base64,([^"]+)"/.exec(source)
  const shader = /var smaa_weights_default = `([^`]+)`/.exec(source)?.[1]
  // Review offsets, search extents and UV mapping on dependency changes.
  const reviewed = 'a5df7e341d5276ff2aee05383d081e2dd362460b4506f64dcc7ae6e8d6fc5ab4'
  if (!match || !shader || createHash('sha256').update(shader).digest('hex') !== reviewed) {
    throw new Error('Review changed SMAA lookup shader')
  }
  const loader = '      areaImage.addEventListener("load", () => loadingManager.itemEnd("area"));\n      searchImage.src = searchImageDataURL_default;\n      areaImage.src = areaImageDataURL_default;'
  if (!source.includes(loader)) {
    throw new Error('Review changed SMAA area image loader')
  }
  const image = PNG.sync.read(Buffer.from(match[1], 'base64'))
  if (image.width !== W || image.height !== FULL_H) throw new Error('Unexpected SMAA atlas dimensions')
  const size = W * USED_H
  for (let i = 0; i < size; i++) {
    if (image.data[i * 4 + 2] !== 0 || image.data[i * 4 + 3] !== 255) {
      throw new Error('Unexpected SMAA B/A channels in active rows')
    }
  }
  const delta = new Uint8Array(size * 2)
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < size; i++) {
      const x = i % W
      const y = (i / W) | 0
      const a = x > 0 ? image.data[(i - 1) * 4 + c] : 0
      const b = y > 0 ? image.data[(i - W) * 4 + c] : 0
      const d = x > 0 && y > 0 ? image.data[(i - W - 1) * 4 + c] : 0
      delta[c * size + i] = (image.data[i * 4 + c] - (a + b - d)) & 0xff
    }
  }
  const rle = []
  for (let i = 0; i < delta.length; i++) {
    if (delta[i] === 0) {
      let run = 1
      while (i + run < delta.length && delta[i + run] === 0 && run < 255) run++
      rle.push(0, run)
      i += run - 1
    } else {
      rle.push(delta[i])
    }
  }
  // Verify exact lossless round-trip of rows 0..95 through RLE + 2D prefix sum.
  const decodedDelta = new Uint8Array(size * 2)
  let outPos = 0
  for (let p = 0; p < rle.length; p++) {
    const v = rle[p]
    if (v === 0) {
      const count = rle[++p]
      if (!count || outPos + count > decodedDelta.length) throw new Error('SMAA RLE round trip failed')
      outPos += count
    } else {
      if (outPos >= decodedDelta.length) throw new Error('SMAA RLE round trip failed')
      decodedDelta[outPos++] = v
    }
  }
  if (outPos !== decodedDelta.length) throw new Error('SMAA RLE length mismatch')
  for (let c = 0; c < 2; c++) {
    const ch = new Uint8Array(size)
    for (let i = 0; i < size; i++) {
      const x = i % W
      const y = (i / W) | 0
      const a = x > 0 ? ch[i - 1] : 0
      const b = y > 0 ? ch[i - W] : 0
      const d = x > 0 && y > 0 ? ch[i - W - 1] : 0
      ch[i] = (decodedDelta[c * size + i] + a + b - d) & 0xff
      if (ch[i] !== image.data[i * 4 + c]) throw new Error('SMAA lookup round trip failed')
    }
  }
  const encoded = Buffer.from(rle).toString('base64')
  return source
    .replace(match[0], `${unpackSmaaArea.toString()}\nvar areaImageDataURL_default = "${encoded}"`)
    .replace(
      loader,
      '      areaImage = unpackSmaaArea(areaImageDataURL_default);\n      loadingManager.itemEnd("area");\n      searchImage.src = searchImageDataURL_default;',
    )
}
