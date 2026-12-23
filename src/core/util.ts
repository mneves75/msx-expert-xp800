/** Small helpers that every layer shares. */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
export const clamp01 = (v: number): number => clamp(v, 0, 1)

/** Hermite ease of an already normalised value. */
export const smooth01 = (t: number): number => {
  const c = clamp01(t)
  return c * c * (3 - 2 * c)
}

/** 0 at `e0`, 1 at `e1`, eased between them. `e1` may lie below `e0`. */
export const smoothstep = (e0: number, e1: number, x: number): number => {
  if (e0 === e1) return x < e0 ? 0 : 1
  if (e1 < e0) return 1 - smoothstep(e1, e0, x)
  return smooth01((x - e0) / (e1 - e0))
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError'
