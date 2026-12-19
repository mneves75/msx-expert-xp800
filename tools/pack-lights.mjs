import { DataUtils } from 'three'

// Preserve Three's own half-float maps exactly. Predict each texel from
// the left, upper and upper-left neighbours, separately for each channel.
function unpack(encoded, fromHalfFloat) {
  const bytes = atob(encoded)
  const words = new Uint16Array(bytes.length / 2)
  let cursor = 0
  for (let channel = 0; channel < 4; channel++) {
    for (const shift of [0, 8]) {
      for (let i = channel; i < words.length; i += 4) {
        words[i] |= bytes.charCodeAt(cursor++) << shift
      }
    }
  }
  for (let i = 4; i < words.length; i++) {
    words[i] += words[i - 4] + (words[i - 256] ?? 0) - (words[i - 260] ?? 0)
  }
  return Float32Array.from(words, fromHalfFloat)
}

export function packLights(source) {
  let count = 0
  const code = source.replace(/(const LTC_MAT_[12] = )(\[.*?\]);/g, (_, prefix, literal) => {
    const values = Float32Array.from(JSON.parse(literal.replaceAll('- ', '-')))
    const words = Uint16Array.from(values, DataUtils.toHalfFloat)
    const bytes = Buffer.alloc(words.byteLength)
    let cursor = 0
    for (let channel = 0; channel < 4; channel++) {
      for (const shift of [0, 8]) {
        for (let i = channel; i < words.length; i += 4) {
          const predicted = (words[i - 4] ?? 0) + (words[i - 256] ?? 0) - (words[i - 260] ?? 0)
          bytes[cursor++] = (words[i] - predicted) >>> shift
        }
      }
    }
    const encoded = bytes.toString('base64')
    const decoded = unpack(encoded, DataUtils.fromHalfFloat)
    if (values.length !== 16384 || decoded.some((x, i) =>
      DataUtils.toHalfFloat(x) !== words[i] || !(Math.abs(x - values[i]) < 0.001))) {
      throw new Error('Area light coefficient round trip failed')
    }
    count++
    return prefix + 'unpack("' + encoded + '", DataUtils.fromHalfFloat);'
  })
  if (count !== 2) throw new Error('Review changed Three area light format')
  return unpack.toString() + '\n' + code
}
