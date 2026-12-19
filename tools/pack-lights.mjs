import { DataUtils } from 'three'

// Quantize LTC coefficients on a 64x64 planar-predicted grid (left + up - upleft),
// zigzag-encoded into printable ASCII. Scale 1024 caps error at <= 0.0005 (< 0.001).
const SCALE = 1024

function unpack(encoded) {
  const out = new Float32Array(16384)
  let p = 0
  for (let c = 0; c < 4; c++) {
    if (encoded.charCodeAt(p) === 42) {
      p++
      continue
    }
    const q = new Int32Array(4096)
    for (let i = 0; i < 4096; i++) {
      let v = encoded.charCodeAt(p++) - 35
      if (v === 91) {
        v = (encoded.charCodeAt(p++) - 35) * 91 + (encoded.charCodeAt(p++) - 35) + 91
      }
      const d = (v >>> 1) ^ -(v & 1)
      const x = i & 63
      const y = i >>> 6
      q[i] = d + (x ? q[i - 1] : 0) + (y ? q[i - 64] : 0) - (x && y ? q[i - 65] : 0)
      out[i * 4 + c] = q[i] / 1024
    }
  }
  return out
}

export function packLights(source) {
  let count = 0
  const code = source.replace(/(const LTC_MAT_[12] = )(\[.*?\]);/g, (_, prefix, literal) => {
    const values = Float32Array.from(JSON.parse(literal.replaceAll('- ', '-')))
    if (values.length !== 16384) throw new Error('Unexpected area light table length')
    let encoded = ''
    for (let ch = 0; ch < 4; ch++) {
      let any = false
      for (let i = ch; i < 16384; i += 4) {
        if (values[i] !== 0) {
          any = true
          break
        }
      }
      if (!any) {
        encoded += '*'
        continue
      }
      const q = new Int32Array(4096)
      for (let i = 0; i < 4096; i++) q[i] = Math.round(values[i * 4 + ch] * SCALE)
      for (let i = 0; i < 4096; i++) {
        const x = i & 63
        const y = i >>> 6
        const pred = (x ? q[i - 1] : 0) + (y ? q[i - 64] : 0) - (x && y ? q[i - 65] : 0)
        const d = q[i] - pred
        const z = (d << 1) ^ (d >> 31)
        if (z < 91) {
          encoded += String.fromCharCode(z + 35)
        } else {
          const r = z - 91
          if (r >= 91 * 91) throw new Error('Area light residual overflow')
          encoded += String.fromCharCode(126, Math.floor(r / 91) + 35, (r % 91) + 35)
        }
      }
    }
    const decoded = unpack(encoded)
    if (
      decoded.length !== 16384 ||
      decoded.some((x, i) => {
        const err = Math.abs(x - values[i])
        return !(err < 0.001) || !Number.isFinite(DataUtils.toHalfFloat(x))
      })
    ) {
      throw new Error('Area light coefficient round trip failed')
    }
    count++
    return prefix + 'unpack(' + JSON.stringify(encoded) + ');'
  })
  if (count !== 2) throw new Error('Review changed Three area light format')
  return unpack.toString() + '\n' + code
}
