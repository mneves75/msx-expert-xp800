// Three's area lights ship 32,768 decimal coefficients. Group differences
// by channel and byte significance so HTTP compression sees runs of zeros.
// Both Float32 and half-float maps still use Three's own texture setup.
function unpack(encoded) {
  const bytes = atob(encoded)
  const words = new Uint32Array(bytes.length / 4)
  const pixels = words.length / 4
  let cursor = 0
  for (let channel = 0; channel < 4; channel++) {
    for (let shift = 0; shift < 32; shift += 8) {
      for (let pixel = 0; pixel < pixels; pixel++) {
        words[pixel * 4 + channel] |= bytes.charCodeAt(cursor++) << shift
      }
    }
  }
  for (let i = 4; i < words.length; i++) words[i] += words[i - 4]
  return new Float32Array(words.buffer)
}

export function packLights(source) {
  let count = 0
  const code = source.replace(/(const LTC_MAT_[12] = )(\[.*?\]);/g, (_, prefix, literal) => {
    const values = new Float32Array(JSON.parse(literal.replaceAll('- ', '-')))
    const words = new Uint32Array(values.buffer)
    const bytes = Buffer.alloc(words.byteLength)
    let cursor = 0
    for (let channel = 0; channel < 4; channel++) {
      for (let shift = 0; shift < 32; shift += 8) {
        for (let i = channel; i < words.length; i += 4) {
          bytes[cursor++] = (words[i] - (words[i - 4] ?? 0)) >>> shift
        }
      }
    }
    const encoded = bytes.toString('base64')
    if (values.length !== 16384 || !Buffer.from(unpack(encoded).buffer).equals(Buffer.from(values.buffer))) {
      throw new Error('Area light coefficient round trip failed')
    }
    count++
    return prefix + 'unpack("' + encoded + '");'
  })
  if (count !== 2) throw new Error('Review changed Three area light format')
  return unpack.toString() + '\n' + code
}
