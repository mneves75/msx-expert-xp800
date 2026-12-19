import { createRng } from './procedural'

// N8AO samples independent channels on a repeating 128×128 grid. Subtract
// the local average to suppress low frequencies, then restore a uniform
// histogram by rank. Each byte occurs exactly 64 times in each channel.
const side = 128
const count = side * side
const noise = new Uint8Array(count * 4)
const random = createRng(0x800)
const index = (x: number, y: number): number =>
  ((y + side) % side) * side + (x + side) % side

for (let channel = 0; channel < 4; channel++) {
  const white = Float32Array.from({ length: count }, random)
  const scores = new Float32Array(count)
  const order = Uint16Array.from({ length: count }, (_, i) => i)
  for (let i = 0; i < count; i++) {
    const x = i % side
    const y = Math.floor(i / side)
    const neighbors = white[index(x - 1, y)]! + white[index(x + 1, y)]!
      + white[index(x, y - 1)]! + white[index(x, y + 1)]!
    scores[i] = white[i]! - neighbors / 4
  }
  order.sort((a, b) => scores[a]! - scores[b]!)
  order.forEach((pixel, rank) => { noise[pixel * 4 + channel] = rank >> 6 })
}

export default noise
