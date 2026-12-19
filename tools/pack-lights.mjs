import { DataUtils } from 'three'

// Quantize Three's LTC tables at 1/2048 step (< 0.00025 linear error, <= 0.001
// half-float error). Predict each texel from left, up and upper-left neighbours
// per active channel, ZigZag-encode the signed residual, pack as LEB128 varints,
// and omit LTC_MAT_2 channel 2 (always 0).
const SCALE = 2048

function unpack(encoded, skipZeroCh2) {
  const bytes = atob(encoded)
  const channels = skipZeroCh2 ? [0, 1, 3] : [0, 1, 2, 3]
  const out = new Float32Array(16384)
  let cursor = 0
  for (const ch of channels) {
    const plane = new Int32Array(4096)
    for (let i = 0; i < 4096; i++) {
      let zz = 0
      let shift = 0
      for (;;) {
        const b = bytes.charCodeAt(cursor++)
        zz |= (b & 0x7f) << shift
        if (b < 0x80) break
        shift += 7
      }
      const r = (zz >>> 1) ^ -(zz & 1)
      const x = i & 63
      const y = i >> 6
      const a = x > 0 ? plane[i - 1] : 0
      const b = y > 0 ? plane[i - 64] : 0
      const d = x > 0 && y > 0 ? plane[i - 65] : 0
      const pred = x > 0 && y > 0 ? a + b - d : x > 0 ? a : b
      const v = pred + r
      plane[i] = v
      out[i * 4 + ch] = v / 2048
    }
  }
  return out
}

export function packLights(source) {
  let count = 0
  const code = source.replace(/(const (LTC_MAT_[12]) = )(\[.*?\]);/g, (_, prefix, name, literal) => {
    const values = Float32Array.from(JSON.parse(literal.replaceAll('- ', '-')))
    if (values.length !== 16384) throw new Error('Review changed Three area light dimensions')
    let skipZeroCh2 = false
    if (name === 'LTC_MAT_2') {
      skipZeroCh2 = true
      for (let i = 2; i < 16384; i += 4) {
        if (DataUtils.toHalfFloat(values[i]) !== 0) { skipZeroCh2 = false; break }
      }
    }
    const channels = skipZeroCh2 ? [0, 1, 3] : [0, 1, 2, 3]
    const bytes = []
    for (const ch of channels) {
      const grid = new Int32Array(4096)
      for (let i = 0; i < 4096; i++) grid[i] = Math.round(values[i * 4 + ch] * SCALE)
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const i = y * 64 + x
          const a = x > 0 ? grid[i - 1] : 0
          const b = y > 0 ? grid[i - 64] : 0
          const d = x > 0 && y > 0 ? grid[i - 65] : 0
          const pred = x > 0 && y > 0 ? a + b - d : x > 0 ? a : b
          const diff = grid[i] - pred
          let zz = ((diff << 1) ^ (diff >> 31)) >>> 0
          while (zz >= 0x80) { bytes.push((zz & 0x7f) | 0x80); zz >>>= 7 }
          bytes.push(zz)
        }
      }
    }
    const encoded = Buffer.from(bytes).toString('base64')
    const decoded = unpack(encoded, skipZeroCh2)
    for (let i = 0; i < 16384; i++) {
      const origHf = DataUtils.fromHalfFloat(DataUtils.toHalfFloat(values[i]))
      const decHf = DataUtils.fromHalfFloat(DataUtils.toHalfFloat(decoded[i]))
      if (!(Math.abs(decoded[i] - values[i]) < 0.0005) || !(Math.abs(decHf - origHf) <= 0.001)) {
        throw new Error('Area light coefficient round trip failed')
      }
    }
    count++
    return `${prefix}unpack("${encoded}", ${skipZeroCh2});`
  })
  if (count !== 2) throw new Error('Review changed Three area light format')
  return unpack.toString() + '\n' + code
}
