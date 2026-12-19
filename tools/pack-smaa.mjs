import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'

// SMAA 1x uses offset zero for every lookup. Preserve the first 80-row
// subtexture plus a guard band for filtering. Keep the original UV scale.
export function packSmaa(source) {
  const match = /var areaImageDataURL_default = "data:image\/png;base64,([^"]+)"/.exec(source)
  const shader = /var smaa_weights_default = `([^`]+)`/.exec(source)?.[1]
  // Review offsets, search extents and UV mapping on dependency changes.
  const reviewed = 'a5df7e341d5276ff2aee05383d081e2dd362460b4506f64dcc7ae6e8d6fc5ab4'
  if (!match || !shader || createHash('sha256').update(shader).digest('hex') !== reviewed) {
    throw new Error('Review changed SMAA lookup shader')
  }
  const image = PNG.sync.read(Buffer.from(match[1], 'base64'))
  if (image.width !== 160 || image.height !== 560) throw new Error('Unexpected SMAA atlas dimensions')
  const used = 96 * image.width * 4
  image.data.fill(0, used)
  const packed = PNG.sync.write(image)
  if (!PNG.sync.read(packed).data.equals(image.data)) throw new Error('SMAA lookup round trip failed')
  return source.replace(match[1], packed.toString('base64'))
}
