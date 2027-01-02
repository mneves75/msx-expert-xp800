import * as THREE from 'three'

/**
 * Watertight flat-array AABB Triangle BVH + front-to-back object picker.
 *
 * Uses the exact Woop/Benthin/Wald ray-triangle projection that Three's own
 * `Ray.intersectTriangle` uses, hoisting the ray permutation and shear terms
 * once per local ray and pruning subtrees and objects front-to-back against
 * the closest hit found so far.
 */

const LEAF_TRIS = 8
const BVH_THRESHOLD = 32

interface TriangleBvh {
  /** 6 floats per node: minX, minY, minZ, maxX, maxY, maxZ. */
  readonly bounds: Float32Array
  /** 2 ints per node: leaf -> [triStart, triCount]; internal -> [rightChild, 0]. */
  readonly meta: Int32Array
  /** Ordered triangle vertex offsets (vertexIndex * 3), 3 entries per triangle. */
  readonly tris: Uint32Array
  readonly posAttr: THREE.BufferAttribute
  readonly posVersion: number
  readonly indexAttr: THREE.BufferAttribute | null
  readonly indexVersion: number
  readonly drawStart: number
  readonly drawCount: number
}

interface BoxVersion {
  posAttr: THREE.BufferAttribute
  posVersion: number
}

interface InstancedBounds {
  readonly box: THREE.Box3
  matrixAttr: THREE.InstancedBufferAttribute
  matrixVersion: number
  count: number
  posAttr: THREE.BufferAttribute
  posVersion: number
}

const bvhCache = new WeakMap<THREE.BufferGeometry, TriangleBvh | null>()
const boxVersionCache = new WeakMap<THREE.BufferGeometry, BoxVersion>()
const instancedBoundsCache = new WeakMap<THREE.InstancedMesh, InstancedBounds>()

// Module-level scratch buffers: pickNearest is synchronous and single-threaded.
// Traversal stacks grow dynamically if a pathological tree ever exceeds 64 entries.
let nodeStack = new Int32Array(64)
let distStack = new Float64Array(64)
const invMatrix = new THREE.Matrix4()
const instanceMatrix = new THREE.Matrix4()
const combinedMatrix = new THREE.Matrix4()
const scratchBox = new THREE.Box3()
const localOrigin = new THREE.Vector3()
const localDir = new THREE.Vector3()
const worldPoint = new THREE.Vector3()
const fallbackHits: THREE.Intersection[] = []

function ensureStack(needed: number): void {
  if (needed <= nodeStack.length) return
  let size = nodeStack.length
  while (size < needed) size *= 2
  const nextNodes = new Int32Array(size)
  nextNodes.set(nodeStack)
  nodeStack = nextNodes
  const nextDists = new Float64Array(size)
  nextDists.set(distStack)
  distStack = nextDists
}

interface Candidate {
  mesh: THREE.Mesh | null
  instanceId: number | undefined
  order: number
  tEntry: number
  /** Local-space ray parameters and world-to-local direction scale `|M^-1 * dirW|`. */
  ox: number
  oy: number
  oz: number
  dx: number
  dy: number
  dz: number
  dirScale: number
}

const candidates: Candidate[] = []
let candidateCount = 0

function pushCandidate(
  mesh: THREE.Mesh,
  instanceId: number | undefined,
  tEntry: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  dirScale: number,
): void {
  const order = candidateCount
  let slot = candidates[order]
  if (slot === undefined) {
    slot = { mesh, instanceId, order, tEntry, ox, oy, oz, dx, dy, dz, dirScale }
    candidates.push(slot)
  } else {
    slot.mesh = mesh
    slot.instanceId = instanceId
    slot.order = order
    slot.tEntry = tEntry
    slot.ox = ox
    slot.oy = oy
    slot.oz = oz
    slot.dx = dx
    slot.dy = dy
    slot.dz = dz
    slot.dirScale = dirScale
  }
  candidateCount++
}

/**
 * Resolves a single `THREE.Side` when every rendered triangle uses the same face-culling
 * rule. Multi-material arrays qualify only when contiguous, triangle-aligned `groups` cover
 * the exact clamped draw range with valid materials sharing one `side`; otherwise returns
 * `null` so the caller falls back to `THREE.Mesh.raycast`.
 */
function resolveSingleSide(
  geometry: THREE.BufferGeometry,
  posCount: number,
  material: THREE.Material | THREE.Material[],
): THREE.Side | null {
  if (!Array.isArray(material)) return material.side
  const { groups, index, drawRange } = geometry
  if (groups.length === 0) return null
  const total = index !== null ? index.count : posCount
  const drawStart = Math.max(0, drawRange.start)
  const drawEnd = Math.min(total, drawRange.start + drawRange.count)
  if (drawEnd <= drawStart) return THREE.FrontSide

  let cursor = drawStart
  let commonSide: THREE.Side | null = null
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!
    const gStart = Math.max(group.start, drawStart)
    const gEnd = Math.min(total, Math.min(group.start + group.count, drawEnd))
    if (gEnd <= gStart) continue
    if (gStart !== cursor || (gEnd - gStart) % 3 !== 0) return null
    const groupMaterial = group.materialIndex !== undefined ? material[group.materialIndex] : undefined
    if (groupMaterial === undefined) return null
    if (commonSide === null) commonSide = groupMaterial.side
    else if (commonSide !== groupMaterial.side) return null
    cursor = gEnd
  }
  return cursor === drawEnd ? commonSide : null
}

function unnormalizedPositionAttribute(geometry: THREE.BufferGeometry): THREE.BufferAttribute | null {
  if (geometry.morphAttributes['position'] !== undefined) return null
  const attr = geometry.getAttribute('position')
  if (!(attr instanceof THREE.BufferAttribute) || attr.itemSize !== 3 || attr.normalized) return null
  // BVH node bounds are stored in Float32Array; restrict acceleration to types whose values
  // are exactly representable in Float32 so Float64/Int32/Uint32 positions never shrink bounds.
  const arr = attr.array
  if (
    !(arr instanceof Float32Array) &&
    !(arr instanceof Int16Array) &&
    !(arr instanceof Uint16Array) &&
    !(arr instanceof Int8Array) &&
    !(arr instanceof Uint8Array) &&
    !(arr instanceof Uint8ClampedArray)
  ) {
    return null
  }
  return attr
}

function extractTriangles(geometry: THREE.BufferGeometry, posCount: number): Uint32Array {
  const { index, drawRange } = geometry
  const total = index !== null ? index.count : posCount
  const start = Math.max(0, drawRange.start)
  const end = Math.min(total, drawRange.start + drawRange.count)
  const triCount = Math.floor(Math.max(0, end - start) / 3)
  const tris = new Uint32Array(triCount * 3)
  if (index !== null) {
    const idx = index.array
    for (let t = 0; t < triCount; t++) {
      const s = start + t * 3
      const o = t * 3
      tris[o] = idx[s]! * 3
      tris[o + 1] = idx[s + 1]! * 3
      tris[o + 2] = idx[s + 2]! * 3
    }
  } else {
    for (let t = 0; t < triCount; t++) {
      const s = start + t * 3
      const o = t * 3
      tris[o] = s * 3
      tris[o + 1] = (s + 1) * 3
      tris[o + 2] = (s + 2) * 3
    }
  }
  return tris
}

function partitionMedian(
  order: Uint32Array,
  tCentroids: Float32Array,
  axis: number,
  start: number,
  end: number,
  target: number,
): void {
  let lo = start
  let hi = end - 1
  while (lo < hi) {
    // Median-of-three pivot avoids quadratic behavior on sorted/exponential inputs.
    const mid = lo + ((hi - lo) >> 1)
    const a = tCentroids[order[lo]! * 3 + axis]!
    const b = tCentroids[order[mid]! * 3 + axis]!
    const c = tCentroids[order[hi]! * 3 + axis]!
    const pivot = a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b

    let lt = lo
    let i = lo
    let gt = hi
    while (i <= gt) {
      const v = tCentroids[order[i]! * 3 + axis]!
      if (v < pivot) {
        const tmp = order[lt]!
        order[lt] = order[i]!
        order[i] = tmp
        lt++
        i++
      } else if (v > pivot) {
        const tmp = order[i]!
        order[i] = order[gt]!
        order[gt] = tmp
        gt--
      } else {
        i++
      }
    }
    if (target < lt) {
      hi = lt - 1
    } else if (target > gt) {
      lo = gt + 1
    } else {
      return
    }
  }
}

function buildBvh(geometry: THREE.BufferGeometry): TriangleBvh | null {
  const posAttr = unnormalizedPositionAttribute(geometry)
  if (posAttr === null) return null
  const pos = posAttr.array
  const rawTris = extractTriangles(geometry, posAttr.count)
  const triCount = rawTris.length / 3
  const indexAttr = geometry.index
  const indexVersion = indexAttr?.version ?? -1
  const { start: drawStart, count: drawCount } = geometry.drawRange

  if (triCount === 0) {
    return {
      bounds: new Float32Array(6),
      meta: new Int32Array([0, 0]),
      tris: rawTris,
      posAttr,
      posVersion: posAttr.version,
      indexAttr,
      indexVersion,
      drawStart,
      drawCount,
    }
  }

  // Per-triangle bounds and doubled centroids (used only during construction).
  const tBounds = new Float32Array(triCount * 6)
  const tCentroids = new Float32Array(triCount * 3)
  const order = new Uint32Array(triCount)
  for (let t = 0; t < triCount; t++) {
    order[t] = t
    const o = t * 3
    const a = rawTris[o]!
    const b = rawTris[o + 1]!
    const c = rawTris[o + 2]!
    const ax = pos[a]!
    const ay = pos[a + 1]!
    const az = pos[a + 2]!
    const bx = pos[b]!
    const by = pos[b + 1]!
    const bz = pos[b + 2]!
    const cx = pos[c]!
    const cy = pos[c + 1]!
    const cz = pos[c + 2]!
    const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx)
    const minY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy)
    const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz)
    const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx)
    const maxY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy)
    const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz)
    const bo = t * 6
    tBounds[bo] = minX
    tBounds[bo + 1] = minY
    tBounds[bo + 2] = minZ
    tBounds[bo + 3] = maxX
    tBounds[bo + 4] = maxY
    tBounds[bo + 5] = maxZ
    tCentroids[o] = minX + maxX
    tCentroids[o + 1] = minY + maxY
    tCentroids[o + 2] = minZ + maxZ
  }

  const maxNodes = Math.max(1, triCount * 2)
  const bounds = new Float32Array(maxNodes * 6)
  const meta = new Int32Array(maxNodes * 2)
  let nodeCount = 0

  const buildNode = (start: number, count: number): number => {
    const node = nodeCount++
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    let cMinX = Infinity
    let cMinY = Infinity
    let cMinZ = Infinity
    let cMaxX = -Infinity
    let cMaxY = -Infinity
    let cMaxZ = -Infinity

    const end = start + count
    for (let i = start; i < end; i++) {
      const t = order[i]!
      const bo = t * 6
      const x0 = tBounds[bo]!
      const y0 = tBounds[bo + 1]!
      const z0 = tBounds[bo + 2]!
      const x1 = tBounds[bo + 3]!
      const y1 = tBounds[bo + 4]!
      const z1 = tBounds[bo + 5]!
      if (x0 < minX) minX = x0
      if (y0 < minY) minY = y0
      if (z0 < minZ) minZ = z0
      if (x1 > maxX) maxX = x1
      if (y1 > maxY) maxY = y1
      if (z1 > maxZ) maxZ = z1
      const co = t * 3
      const cx = tCentroids[co]!
      const cy = tCentroids[co + 1]!
      const cz = tCentroids[co + 2]!
      if (cx < cMinX) cMinX = cx
      if (cy < cMinY) cMinY = cy
      if (cz < cMinZ) cMinZ = cz
      if (cx > cMaxX) cMaxX = cx
      if (cy > cMaxY) cMaxY = cy
      if (cz > cMaxZ) cMaxZ = cz
    }

    const nb = node * 6
    bounds[nb] = minX
    bounds[nb + 1] = minY
    bounds[nb + 2] = minZ
    bounds[nb + 3] = maxX
    bounds[nb + 4] = maxY
    bounds[nb + 5] = maxZ

    if (count <= LEAF_TRIS) {
      meta[node * 2] = start
      meta[node * 2 + 1] = count
      return node
    }

    const extX = cMaxX - cMinX
    const extY = cMaxY - cMinY
    const extZ = cMaxZ - cMinZ
    let axis = 0
    let split = (cMinX + cMaxX) * 0.5
    if (extY > extX && extY >= extZ) {
      axis = 1
      split = (cMinY + cMaxY) * 0.5
    } else if (extZ > extX && extZ > extY) {
      axis = 2
      split = (cMinZ + cMaxZ) * 0.5
    }

    let left = start
    let right = end - 1
    while (left <= right) {
      if (tCentroids[order[left]! * 3 + axis]! < split) {
        left++
      } else {
        const tmp = order[left]!
        order[left] = order[right]!
        order[right] = tmp
        right--
      }
    }

    // Fall back to a spatial object-median split when midpoint partitioning is heavily
    // skewed, preserving both tight spatial locality and O(log N) height on nested inputs.
    const leftCount = left - start
    const minSide = Math.max(1, count >> 3)
    let mid = left
    if (leftCount < minSide || count - leftCount < minSide) {
      mid = start + (count >> 1)
      partitionMedian(order, tCentroids, axis, start, end, mid)
    }
    buildNode(start, mid - start)
    const rightChild = buildNode(mid, end - mid)
    meta[node * 2] = rightChild
    meta[node * 2 + 1] = 0
    return node
  }

  buildNode(0, triCount)

  const tris = new Uint32Array(triCount * 3)
  for (let i = 0; i < triCount; i++) {
    const src = order[i]! * 3
    const dst = i * 3
    tris[dst] = rawTris[src]!
    tris[dst + 1] = rawTris[src + 1]!
    tris[dst + 2] = rawTris[src + 2]!
  }

  return {
    bounds: bounds.slice(0, nodeCount * 6),
    meta: meta.slice(0, nodeCount * 2),
    tris,
    posAttr,
    posVersion: posAttr.version,
    indexAttr,
    indexVersion,
    drawStart,
    drawCount,
  }
}

function getBvh(geometry: THREE.BufferGeometry): TriangleBvh | null {
  const posAttr = unnormalizedPositionAttribute(geometry)
  if (posAttr === null) return null
  const indexAttr = geometry.index
  const indexVersion = indexAttr?.version ?? -1
  const { start: drawStart, count: drawCount } = geometry.drawRange
  const cached = bvhCache.get(geometry)
  if (
    cached !== undefined &&
    cached !== null &&
    cached.posAttr === posAttr &&
    cached.posVersion === posAttr.version &&
    cached.indexAttr === indexAttr &&
    cached.indexVersion === indexVersion &&
    cached.drawStart === drawStart &&
    cached.drawCount === drawCount
  ) {
    return cached
  }
  const built = buildBvh(geometry)
  bvhCache.set(geometry, built)
  return built
}

/**
 * Inclusive ray-AABB slab test returning entry `t` (clamped to `>= 0` when starting inside),
 * or `Infinity` on miss. Handles parallel axes (`d === 0`) explicitly with inclusive bounds.
 */
function hitSlab(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  maxT: number,
): number {
  let tMin = -Infinity
  let tMax = Infinity

  if (dx === 0) {
    if (ox < minX || ox > maxX) return Infinity
  } else {
    const inv = 1 / dx
    const t1 = (minX - ox) * inv
    const t2 = (maxX - ox) * inv
    tMin = t1 < t2 ? t1 : t2
    tMax = t1 > t2 ? t1 : t2
  }

  if (dy === 0) {
    if (oy < minY || oy > maxY) return Infinity
  } else {
    const inv = 1 / dy
    const t1 = (minY - oy) * inv
    const t2 = (maxY - oy) * inv
    const tyMin = t1 < t2 ? t1 : t2
    const tyMax = t1 > t2 ? t1 : t2
    if (tyMin > tMin) tMin = tyMin
    if (tyMax < tMax) tMax = tyMax
  }

  if (dz === 0) {
    if (oz < minZ || oz > maxZ) return Infinity
  } else {
    const inv = 1 / dz
    const t1 = (minZ - oz) * inv
    const t2 = (maxZ - oz) * inv
    const tzMin = t1 < t2 ? t1 : t2
    const tzMax = t1 > t2 ? t1 : t2
    if (tzMin > tMin) tMin = tzMin
    if (tzMax < tMax) tMax = tzMax
  }

  if (tMax < 0 || tMin > tMax || tMin > maxT) return Infinity
  return tMin > 0 ? tMin : 0
}

interface RayShear {
  kx: number
  ky: number
  kz: number
  sx: number
  sy: number
  sz: number
  okx: number
  oky: number
  okz: number
}

const shear: RayShear = { kx: 0, ky: 1, kz: 2, sx: 0, sy: 0, sz: 1, okx: 0, oky: 0, okz: 0 }

function computeShear(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  const adz = Math.abs(dz)
  let dkx: number
  let dky: number
  let dkz: number
  if (adx >= ady && adx >= adz) {
    dkz = dx
    shear.kz = 0
    shear.okz = ox
    if (dx >= 0) {
      dkx = dy
      dky = dz
      shear.kx = 1
      shear.ky = 2
      shear.okx = oy
      shear.oky = oz
    } else {
      dkx = dz
      dky = dy
      shear.kx = 2
      shear.ky = 1
      shear.okx = oz
      shear.oky = oy
    }
  } else if (ady >= adz) {
    dkz = dy
    shear.kz = 1
    shear.okz = oy
    if (dy >= 0) {
      dkx = dz
      dky = dx
      shear.kx = 2
      shear.ky = 0
      shear.okx = oz
      shear.oky = ox
    } else {
      dkx = dx
      dky = dz
      shear.kx = 0
      shear.ky = 2
      shear.okx = ox
      shear.oky = oz
    }
  } else {
    dkz = dz
    shear.kz = 2
    shear.okz = oz
    if (dz >= 0) {
      dkx = dx
      dky = dy
      shear.kx = 0
      shear.ky = 1
      shear.okx = ox
      shear.oky = oy
    } else {
      dkx = dy
      dky = dx
      shear.kx = 1
      shear.ky = 0
      shear.okx = oy
      shear.oky = ox
    }
  }
  if (dkz === 0) return false
  shear.sx = dkx / dkz
  shear.sy = dky / dkz
  shear.sz = 1 / dkz
  return true
}

/** Tests triangles `[start, start + count)` from `tris` against `shear`; returns closest hit `<= maxT`, or `Infinity`. */
function testTriangles(
  pos: THREE.TypedArray,
  tris: Uint32Array,
  start: number,
  count: number,
  side: THREE.Side,
  minT: number,
  maxT: number,
  best: number,
): number {
  const { kx, ky, kz, sx, sy, sz, okx, oky, okz } = shear
  const cull = side !== THREE.DoubleSide
  const flip = side === THREE.BackSide
  const end = (start + count) * 3
  let limit = best < maxT ? best : maxT

  for (let o = start * 3; o < end; o += 3) {
    const ia = flip ? tris[o + 2]! : tris[o]!
    const ib = tris[o + 1]!
    const ic = flip ? tris[o]! : tris[o + 2]!

    const akz = pos[ia + kz]! - okz
    const bkz = pos[ib + kz]! - okz
    const ckz = pos[ic + kz]! - okz
    const ax = pos[ia + kx]! - okx - sx * akz
    const ay = pos[ia + ky]! - oky - sy * akz
    const bx = pos[ib + kx]! - okx - sx * bkz
    const by = pos[ib + ky]! - oky - sy * bkz
    const cx = pos[ic + kx]! - okx - sx * ckz
    const cy = pos[ic + ky]! - oky - sy * ckz

    const u = cx * by - cy * bx
    const v = ax * cy - ay * cx
    const w = bx * ay - by * ax

    if (cull) {
      if (u < 0 || v < 0 || w < 0) continue
    } else if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) {
      continue
    }

    const det = u + v + w
    if (det === 0) continue

    const tScaled = sz * (u * akz + v * bkz + w * ckz)
    if (det > 0 ? tScaled < 0 : tScaled > 0) continue
    const t = tScaled / det
    if (t >= minT && t <= limit && t < best) {
      best = t
      limit = t
    }
  }
  return best
}

function intersectBvh(
  bvh: TriangleBvh,
  pos: THREE.TypedArray,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  side: THREE.Side,
  minT: number,
  maxT: number,
): number {
  if (bvh.tris.length === 0 || !computeShear(ox, oy, oz, dx, dy, dz)) return Infinity
  const { bounds, meta, tris } = bvh

  let best = Infinity
  let sp = 1
  nodeStack[0] = 0
  distStack[0] = 0

  while (sp > 0) {
    sp--
    const prune = best < maxT ? best : maxT
    if (distStack[sp]! > prune) continue
    const node = nodeStack[sp]!
    const count = meta[node * 2 + 1]!
    if (count > 0) {
      best = testTriangles(pos, tris, meta[node * 2]!, count, side, minT, maxT, best)
      continue
    }
    const left = node + 1
    const right = meta[node * 2]!
    const lb = left * 6
    const rb = right * 6
    const tL = hitSlab(
      ox, oy, oz, dx, dy, dz,
      bounds[lb]!, bounds[lb + 1]!, bounds[lb + 2]!,
      bounds[lb + 3]!, bounds[lb + 4]!, bounds[lb + 5]!,
      prune,
    )
    const tR = hitSlab(
      ox, oy, oz, dx, dy, dz,
      bounds[rb]!, bounds[rb + 1]!, bounds[rb + 2]!,
      bounds[rb + 3]!, bounds[rb + 4]!, bounds[rb + 5]!,
      prune,
    )
    ensureStack(sp + 2)
    // hitSlab returns Infinity on a miss and a finite distance <= prune on a hit.
    // Check `!== Infinity` rather than `<= prune` so `prune === Infinity` (before any hit)
    // never treats missed children (`Infinity <= Infinity`) as hits.
    if (tL !== Infinity && tR !== Infinity) {
      if (tL < tR) {
        nodeStack[sp] = right
        distStack[sp++] = tR
        nodeStack[sp] = left
        distStack[sp++] = tL
      } else {
        nodeStack[sp] = left
        distStack[sp++] = tL
        nodeStack[sp] = right
        distStack[sp++] = tR
      }
    } else if (tL !== Infinity) {
      nodeStack[sp] = left
      distStack[sp++] = tL
    } else if (tR !== Infinity) {
      nodeStack[sp] = right
      distStack[sp++] = tR
    }
  }
  return best
}

/**
 * Computes local ray from `worldRay` and `worldMatrix` without losing exact distance scaling
 * under non-uniform transforms: `tWorld = tLocal / dirScale`.
 */
function transformRay(worldRay: THREE.Ray, worldMatrix: THREE.Matrix4): number {
  const det = worldMatrix.determinant()
  if (Math.abs(det) < 1e-18) return 0
  invMatrix.copy(worldMatrix).invert()
  const e = invMatrix.elements
  const { origin, direction } = worldRay
  const ox = origin.x
  const oy = origin.y
  const oz = origin.z
  localOrigin.set(
    e[0]! * ox + e[4]! * oy + e[8]! * oz + e[12]!,
    e[1]! * ox + e[5]! * oy + e[9]! * oz + e[13]!,
    e[2]! * ox + e[6]! * oy + e[10]! * oz + e[14]!,
  )
  const dx = direction.x
  const dy = direction.y
  const dz = direction.z
  const ldx = e[0]! * dx + e[4]! * dy + e[8]! * dz
  const ldy = e[1]! * dx + e[5]! * dy + e[9]! * dz
  const ldz = e[2]! * dx + e[6]! * dy + e[10]! * dz
  const scale = Math.hypot(ldx, ldy, ldz)
  if (scale === 0) return 0
  localDir.set(ldx / scale, ldy / scale, ldz / scale)
  return scale
}

function freshBoundingBox(geometry: THREE.BufferGeometry): THREE.Box3 {
  const attr = geometry.getAttribute('position')
  if (attr instanceof THREE.BufferAttribute) {
    const cached = boxVersionCache.get(geometry)
    if (geometry.boundingBox === null || cached === undefined || cached.posAttr !== attr || cached.posVersion !== attr.version) {
      geometry.computeBoundingBox()
      boxVersionCache.set(geometry, { posAttr: attr, posVersion: attr.version })
    }
  } else if (geometry.boundingBox === null) {
    geometry.computeBoundingBox()
  }
  return geometry.boundingBox!
}

function instancedAggregateBox(mesh: THREE.InstancedMesh, geoBox: THREE.Box3): THREE.Box3 {
  const cached = instancedBoundsCache.get(mesh)
  const matrixAttr = mesh.instanceMatrix
  const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
  const count = mesh.count
  if (
    cached !== undefined &&
    cached.matrixAttr === matrixAttr &&
    cached.matrixVersion === matrixAttr.version &&
    cached.count === count &&
    cached.posAttr === posAttr &&
    cached.posVersion === posAttr.version
  ) {
    return cached.box
  }
  const box = cached?.box ?? new THREE.Box3()
  box.makeEmpty()
  for (let i = 0; i < count; i++) {
    mesh.getMatrixAt(i, instanceMatrix)
    scratchBox.copy(geoBox).applyMatrix4(instanceMatrix)
    box.union(scratchBox)
  }
  if (cached !== undefined) {
    cached.matrixAttr = matrixAttr
    cached.matrixVersion = matrixAttr.version
    cached.count = count
    cached.posAttr = posAttr
    cached.posVersion = posAttr.version
  } else {
    instancedBoundsCache.set(mesh, {
      box,
      matrixAttr,
      matrixVersion: matrixAttr.version,
      count,
      posAttr,
      posVersion: posAttr.version,
    })
  }
  return box
}

export interface NearestHit {
  readonly object: THREE.Object3D
  readonly instanceId: number | undefined
  readonly distance: number
}

function testObjectBox(
  ray: THREE.Ray,
  far: number,
  mesh: THREE.Mesh,
  instanceId: number | undefined,
  matrix: THREE.Matrix4,
  geoBox: THREE.Box3,
): void {
  const scale = transformRay(ray, matrix)
  if (scale === 0) return
  const tLocal = hitSlab(
    localOrigin.x, localOrigin.y, localOrigin.z,
    localDir.x, localDir.y, localDir.z,
    geoBox.min.x, geoBox.min.y, geoBox.min.z, geoBox.max.x, geoBox.max.y, geoBox.max.z,
    far === Infinity ? Infinity : far * scale * (1 + 1e-12),
  )
  if (tLocal !== Infinity) {
    pushCandidate(
      mesh, instanceId, tLocal / scale,
      localOrigin.x, localOrigin.y, localOrigin.z,
      localDir.x, localDir.y, localDir.z, scale,
    )
  }
}

function collectCandidates(raycaster: THREE.Raycaster, objects: readonly THREE.Object3D[]): void {
  const { ray, far, layers } = raycaster
  candidateCount = 0
  for (let i = 0; i < objects.length; i++) {
    const object = objects[i]!
    if (!(object instanceof THREE.Mesh) || !layers.test(object.layers)) continue
    const geoBox = freshBoundingBox(object.geometry)
    if (geoBox.isEmpty()) continue

    if (object instanceof THREE.InstancedMesh) {
      if (object.count === 0) continue
      const meshScale = transformRay(ray, object.matrixWorld)
      if (meshScale === 0) continue
      const agg = instancedAggregateBox(object, geoBox)
      const aggHit = hitSlab(
        localOrigin.x, localOrigin.y, localOrigin.z,
        localDir.x, localDir.y, localDir.z,
        agg.min.x, agg.min.y, agg.min.z, agg.max.x, agg.max.y, agg.max.z,
        far === Infinity ? Infinity : far * meshScale * (1 + 1e-12),
      )
      if (aggHit === Infinity) continue
      for (let inst = 0; inst < object.count; inst++) {
        object.getMatrixAt(inst, instanceMatrix)
        combinedMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix)
        testObjectBox(ray, far, object, inst, combinedMatrix, geoBox)
      }
      continue
    }

    testObjectBox(ray, far, object, undefined, object.matrixWorld, geoBox)
  }
}

function testCandidate(
  c: Candidate,
  raycaster: THREE.Raycaster,
  bestDist: number,
  hasBest: boolean,
  preferTie: boolean,
): NearestHit | null {
  const mesh = c.mesh!
  const { near, far } = raycaster
  const posAttr = unnormalizedPositionAttribute(mesh.geometry)
  const side = posAttr !== null ? resolveSingleSide(mesh.geometry, posAttr.count, mesh.material) : null
  if (side === null || posAttr === null) {
    fallbackHits.length = 0
    mesh.raycast(raycaster, fallbackHits)
    let closest: THREE.Intersection | null = null
    let limit = bestDist
    let found = hasBest
    let tieWins = preferTie
    for (const hit of fallbackHits) {
      if (
        hit.distance >= near &&
        hit.distance <= far &&
        (!found || hit.distance < limit || (tieWins && hit.distance === limit))
      ) {
        limit = hit.distance
        closest = hit
        found = true
        tieWins = false
      }
    }
    return closest === null ? null : { object: closest.object, instanceId: closest.instanceId, distance: closest.distance }
  }

  const bvh = getBvh(mesh.geometry)
  if (bvh === null || bvh.tris.length === 0) return null

  // Allow 1e-12 relative slack in local space so oblique ray `dirScale` rounding never
  // discards a hit that lies within [near, far] when measured in world space like Three.
  const minLocalT = near <= 0 ? 0 : near * c.dirScale * (1 - 1e-12)
  const maxLocalT = bestDist === Infinity ? Infinity : bestDist * c.dirScale * (1 + 1e-12)
  const triCount = bvh.tris.length / 3
  const pos = posAttr.array

  let localHit: number
  if (triCount > BVH_THRESHOLD) {
    localHit = intersectBvh(bvh, pos, c.ox, c.oy, c.oz, c.dx, c.dy, c.dz, side, minLocalT, maxLocalT)
  } else if (computeShear(c.ox, c.oy, c.oz, c.dx, c.dy, c.dz)) {
    localHit = testTriangles(pos, bvh.tris, 0, triCount, side, minLocalT, maxLocalT, Infinity)
  } else {
    localHit = Infinity
  }

  if (localHit === Infinity) return null
  worldPoint.set(c.ox + c.dx * localHit, c.oy + c.dy * localHit, c.oz + c.dz * localHit)
  if (c.instanceId !== undefined && mesh instanceof THREE.InstancedMesh) {
    mesh.getMatrixAt(c.instanceId, instanceMatrix)
    combinedMatrix.multiplyMatrices(mesh.matrixWorld, instanceMatrix)
    worldPoint.applyMatrix4(combinedMatrix)
  } else {
    worldPoint.applyMatrix4(mesh.matrixWorld)
  }
  const worldDist = raycaster.ray.origin.distanceTo(worldPoint)
  return worldDist >= near &&
    worldDist <= far &&
    (!hasBest || worldDist < bestDist || (preferTie && worldDist === bestDist))
    ? { object: mesh, instanceId: c.instanceId, distance: worldDist }
    : null
}

/**
 * Finds the single nearest intersection across `objects` with front-to-back AABB pruning
 * and lazy Triangle BVH acceleration. Falls back to Three's `raycast` for non-standard
 * geometries, normalized/non-Float32 attributes, or uncovered/mixed-side multi-material arrays.
 */
export function pickNearest(raycaster: THREE.Raycaster, objects: readonly THREE.Object3D[]): NearestHit | null {
  try {
    collectCandidates(raycaster, objects)

    // Insertion sort the handful of AABB hits front-to-back (stable on `order`).
    for (let i = 1; i < candidateCount; i++) {
      const key = candidates[i]!
      let j = i - 1
      while (j >= 0 && candidates[j]!.tEntry > key.tEntry) {
        candidates[j + 1] = candidates[j]!
        j--
      }
      candidates[j + 1] = key
    }

    let best: NearestHit | null = null
    let bestDist = raycaster.far
    let bestOrder = Infinity
    for (let i = 0; i < candidateCount; i++) {
      const c = candidates[i]!
      if (best !== null && c.tEntry > bestDist * (1 + 1e-12)) break
      if (c.tEntry > bestDist * (1 + 1e-12)) break
      const hit = testCandidate(c, raycaster, bestDist, best !== null, c.order < bestOrder)
      if (hit !== null) {
        best = hit
        bestDist = hit.distance
        bestOrder = c.order
      }
    }
    return best
  } finally {
    // Release strong references to scene meshes so disposed scenes can be garbage-collected.
    for (let i = 0; i < candidateCount; i++) {
      candidates[i]!.mesh = null
    }
    fallbackHits.length = 0
    candidateCount = 0
  }
}
