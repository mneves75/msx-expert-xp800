/**
 * Main unit — Gradiente Expert XP-800 "CONSOLE MOD. C-1".
 *
 * Dimensions and labels come from `docs/SPEC.md` §2; everything else was measured off
 * `reference/raw/CF3000_and_XP800.jpg` and `reference/raw/Gradiente_expert_XP-800_back.jpg`.
 *
 * Construction rules that matter for the look:
 *  - Every outer vertical edge is a *real* 5.5 mm fillet (`extrudedBox`), never a normal map:
 *    sharp edges are the single biggest CG tell.
 *  - The upper shell overhangs the fascia by 3 mm. The thin dark line of its contact shadow is
 *    a signature read of the object.
 *  - Silkscreen is a separate, slightly raised decal layer (SPEC §4), never baked into the
 *    substrate albedo.
 *  - Case plastic always comes from `ctx.materials`. Locally built materials are limited to
 *    decal layers, lenses and label stock, which the library does not cover.
 */

import * as THREE from 'three'

import {
  mergeGeometries,
  mergeVertices,
  toCreasedNormals,
} from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { yieldToMain } from '../core/cooperative'
import { derive, PALETTE, spreadWear, type MaterialLibrary } from '../core/Materials'
import { catenary } from '../interaction/Physics'
import { createRng, silkscreenDecal, type DecalDraw } from '../textures/procedural'
import type { InteractiveUserData, ModuleContext, PowerState, SceneModule } from '../core/types'
import { clamp01 } from '../core/util'
import { circlePath, planarUV, roundedRectHole, roundedRectShape, roundRectPath } from './geom'

// ---------------------------------------------------------------------------
// Master dimensions (SPEC §2)
// ---------------------------------------------------------------------------

/** Millimetres → metres. Every literal below is written in mm for readability. */
const mm = (v: number): number => v / 1000

const BODY_W = mm(400)
const BODY_D = mm(305)

/**
 * Fascia band: in the front elevation of `CF3000_and_XP800.jpg` the black panel runs ~68 % of
 * the 92 mm height under a thin brown lid lip. That ratio is what makes a render read as an
 * XP-800 instead of a generic 1980s AV component.
 */
const FASCIA_H = mm(61)

/**
 * Upper-shell (lid) height before the rear rise is sheared in. The rise drops the front lip by
 * REAR_RISE / 2, so the *visible* front band is ~27 mm.
 */
const SHELL_H = mm(31)

/**
 * Rear rise: SPEC's ~1.5° across the 305 mm depth (≈8 mm), sheared about the shell's mid-depth
 * so the body reads 92 mm tall overall: 88 mm at the front lip, 96 mm at the back.
 */
const REAR_RISE = BODY_D * Math.tan((1.5 * Math.PI) / 180)

/** The body stands on 6 mm feet. */
const Y_BODY_BOTTOM = mm(6)
const Y_FASCIA_TOP = Y_BODY_BOTTOM + FASCIA_H

/**
 * Z planes, front positive. The front elevation steps through four depths, which produces the
 * value ladder of the reference photograph (mid-value lid → bright lip → near-black panel):
 *
 *   Z_SHELL_FRONT        lid, the frontmost plane
 *   Z_RAIL_FRONT         −0.5 mm  case rail + the plain right-hand block
 *   Z_FASCIA_FRONT       −3.0 mm  the black insert panel, in the lid's shadow
 *   Z_CHASSIS_FRONT      −9.0 mm  chassis moulding the panel is set into
 *
 * The chassis has to clear the *deepest* front feature, not just the panel: the cartridge
 * recess floor lands at −5.5 mm and the POWER strip floor at −4.5 mm. Any further forward and
 * its brown face shows through every opening in the panel.
 */
const Z_SHELL_FRONT = BODY_D / 2
const Z_RAIL_FRONT = Z_SHELL_FRONT - mm(0.5)
const Z_FASCIA_FRONT = Z_SHELL_FRONT - mm(3)
const Z_CHASSIS_FRONT = Z_SHELL_FRONT - mm(9)
const Z_BACK_OUTER = -BODY_D / 2
const Z_PLATE_FACE = Z_BACK_OUTER + mm(2)
const Z_BODY_BACK = Z_BACK_OUTER + mm(4)

/**
 * Fillets, non-uniform on purpose: a moulded ABS shell never carries one radius on every edge,
 * and the same bevel everywhere reads as modelled rather than tooled.
 */
const CORNER_R = mm(5.5)
const LID_EDGE_BEVEL = mm(1.4)
const LIP_FILLET = mm(1)
/** Side-wall draft, degrees. Mould release taper — the walls are not parallel. */
const DRAFT_DEG = 1.2

/** Back plate, and the top of the frame round it. */
const PLATE_W = mm(394)
const PLATE_H = mm(84)
const Y_PLATE_TOP = mm(93)
const Y_PLATE_MID = Y_PLATE_TOP - PLATE_H / 2
const Y_FRAME_TOP = mm(102)

// --- Front fascia layout, in millimetres from the left edge and down from the fascia top.
// Every number is measured off `CF3000_and_XP800.jpg`.

/** The black insert panel stops here; the rest of the front is plain case moulding. */
const PANEL_R_MM = 290

/** The opening the insert fills: 1.6 mm inside the case rail, 1.2 mm below the lid. In metres. */
const PANEL_OPENING = {
  w: mm(PANEL_R_MM) - mm(1.6),
  h: Y_FASCIA_TOP - mm(1.2) - (Y_BODY_BOTTOM + mm(1.6)),
  cx: -BODY_W / 2 + (mm(1.6) + mm(PANEL_R_MM)) / 2,
  cy: (Y_BODY_BOTTOM + mm(1.6) + (Y_FASCIA_TOP - mm(1.2))) / 2,
} as const

/** Adds the size and centre to a front-panel rectangle. */
const rect = (r: { x0: number; x1: number; y0: number; y1: number }) => ({
  ...r,
  w: r.x1 - r.x0,
  h: r.y1 - r.y0,
  cx: (r.x0 + r.x1) / 2,
  cy: (r.y0 + r.y1) / 2,
})

/** Recessed cartridge zone. Its left edge is the signature diagonal, `x0` → `x0Bottom`. */
const RECESS = { ...rect({ x0: 58, x1: 286, y0: 13, y1: 55 }), x0Bottom: 86, depth: mm(2.5) }
const Z_RECESS_FLOOR = Z_FASCIA_FRONT - RECESS.depth

/** Cartridge bays inside the recess. The cover size already leaves out the parting gap. */
const COVER_W = mm(106)
const COVER_H = mm(29)
const COVER_TOP_MM = 22
const COVER_MID_MM = 36.5
const BAY_A_X_MM = 62
const BAY_B_X_MM = 176
/** Cover front face, in the hinge pivot's local frame (recess floor at z = 0). */
const COVER_FACE_Z = RECESS.depth - mm(0.8)

/** Glossy recessed POWER strip. Its floor is at `z`. */
const POWER_STRIP = { ...rect({ x0: 4, x1: 56, y0: 13, y1: 27 }), z: Z_FASCIA_FRONT - mm(1.5) }

/** Ten pushbuttons, 2 rows × 5 columns, in a shallow bezel whose floor is at `z`. */
const BUTTONS = {
  bezel: { ...rect({ x0: 8, x1: 42, y0: 32, y1: 52 }), z: Z_FASCIA_FRONT - mm(0.9) },
  x0: 10.6,
  pitch: 5.6,
  capW: 4.5,
  capH: 2.5,
  rowY: [39.4, 46.2],
}

/** UV scale: planar projection unit for the case geometry. */
const UV_SCALE = 0.4

/**
 * Case grain repeat: one texture tile every 10 mm of surface. The pebble field's coarse Worley
 * cell is ~18 px of a 1024² map, so the grain cell lands at **0.176 mm**, inside the
 * 0.10–0.40 mm band of real Mold-Tech tooling grain. Ten times coarser reads as pebbled vinyl.
 */
const GRAIN_REPEAT = UV_SCALE / 0.01

/** Repeat of the wear, dust and smudges: one tile every 230 mm, wider than any face but the lid. */
const WEAR_REPEAT = UV_SCALE / 0.23

/**
 * Back-plate paint albedo. Warm khaki-silver, NOT a cool grey: the reference plate samples
 * srgb(178,179,161) lit / srgb(140,143,122) shaded, hue ≈ 65°. The rim strip is the only strong
 * source reaching this face and drifts a neutral albedo cool, so the value is biased warm to
 * land the *rendered* pixel on R ≥ G > B with B/R ≈ 0.89.
 *
 * Its luminance carries the legends. Silkscreen ink tops out near 0.8 linear, so a bright paint
 * (0.62 linear) left them at 1.05× the background, *invisible*. The real plate is a mid-grey,
 * 0.40 linear, which gives the ~1.7× of the photograph.
 */
const PLATE_ALBEDO = 0xaba995

// ---------------------------------------------------------------------------
// Coordinate, geometry and mesh helpers
// ---------------------------------------------------------------------------

/** Front-face X from a millimetre offset measured left→right as photographed. */
const fx = (v: number): number => -BODY_W / 2 + mm(v)
/** Fascia-band Y from a millimetre offset measured down from the fascia top. */
const fy = (v: number): number => Y_FASCIA_TOP - mm(v)
/** Back-plate X, millimetres left→right *as seen from behind*. */
const bx = (v: number): number => PLATE_W / 2 - mm(v)
/** Back-plate Y, millimetres down from the plate's top edge. */
const by = (v: number): number => Y_PLATE_TOP - mm(v)

/** Normalises any primitive into the merge-compatible shape: non-indexed, planar UVs. */
function prep(geo: THREE.BufferGeometry, scale = UV_SCALE): THREE.BufferGeometry {
  const out = planarUV(geo, scale)
  out.clearGroups()
  return out
}

interface ExtrudeOptions {
  readonly depth: number
  /** Round on both rims. Square-cut unless given. */
  readonly bevel?: number
  readonly bevelSegments?: number
  readonly curveSegments: number
}

function extrude(shape: THREE.Shape, o: ExtrudeOptions): THREE.BufferGeometry {
  const bevel = o.bevel ?? 0
  return new THREE.ExtrudeGeometry(shape, {
    depth: o.depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: o.bevelSegments ?? 2,
    curveSegments: o.curveSegments,
  })
}

/** Welds an extrusion, smooths the normals of edges flatter than `creaseDeg`, projects UVs. */
function finish(geo: THREE.BufferGeometry, creaseDeg: number): THREE.BufferGeometry {
  geo.deleteAttribute('normal')
  geo.deleteAttribute('uv')
  return prep(toCreasedNormals(mergeVertices(geo, 1e-6), THREE.MathUtils.degToRad(creaseDeg)))
}

/** A finished extrusion of an upright profile, from `z` towards +Z. */
function extrudeZ(
  shape: THREE.Shape,
  z: number,
  creaseDeg: number,
  o: ExtrudeOptions,
): THREE.BufferGeometry {
  const geo = extrude(shape, o)
  geo.translate(0, 0, z)
  return finish(geo, creaseDeg)
}

/**
 * A full-width case moulding, `BODY_W × h × d` centred on the origin: a rounded-rectangle profile
 * (in XZ) extruded along Y, with a bevel closing the top and bottom. `RoundedBoxGeometry` rounds
 * every edge with one radius, which is exactly what a case moulding does not have.
 */
function extrudedBox(h: number, d: number, bevel: number, bevelSegments: number): THREE.BufferGeometry {
  const shape = roundedRectShape(BODY_W - 2 * bevel, d - 2 * bevel, CORNER_R - bevel)
  const geo = extrude(shape, { depth: h - 2 * bevel, bevel, bevelSegments, curveSegments: 9 })
  // Shape plane (XY, extruded +Z) → world (XZ profile, extruded +Y).
  geo.rotateX(-Math.PI / 2)
  geo.translate(0, bevel - h / 2, 0)
  return finish(geo, 46)
}

/** Axis-aligned box positioned by its centre. */
function boxAt(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d)
  g.translate(x, y, z)
  return prep(g)
}

function makeMesh<M extends THREE.Material>(
  name: string,
  geometry: THREE.BufferGeometry,
  material: M,
  shadows: 'none' | 'cast' | 'receive' | 'both',
): THREE.Mesh<THREE.BufferGeometry, M> {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.castShadow = shadows === 'cast' || shadows === 'both'
  mesh.receiveShadow = shadows === 'receive' || shadows === 'both'
  return mesh
}

/** Makes `object` a part the visitor can point at. */
function tag(object: THREE.Object3D, data: InteractiveUserData): void {
  Object.assign(object.userData, data)
}

// ---------------------------------------------------------------------------
// Canvas 2D helpers for the silkscreen / label artwork
// ---------------------------------------------------------------------------

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif'

type Points = readonly (readonly [number, number])[]

/** Starts a path of separate open polylines, their points in units of `s` pixels. */
function trace(ctx: CanvasRenderingContext2D, s: number, ...lines: readonly Points[]): void {
  ctx.beginPath()
  for (const line of lines) {
    line.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x * s, y * s)
      else ctx.lineTo(x * s, y * s)
    })
  }
}

/** `steps + 1` points about `(cx, cy)`; `at` maps 0–1 to an angle and a radius. */
function polar(
  cx: number,
  cy: number,
  steps: number,
  at: (t: number) => readonly [angle: number, radius: number],
): Points {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [angle, radius] = at(i / steps)
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius] as const
  })
}

interface TextOptions {
  readonly size: number
  readonly weight: string
  /** Extra letter spacing. Gradiente's silkscreen is widely tracked. */
  readonly tracking?: number
  /** Left unless given. */
  readonly align?: 'center' | 'right'
  /** Horizontal squeeze; < 1 gives the condensed grotesk of the real panel. */
  readonly condense?: number
}

/** Selects the font and returns the width `drawText` will take. */
function measureText(ctx: CanvasRenderingContext2D, str: string, o: TextOptions): number {
  const condense = o.condense ?? 1
  const tracking = o.tracking ?? 0
  ctx.font = `${o.weight} ${o.size}px ${SANS}`
  let total = 0
  for (const ch of str) total += ctx.measureText(ch).width * condense + tracking
  return total - tracking
}

/** Draws `str` with manual tracking and optional condensing. Returns its width. */
function drawText(
  ctx: CanvasRenderingContext2D,
  str: string,
  x: number,
  y: number,
  o: TextOptions,
): number {
  const condense = o.condense ?? 1
  const tracking = o.tracking ?? 0
  const width = measureText(ctx, str, o)
  let cursor = o.align === 'center' ? x - width / 2 : o.align === 'right' ? x - width : x
  for (const ch of str) {
    const w = ctx.measureText(ch).width
    ctx.save()
    ctx.translate(cursor, y)
    ctx.scale(condense, 1)
    ctx.fillText(ch, 0, 0)
    ctx.restore()
    cursor += w * condense + tracking
  }
  return width
}

/** A labelled outline on the back plate, in plate millimetres. */
interface GroupBox {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly label: readonly string[]
  /** Where the label interrupts the outline, from `x`. */
  readonly labelX: number
  readonly labelSize?: number
  /** Which edge the label sits on: the top one unless given. */
  readonly edge?: 'bottom'
}

/**
 * The panel's characteristic group outline: a rounded rectangle whose rule is interrupted by
 * its legend. The full outline is stroked and the legend's footprint punched back out, which
 * keeps the joins clean. `s` is pixels per millimetre.
 */
function groupBox(ctx: CanvasRenderingContext2D, s: number, o: GroupBox): void {
  const x = o.x * s
  const y = o.y * s
  const size = (o.labelSize ?? 3.2) * s
  // Gradiente's panel legends are a bold condensed grotesk, never book weight.
  const legend: TextOptions = { size, weight: '700', tracking: size * 0.07, condense: 0.9 }
  const blockH = size * 1.18 * o.label.length
  // Top legends hang above their rule; bottom legends drop below it.
  const top = o.edge === 'bottom' ? y + o.h * s - size * 0.24 : y - blockH + size * 0.28

  ctx.save()
  roundRectPath(ctx, x, y, o.w * s, o.h * s, 1.4 * s)
  ctx.stroke()
  const widest = Math.max(...o.label.map((line) => measureText(ctx, line, legend)))
  const pad = size * 0.34
  ctx.globalCompositeOperation = 'destination-out'
  ctx.fillStyle = '#000'
  ctx.fillRect(x + o.labelX * s - pad, top - size * 0.2, widest + pad * 2, blockH + size * 0.3)
  ctx.restore()

  o.label.forEach((line, i) => {
    drawText(ctx, line, x + o.labelX * s, top + size * (i + 0.82) * 1.18 - size * 0.18, legend)
  })
}

/** Bold text along an arc: over the top of the circle, or upright along its bottom (`flip`). */
function arcText(
  ctx: CanvasRenderingContext2D,
  str: string,
  cx: number,
  cy: number,
  radius: number,
  size: number,
  flip: boolean,
): void {
  const dir = flip ? -1 : 1
  const advance = (ch: string): number => ctx.measureText(ch).width + size * 0.1
  ctx.save()
  ctx.font = `bold ${size}px ${SANS}`
  ctx.textAlign = 'center'
  let total = 0
  for (const ch of str) total += advance(ch)
  let angle = (-dir * Math.PI) / 2 - (dir * (total / radius)) / 2
  for (const ch of str) {
    const halfStep = (dir * (advance(ch) / radius)) / 2
    angle += halfStep
    ctx.save()
    ctx.translate(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
    ctx.rotate(angle + (dir * Math.PI) / 2)
    ctx.fillText(ch, 0, 0)
    ctx.restore()
    angle += halfStep
  }
  ctx.restore()
}

/**
 * The `⊚gradiente` badge: a solid roundel with a dark eye, then the wordmark in a heavy
 * geometric lowercase (`reference/raw/Gradiente_Logo_Detail.jpg`). Drawn from `x` at
 * cap-height `size`; returns the total width.
 */
function gradienteBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  baseline: number,
  size: number,
): number {
  const r = size * 0.66
  const cy = baseline - size * 0.36
  const cx = x + r
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fill()
  // A thin spiral cut leaves three fat rings joined into one stroke, as in the photograph.
  // Drawing the spiral itself instead reads as a lower-case "c" at silkscreen size.
  ctx.globalCompositeOperation = 'destination-out'
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(1, r * 0.14)
  trace(ctx, 1, polar(cx, cy, 72, (t) => [-Math.PI * 0.42 + t * 2.1 * Math.PI * 2, r * (0.86 - 0.54 * t)]))
  ctx.stroke()
  // The dark eye at the centre.
  ctx.beginPath()
  ctx.arc(cx - r * 0.06, cy, r * 0.17, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // Reference: the wordmark starts a tenth of the cap height after the roundel.
  const gap = size * 0.1
  const wordmark = drawText(ctx, 'gradiente', x + r * 2 + gap, baseline, {
    size: size * 1.16, weight: 'bold', tracking: -size * 0.035, condense: 0.9,
  })
  return r * 2 + gap + wordmark
}

/** Strokes of the MSX logotype in a unit box: x right, y down from the cap line. */
const MSX_GLYPHS: readonly { readonly path: Points; readonly advance: number }[] = [
  // M — two peaks, drawn bottom-left → up → down → up → down.
  { path: [[0, 1], [0.3, 0.06], [0.6, 1], [0.9, 0.06], [1.2, 1]], advance: 1.34 },
  // S — angular: flat top bar, long diagonal, flat bottom bar.
  { path: [[0.94, 0.08], [0.1, 0.08], [0.78, 0.92], [-0.04, 0.92]], advance: 1.06 },
  // X — two strokes that genuinely cross, so neither gets a mitre at the join.
  { path: [[0, 0.06], [0.92, 1]], advance: 0 },
  { path: [[0.92, 0.06], [0, 1]], advance: 0.92 },
]

/**
 * The MSX logotype. It is *not* a font but heavy angular chevrons with mitred joins and a
 * slight forward slant; no installed face is close enough, and a bold italic sans is the most
 * obvious tell on the covers. `cx`/`baseline` position the mark; `size` is its cap height.
 */
export function msxLogotype(
  ctx: CanvasRenderingContext2D, cx: number, baseline: number, size: number, ink = 'rgba(96,93,88,0.85)',
): void {
  const slant = 0.16
  const width = MSX_GLYPHS.reduce((sum, glyph) => sum + glyph.advance, 0)
  const left = cx - (width * size) / 2
  ctx.save()
  ctx.strokeStyle = ink
  ctx.lineWidth = size * 0.26
  ctx.lineJoin = 'miter'
  ctx.lineCap = 'butt'
  ctx.miterLimit = 6
  let pen = 0
  for (const { path, advance } of MSX_GLYPHS) {
    // The slant leans the top of the mark right.
    const points = path.map(
      ([x, y]) => [left + (pen + x + (1 - y) * slant) * size, baseline - size + y * size] as const,
    )
    trace(ctx, 1, points)
    ctx.stroke()
    pen += advance
  }
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Decal artwork — front
// ---------------------------------------------------------------------------

const INK_WHITE = '#E6E3DA'
/**
 * Back-plate silkscreen: brighter and cooler than the front ink, to keep a real contrast ratio
 * against the warm khaki plate (the reference measures ≈1.6:1).
 */
const INK_BACK = '#FBFAF4'
/** Label strips of slots A and B: blue and teal in the photograph. */
const INK_SLOTS = { A: '#2E7CC8', B: '#1F9A93' } as const
const INK_AMBER = '#C9A55E'

/**
 * Illegible micro-legend: at 1.2 mm cap height the pad print on the real machine resolves to
 * nothing but stroke rhythm, so that is what is drawn. No label is invented.
 */
function microLegend(
  ctx: CanvasRenderingContext2D,
  cx: number,
  y: number,
  width: number,
  height: number,
  rng: () => number,
): void {
  let x = cx - width / 2
  const end = cx + width / 2
  while (x < end) {
    const glyph = height * (0.45 + rng() * 0.5)
    if (x + glyph > end) break
    ctx.fillRect(x, y, glyph, height)
    x += glyph + height * (0.28 + rng() * 0.3)
  }
}

/** The black insert panel: the `⊚gradiente  PERSONAL COMPUTER` lockup hard against the lid seam. */
function drawFasciaPanel(ctx: CanvasRenderingContext2D, w: number): void {
  const s = w / (PANEL_R_MM - 1.6) // px per mm
  const baseline = 9.6 * s
  const badgeW = gradienteBadge(ctx, 9 * s, baseline, 4.6 * s)
  // Reference: starts ~0.5 em of cap height after the wordmark, set far tighter than default.
  drawText(ctx, 'PERSONAL COMPUTER', 9 * s + badgeW + 2.3 * s, baseline - 0.3 * s, {
    size: 2.5 * s, weight: '600', tracking: 0.34 * s, condense: 0.8,
  })
}

/** Glossy POWER strip: the legend, small and left of centre, and its secondary line beneath. */
function drawPowerStrip(ctx: CanvasRenderingContext2D, w: number): void {
  const s = w / POWER_STRIP.w
  drawText(ctx, 'POWER', 16 * s, 6.6 * s, {
    size: 2.4 * s, weight: '600', tracking: 0.18 * s, condense: 0.86,
  })
  microLegend(ctx, 21 * s, 9.0 * s, 9 * s, 1.1 * s, createRng(0x9911ab))
}

/** Micro-legend rows above each button row. */
function drawButtonBezel(ctx: CanvasRenderingContext2D, w: number): void {
  const bz = BUTTONS.bezel
  const s = w / bz.w
  ctx.fillStyle = 'rgba(226,223,214,0.62)'
  const rng = createRng(0x33ce07)
  for (const rowY of BUTTONS.rowY) {
    for (let col = 0; col < 5; col++) {
      const cx = (BUTTONS.x0 - bz.x0 + col * BUTTONS.pitch + BUTTONS.capW / 2) * s
      microLegend(ctx, cx, (rowY - bz.y0 - 3.1) * s, 4.2 * s, 0.9 * s, rng)
    }
  }
}

/**
 * Floor of the cartridge recess: the blue and teal `CARTRIDGE` label strips, each tapering into a
 * thin rule that ends in a boxed slot letter. The box is a crisp *square* outline, ~1.4× the
 * rule's height, tight against the bay.
 */
function drawRecess(ctx: CanvasRenderingContext2D, w: number): void {
  const s = w / RECESS.w // px per mm
  ctx.lineWidth = Math.max(1, 0.26 * s)
  ctx.lineJoin = 'miter'
  for (const [x0, letter] of [[BAY_A_X_MM, 'A'], [BAY_B_X_MM, 'B']] as const) {
    // Local millimetres inside the recess.
    const l = x0 - RECESS.x0
    const r = l + 106
    ctx.fillStyle = INK_SLOTS[letter]
    trace(ctx, s, [[l, 1.6], [l + 26, 1.6], [l + 29.5, 3.4], [r - 8.2, 3.4], [r - 8.2, 4.5], [l, 4.5]])
    ctx.closePath()
    ctx.fill()

    ctx.fillStyle = INK_WHITE
    drawText(ctx, 'CARTRIDGE', (l + 3.4) * s, 3.8 * s, {
      size: 2.2 * s, weight: '600', tracking: 0.24 * s, condense: 0.8,
    })
    const boxX = (r - 8.2) * s
    const boxY = 0.9 * s
    const boxH = 5.4 * s
    ctx.strokeRect(boxX, boxY, boxH, boxH)
    drawText(ctx, letter, boxX + boxH / 2, boxY + boxH * 0.79, {
      size: 3.6 * s, weight: 'bold', align: 'center', condense: 0.88,
    })
  }
}

/**
 * Cartridge dust-cover face. Only the `MSX` logotype is printed here, in a *dark* grey on dark
 * grey plastic at roughly 1.5:1 contrast: on the real machine it is the specular difference of
 * the raised ink at grazing angles that makes it readable, not albedo.
 */
function drawCoverFace(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const s = w / 106 // px per mm
  msxLogotype(ctx, 56 * s, h * 0.62, 4.0 * s)
}

/** The amber decal the service shop stuck to the lid. The wear map draws the scratches. */
function drawServiceLabel(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const rnd = createRng(0x51f3c7)
  const s = w / 400 // px per mm

  // Amber service decal (SPEC §2.2). Reference: a ~68 × 14 mm orange-brown strip on the top shell, left of
  // centre and about 60 mm back from the front lip, ink long since faded, one corner lifted.
  const sx = 34 * s
  const sy = h - 78 * s
  const sw = 68 * s
  const sh = 14 * s
  ctx.save()
  ctx.translate(sx, sy)
  ctx.rotate(-0.018)
  ctx.fillStyle = '#6A4022'
  trace(ctx, 1, [[0, 0], [sw, 0.6], [sw - 1.5, sh], [1.2, sh - 0.4]])
  ctx.closePath()
  ctx.fill()
  // Illegible remains of the printing.
  ctx.fillStyle = 'rgba(52,34,20,0.5)'
  microLegend(ctx, sw * 0.44, sh * 0.34, sw * 0.66, sh * 0.16, rnd)
  microLegend(ctx, sw * 0.42, sh * 0.62, sw * 0.58, sh * 0.14, rnd)
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Decal artwork — back panel. Every table is in plate millimetres.
// ---------------------------------------------------------------------------

/**
 * Every punched vent slot, shared by the artwork and the geometry. Each bank's seed drives a
 * ±3 % length jitter: punched slots are never array-modifier perfect, and a bank of identical
 * ones is a loud CG tell.
 */
const VENT_SLOTS = [
  { x0: 1, x1: 157, y0: 2, y1: 16, pitch: 3.7, slotW: 1.7, seed: 0x11a3 },
  // Traced off the reference at 2.6×: the second row runs on to just short of the earth post.
  { x0: 2, x1: 106, y0: 19, y1: 33, pitch: 3.7, slotW: 1.7, seed: 0x22b7 },
  { x0: 317, x1: 386, y0: 1, y1: 19, pitch: 3.7, slotW: 1.7, seed: 0x33c1 },
  { x0: 296, x1: 312, y0: 39, y1: 41, pitch: 4.2, slotW: 15.6, seed: 0x44d5 },
  { x0: 296, x1: 312, y0: 43, y1: 45, pitch: 4.2, slotW: 15.6, seed: 0x55e9 },
].flatMap((bank) => {
  const rng = createRng(bank.seed)
  const cy = (bank.y0 + bank.y1) / 2
  const slots = []
  for (let x = bank.x0; x <= bank.x1 - bank.slotW + 1e-9; x += bank.pitch) {
    const h = (bank.y1 - bank.y0) * (1 + (rng() - 0.5) * 0.06)
    slots.push({ x, y0: cy - h / 2, y1: cy + h / 2, w: bank.slotW })
  }
  return slots
})

/**
 * Round ports. The artwork paints a contact-AO `halo` round each mouth. The sockets also need a
 * real `hole` in the plate: without it they are modelled *into* 4 mm of solid steel, and render
 * as an empty ring.
 */
const ROUND_PORTS = [
  { x: 29.5, y: 63, halo: 8.4 },
  { x: 54, y: 57, halo: 6.4, hole: 2.5 },
  { x: 54, y: 70.5, halo: 6.4, hole: 2.5 },
  { x: 80, y: 66, halo: 9.6, hole: 5.5 },
  { x: 107, y: 66, halo: 9.6, hole: 5.5 },
  { x: 92, y: 31, halo: 5.6 },
  { x: 246, y: 25, halo: 10.6, hole: 6.4 },
  { x: 330, y: 66, halo: 5.8 },
  { x: 386, y: 70, halo: 6.8 },
]

/**
 * Rectangular ports, likewise. The holes of the two shrouded headers leave a ~2 mm gap round the
 * housing, which reads as a dark line rather than as a decal.
 */
const RECT_PORTS = [
  { x: 161.5, y: 31, halo: { w: 96, h: 17 }, hole: { w: 92.4, h: 15.0 } },
  { x: 295, y: 30, halo: { w: 54, h: 16 }, hole: { w: 52.4, h: 13.8 } },
  { x: 348, y: 65, halo: { w: 15, h: 29 } },
  { x: 367, y: 65, halo: { w: 15, h: 29 } },
]

/** The screws that hold the plate to the chassis. */
const CHASSIS_SCREWS = [
  { x: 4, y: 50, r: 2.4 },
  { x: 4, y: 76, r: 2.4 },
  { x: 390, y: 60, r: 2.4 },
  { x: 390, y: 78, r: 2.4 },
  { x: 197, y: 79, r: 2.4 },
] as const

/** Every screw on the panel, connector fixings included. */
const PANEL_SCREWS = [
  ...CHASSIS_SCREWS,
  { x: 80, y: 52.5, r: 1.9 },
  { x: 107, y: 52.5, r: 1.9 },
  { x: 230, y: 25, r: 2.1 },
  { x: 262, y: 25, r: 2.1 },
  { x: 359, y: 42.5, r: 2.1 },
  { x: 389, y: 42.5, r: 2.1 },
] as const

/**
 * Grime, oxidation and contact occlusion, painted *under* the silkscreen: staining along the
 * bottom edge, a soot halo at the mouth of every aperture (the contact AO no SSAO radius is
 * small enough to catch), rust round the earth post, and dust in the bottom of the vent slots.
 */
function paintPanelGrime(ctx: CanvasRenderingContext2D, s: number, w: number, h: number): void {
  const smudge = (cx: number, cy: number, rx: number, ry: number, a: number, tint: string): void => {
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    g.addColorStop(0, `rgba(${tint},${a})`)
    g.addColorStop(0.55, `rgba(${tint},${(a * 0.45).toFixed(3)})`)
    g.addColorStop(1, `rgba(${tint},0)`)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(rx, ry)
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(0, 0, 1, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  // Bottom-edge staining: 40 years of dust washing down the plate.
  const wash = ctx.createLinearGradient(0, h * 0.7, 0, h)
  wash.addColorStop(0, 'rgba(22,22,18,0)')
  wash.addColorStop(1, 'rgba(22,22,18,0.26)')
  ctx.fillStyle = wash
  ctx.fillRect(0, h * 0.7, w, h * 0.3)

  // Contact occlusion + plug-scuff halo at every aperture.
  for (const { x, y, halo } of ROUND_PORTS) {
    smudge(x * s, y * s, halo * 1.9 * s, halo * 1.9 * s, 0.30, '16,16,13')
  }
  for (const { x, y, halo } of RECT_PORTS) {
    smudge(x * s, y * s, halo.w * 0.75 * s, halo.h * 1.5 * s, 0.26, '16,16,13')
  }

  // The earth post is the one place bare steel meets paint — it rusts outward.
  smudge(92 * s, 31 * s, 10 * s, 8 * s, 0.22, '74,48,24')

  // Blotchy paint mottling: the plate is never one flat value.
  const rng = createRng(0x5ad10c)
  for (let i = 0; i < 90; i++) {
    const cx = rng() * w
    const cy = rng() * h
    smudge(cx, cy, (6 + rng() * 26) * s, (4 + rng() * 14) * s, 0.05 + rng() * 0.07, '26,26,22')
  }

  // Dust in the bottom third of every slot, plus a dark lip at both ends of the mouth.
  for (const slot of VENT_SLOTS) {
    const sh = slot.y1 - slot.y0
    ctx.fillStyle = 'rgba(148,146,128,0.12)'
    ctx.fillRect(slot.x * s, (slot.y1 - sh * 0.3) * s, slot.w * s, sh * 0.3 * s)
    ctx.fillStyle = 'rgba(16,14,10,0.28)'
    for (const y of [slot.y0, slot.y1]) {
      ctx.fillRect((slot.x - 0.25) * s, (y - 0.25) * s, (slot.w + 0.5) * s, 0.5 * s)
    }
  }

  // Horizontal micro-scratch band: only ever seen at grazing incidence.
  for (let i = 0; i < 260; i++) {
    const x = rng() * w
    const y = rng() * h
    const len = (4 + rng() * 40) * s
    ctx.strokeStyle = `rgba(232,228,214,${(0.02 + rng() * 0.05).toFixed(3)})`
    ctx.lineWidth = 0.4 + rng() * 0.9
    trace(ctx, 1, [[x, y], [x + len, y + len * 0.17]])
    ctx.stroke()
  }

  // Rub-through where hands grip the plate edges: paint thins, albedo lifts.
  const edge = ctx.createLinearGradient(0, 0, 0, h)
  edge.addColorStop(0, 'rgba(226,222,206,0.10)')
  edge.addColorStop(0.12, 'rgba(226,222,206,0)')
  ctx.fillStyle = edge
  ctx.fillRect(0, 0, w, h)
}

/** Oxidation halo bleeding into the paint around a chassis screw head. */
function rustRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  const g = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 1.7)
  g.addColorStop(0, 'rgba(104,64,32,0.20)')
  g.addColorStop(1, 'rgba(104,64,32,0)')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(cx, cy, r * 1.9, 0, Math.PI * 2)
  ctx.fill()
}

/** The full back-panel silkscreen. `w` maps to 394 mm, `h` to 84 mm. */
function drawBackPanel(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const s = w / 394
  // SPEC §2.2 rules measure ~0.5 mm on the reference plate; 0.24 mm goes sub-pixel in the mips.
  const line = Math.max(1.6, 0.5 * s)
  /** `drawText` with every length in plate millimetres. */
  const text = (str: string, x: number, y: number, o: TextOptions): void => {
    drawText(ctx, str, x * s, y * s, { ...o, size: o.size * s, tracking: (o.tracking ?? 0) * s })
  }

  paintPanelGrime(ctx, s, w, h)

  // The context arrives with this ink set, but `paintPanelGrime` leaves its own styles behind.
  ctx.fillStyle = INK_BACK
  ctx.strokeStyle = INK_BACK
  ctx.lineWidth = line

  // ── Left audio / video cluster ───────────────────────────────────────────
  groupBox(ctx, s, { x: 19, y: 47, w: 23, h: 32, label: ['SPEAKER', 'LEVEL'], labelX: 1.5 })
  // Travel arc: a broad printed ring over the knob, open at the bottom between − and +.
  ctx.save()
  ctx.lineWidth = 1.7 * s
  ctx.lineCap = 'butt'
  ctx.beginPath()
  ctx.arc(29.5 * s, 63 * s, 6.6 * s, Math.PI * 0.75, Math.PI * 0.3, false)
  ctx.stroke()
  ctx.restore()
  text('−', 22.6, 76.2, { size: 3.6, weight: '700', align: 'center' })
  text('+', 36.4, 76.4, { size: 3.6, weight: '700', align: 'center' })

  groupBox(ctx, s, { x: 43, y: 47, w: 23, h: 33, label: ['AUDIO'], labelX: 1.5 })
  groupBox(ctx, s, { x: 43, y: 47, w: 23, h: 33, label: ['VIDEO', 'MONOC'], labelX: 1.5, edge: 'bottom' })
  // The reference splits AUDIO from VIDEO MONOC with a rule between the jacks.
  trace(ctx, s, [[43, 63.8], [66, 63.8]])
  ctx.stroke()
  groupBox(ctx, s, { x: 67, y: 47, w: 26, h: 33, label: ['DATA', 'CORDER'], labelX: 1.5 })
  groupBox(ctx, s, { x: 94, y: 47, w: 26, h: 33, label: ['RGB'], labelX: 1.5 })

  // ── Ground post ──────────────────────────────────────────────────────────
  // Centred on the bus connector's own centre line, as on the reference plate.
  text('GND', 92, 24.4, { size: 3.2, weight: '700', tracking: 0.25, condense: 0.9, align: 'center' })
  // IEC earth symbol ⏚: stem over three shortening rules.
  ctx.save()
  ctx.lineWidth = line * 1.05
  trace(
    ctx,
    s,
    [[92, 36.2], [92, 38.6]],
    [[88.2, 38.9], [95.8, 38.9]],
    [[89.5, 40.5], [94.5, 40.5]],
    [[90.8, 42.0], [93.2, 42.0]],
  )
  ctx.stroke()
  ctx.restore()

  // ── Bus expansion + the Gradiente-only warning ───────────────────────────
  groupBox(ctx, s, { x: 115, y: 22, w: 96, h: 32, label: ['BUS EXPANSION'], labelX: 62 })
  text('ATENÇÃO', 121, 44.6, { size: 3.1, weight: '700', tracking: 0.3, condense: 0.92 })
  const warning: TextOptions = { size: 2.9, weight: '600', tracking: 0.14, condense: 0.9 }
  text('CONECTE APENAS A EQUIPAMENTOS GRADIENTE.', 141, 44.6, warning)
  text('CONSULTE O MANUAL DE INSTRUÇÕES.', 141, 48.9, warning)

  // ── Identity block ───────────────────────────────────────────────────────
  gradienteBadge(ctx, 118 * s, 65.4 * s, 4.6 * s)
  text('CONSOLE MOD.', 118, 71.4, { size: 3.1, weight: '700', tracking: 0.3, condense: 0.88 })
  const origin: TextOptions = { size: 2.3, weight: '600', tracking: 0.1, condense: 0.9 }
  text('INDÚSTRIA BRASILEIRA', 162, 61.6, origin)
  text('PRODUZIDO NA ZONA FRANCA DE MANAUS', 162, 65.0, origin)
  text('C-1', 202, 71.4, { size: 3.4, weight: '700', tracking: 0.2, align: 'right' })

  groupBox(ctx, s, { x: 222, y: 11, w: 48, h: 28, label: ['KEYBOARD INPUT'], labelX: 4 })
  groupBox(ctx, s, { x: 268, y: 19, w: 54, h: 21, label: ['PARALLEL PRINTER'], labelX: 3 })

  // ── Fuse table ───────────────────────────────────────────────────────────
  groupBox(ctx, s, { x: 284, y: 51, w: 52, h: 29, label: ['FUSE'], labelX: 3 })
  const tx = 289 * s
  const ty = 57 * s
  const tw = 31 * s
  const th = 15 * s
  ctx.strokeRect(tx, ty, tw, th)
  trace(
    ctx,
    1,
    [[tx + tw * 0.55, ty], [tx + tw * 0.55, ty + th]],
    [[tx, ty + th / 2], [tx + tw, ty + th / 2]],
  )
  ctx.stroke()
  const cell: TextOptions = { size: 3.0 * s, weight: '700', align: 'center', condense: 0.9 }
  drawText(ctx, '120V', tx + tw * 0.275, ty + th * 0.36, cell)
  drawText(ctx, '1A', tx + tw * 0.775, ty + th * 0.36, cell)
  drawText(ctx, '240V', tx + tw * 0.275, ty + th * 0.86, cell)
  drawText(ctx, '0,5 A', tx + tw * 0.775, ty + th * 0.86, cell)

  // ── Switched outlet, mains voltage selector ──────────────────────────────
  groupBox(ctx, s, { x: 339, y: 51, w: 40, h: 29, label: ['SWITCHED OUTLET'], labelX: 0.5, labelSize: 2.9 })
  groupBox(ctx, s, {
    x: 339, y: 51, w: 40, h: 29, label: ['MAX. 100W'], labelX: 2, labelSize: 2.7, edge: 'bottom',
  })
  groupBox(ctx, s, { x: 354, y: 30, w: 38, h: 17, label: ['AC INPUT'], labelX: 3 })
  text('120V', 363, 38.8, { size: 3.1, weight: '700', align: 'center', condense: 0.9 })
  text('240V', 385, 38.8, { size: 3.1, weight: '700', align: 'center', condense: 0.9 })

  // ── Aged amber service sticker, bottom band, left of the centre screw ────
  // Reference: an angle-cut strip with sharp corners inside a printed rectangle, on the plate's
  // very bottom edge.
  ctx.strokeStyle = 'rgba(226,224,214,0.55)'
  ctx.lineWidth = line * 0.75
  ctx.strokeRect(107 * s, 73.6 * s, 68 * s, 8.2 * s)

  ctx.save()
  trace(ctx, s, [
    [110.0, 74.8], [167.0, 74.4], [172.4, 77.6], [166.4, 80.7], [112.6, 80.9],
    // Torn left edge: three small bites out of the paper.
    [111.4, 79.4], [112.4, 78.2], [110.8, 76.9],
  ])
  ctx.closePath()
  ctx.clip()
  ctx.fillStyle = INK_AMBER
  ctx.fillRect(105 * s, 72 * s, 74 * s, 11 * s)
  // Adhesive has yellowed unevenly and darkened at the rim.
  const stain = ctx.createLinearGradient(110 * s, 74 * s, 172 * s, 81 * s)
  stain.addColorStop(0, 'rgba(120,84,30,0.30)')
  stain.addColorStop(0.4, 'rgba(120,84,30,0.05)')
  stain.addColorStop(1, 'rgba(90,60,22,0.34)')
  ctx.fillStyle = stain
  ctx.fillRect(105 * s, 72 * s, 74 * s, 11 * s)
  ctx.restore()
  // Shadow line under the lower-right edge — it has real thickness.
  ctx.strokeStyle = 'rgba(20,16,10,0.45)'
  ctx.lineWidth = 0.55 * s
  trace(ctx, s, [[112.8, 81.3], [166.4, 81.1], [172.8, 77.8]])
  ctx.stroke()

  for (const p of PANEL_SCREWS) rustRing(ctx, p.x * s, p.y * s, p.r * s)

  // ── FINAL INSPECTION seal ────────────────────────────────────────────────
  // Foil label, applied by hand and therefore crooked, with a scalloped die-cut rim.
  const cx = 246 * s
  const cy = 50 * s
  const r = 6.6 * s
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(-0.14)
  ctx.translate(-cx, -cy)
  trace(ctx, 1, polar(cx, cy, 96, (t) => [t * Math.PI * 2, r * (1 + 0.035 * Math.sin(t * Math.PI * 2 * 18))]))
  ctx.closePath()
  const foil = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r)
  foil.addColorStop(0, '#5F6266')
  foil.addColorStop(0.55, '#3E4145')
  foil.addColorStop(1, '#212327')
  ctx.fillStyle = foil
  ctx.fill()
  // Spiral rosette centre.
  ctx.strokeStyle = 'rgba(178,182,188,0.75)'
  ctx.lineWidth = Math.max(1, 0.28 * s)
  trace(ctx, 1, polar(cx, cy, 160, (t) => [t * Math.PI * 2 * 3.4, r * (0.10 + 0.42 * t)]))
  ctx.stroke()
  ctx.fillStyle = 'rgba(222,224,228,0.92)'
  arcText(ctx, 'FINAL', cx, cy, r * 0.80, 2.05 * s, false)
  arcText(ctx, 'INSPECTION', cx, cy, r * 0.84, 2.05 * s, true)
  // Grime over the foil: it is not a fresh label.
  ctx.fillStyle = 'rgba(30,26,16,0.22)'
  ctx.beginPath()
  ctx.arc(cx + r * 0.2, cy + r * 0.3, r * 0.85, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

/** Keeps fine grain from moiréing, and thin strokes whole, at grazing angles. */
function sharpen(m: THREE.MeshPhysicalMaterial, anisotropy: number): void {
  for (const map of [m.map, m.normalMap, m.roughnessMap, m.aoMap]) {
    if (map !== null) map.anisotropy = anisotropy
  }
}

/** Every finish of the machine, under the names the geometry buckets use. */
function createMaterials(lib: MaterialLibrary, anisotropy: number) {
  // A library finish in the case grain. The relief is low because fine tooling grain is shallow,
  // and a 0.18 mm cell is close to sub-pixel here: a strong normal only buys specular aliasing.
  const grained = (
    base: THREE.MeshPhysicalMaterial,
    relief: number,
    changes: THREE.MeshPhysicalMaterialParameters,
  ): THREE.MeshPhysicalMaterial => {
    const normalScale = new THREE.Vector2(relief, relief)
    // Not quite square: a square repeat lets the noise lattice line up with itself from tile to
    // tile and read as a woven diagonal.
    const m = derive(base, { ...changes, normalScale }, GRAIN_REPEAT, GRAIN_REPEAT * 0.91)
    spreadWear(m, WEAR_REPEAT, WEAR_REPEAT * 0.87)
    sharpen(m, anisotropy)
    return m
  }
  const panel = lib.panelBlack()
  return {
    dark: grained(panel, 0.1, { name: 'panel-black-fine' }),
    graphite: grained(lib.caseGraphite(), 0.05, { name: 'case-graphite-fine', specularIntensity: 0.6 }),
    fascia: grained(lib.caseFascia(), 0.11, { name: 'case-fascia-fine', roughness: 0.66 }),
    // Painted steel: a ~0.2 mm speckle that breaks the specular into a stipple instead of one broad
    // sheen. At the library's own density (6) the plate read as leather.
    plate: derive(lib.caseSilver(), {
      name: 'case-back-plate',
      color: PLATE_ALBEDO,
      roughness: 0.58,
      normalScale: new THREE.Vector2(0.3, 0.3),
    }, 34),
    // Dust-cover plastic, deliberately *lighter* than the near-black panel, exactly as
    // photographed (cover ≈ 57/255 against a 50/255 fascia).
    cover: grained(panel, 0.11, { name: 'slot-cover', color: 0x2a2826, roughness: 0.6 }),
    // The POWER strip is a shinier plastic than the 0.66 panel. That break is most of what makes
    // the zone read as hardware rather than as printing.
    gloss: grained(panel, 0.07, { name: 'power-strip-gloss', color: 0x191817, roughness: 0.2 }),
    deepDark: derive(panel, { name: 'cavity-black', color: 0x0b0c0d, roughness: 0.86 }),
    connectorBody: derive(panel, { name: 'connector-body', color: 0xa9a496, roughness: 0.55 }),
    dinBody: derive(panel, { name: 'din-body', color: 0x141416, roughness: 0.62 }),
    dinShell: lib.metal(0xb4b8ba, 0.46),
    dinInsert: derive(panel, { name: 'din-insert', color: 0x232427, roughness: 0.72 }),
    // Reference: the ten pushbuttons are dark, only a little lighter than the fascia (SPEC §2.1).
    buttonCap: grained(panel, 0.1, { name: 'button-cap', color: 0x4a4844, roughness: 0.5 }),
    // Aged ivory and chrome-yellow RCA insulators: *saturated* pigment in bulk PVC. Any darker and
    // the panel's grazing key renders them blue-grey and olive.
    rcaWhite: derive(panel, { name: 'rca-white', color: 0xe4dcc6, roughness: 0.5 }),
    rcaYellow: derive(panel, { name: 'rca-yellow', color: 0xdeb41e, roughness: 0.5 }),
    pcb: derive(panel, { name: 'pcb-edge', color: 0x1e4a2e, roughness: 0.62 }),
    loomPale: derive(panel, { name: 'loom-pale', color: 0xbdb7a8, roughness: 0.78 }),
    transformer: derive(panel, { name: 'transformer', color: 0x8a5a22, roughness: 0.7 }),
    wireRed: derive(panel, { name: 'wire-red', color: 0xa8281d, roughness: 0.66 }),
    wireGreen: derive(panel, { name: 'wire-green', color: 0x1f6b3a, roughness: 0.66 }),
    wireYellow: derive(panel, { name: 'wire-yellow', color: 0xcfa724, roughness: 0.66 }),
    chrome: lib.metal(PALETTE.chrome, 0.32),
    shellMetal: lib.metal(PALETTE.connectorShell, 0.42),
    brass: lib.metal(PALETTE.brass, 0.3),
    gold: lib.metal(0xc9a227, 0.28),
    rubber: lib.rubber(),
  }
}

type Materials = ReturnType<typeof createMaterials>
type MaterialKey = keyof Materials

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

/**
 * Shears the rear rise into the upper shell: the top plane tilts up towards the back, pivoting
 * about mid-depth. The bottom face is untouched, so it still mates flush with the fascia band.
 *
 * Normals are transported through the inverse-transpose of the local Jacobian rather than
 * recomputed, which keeps the fillet shading intact.
 */
function applyRearRise(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position')
  const nor = geo.getAttribute('normal')
  const invD = 1 / BODY_D
  const n = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const t = (y - Y_FASCIA_TOP) / SHELL_H
    const w = clamp01(t)
    const inside = t > 0 && t < 1
    pos.setY(i, y + w * REAR_RISE * -z * invD)

    const b = 1 + (inside ? (1 / SHELL_H) * REAR_RISE * -z * invD : 0)
    const c = -w * REAR_RISE * invD
    n.fromBufferAttribute(nor, i)
    const ny = n.y / b
    n.set(n.x, ny, n.z - c * ny).normalize()
    nor.setXYZ(i, n.x, n.y, n.z)
  }
}

/**
 * Mould-release draft on the side walls: they taper `DRAFT_DEG` per side over the fascia band,
 * widest at the bottom (the open end of the tool). It is under a millimetre of movement, but a
 * shell whose walls are exactly parallel reads as CAD.
 */
function applyDraft(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position')
  const taper = Math.tan((DRAFT_DEG * Math.PI) / 180)
  const band = Y_FASCIA_TOP - Y_BODY_BOTTOM
  for (let i = 0; i < pos.count; i++) {
    const t = clamp01((Y_FASCIA_TOP - pos.getY(i)) / band)
    pos.setX(i, pos.getX(i) * (1 + (taper * band * t) / (BODY_W / 2)))
  }
  geo.computeVertexNormals()
}

/** Upper lid: warm brown-graphite, full depth, rear rise applied. */
function shellGeometry(): THREE.BufferGeometry {
  const g = extrudedBox(SHELL_H, Z_SHELL_FRONT - Z_BODY_BACK, LID_EDGE_BEVEL, 3)
  g.translate(0, Y_FASCIA_TOP + SHELL_H / 2, (Z_SHELL_FRONT + Z_BODY_BACK) / 2)
  applyRearRise(g)
  return g
}

/** Lower chassis moulding: the sides, the bottom, and everything behind the panel. */
function chassisGeometry(): THREE.BufferGeometry {
  const g = extrudedBox(FASCIA_H, Z_CHASSIS_FRONT - Z_BODY_BACK, LIP_FILLET, 2)
  g.translate(0, Y_BODY_BOTTOM + FASCIA_H / 2, (Z_CHASSIS_FRONT + Z_BODY_BACK) / 2)
  applyDraft(g)
  return g
}

/**
 * The case rail standing proud in front of the chassis: a thin frame on the left and bottom of
 * the black insert, and the **plain moulded block filling the right ~27 % of the front
 * elevation**. That blank mass, against controls clustered left of centre, is a strong identity
 * cue of the XP-800 and plainly visible in `CF3000_and_XP800.jpg`.
 */
function frontRailGeometry(): THREE.BufferGeometry {
  const { w, h, cx, cy } = PANEL_OPENING
  const shape = roundedRectShape(BODY_W, FASCIA_H, CORNER_R, 0, Y_BODY_BOTTOM + FASCIA_H / 2)
  shape.holes.push(roundedRectHole(w, h, mm(1.2), cx, cy))
  const bevel = mm(0.6)
  const depth = Z_RAIL_FRONT - Z_CHASSIS_FRONT - bevel
  const g = extrudeZ(shape, Z_CHASSIS_FRONT, 44, { depth, bevel, curveSegments: 7 })
  applyDraft(g)
  return g
}

/** Corners of the cartridge recess, grown outwards by `grow` mm. Its left edge is the diagonal. */
function recessOutline(grow: number): THREE.Vector2[] {
  const { x0, x0Bottom, x1, y0, y1 } = RECESS
  return [
    new THREE.Vector2(fx(x0 - grow), fy(y0 - grow)),
    new THREE.Vector2(fx(x1 + grow), fy(y0 - grow)),
    new THREE.Vector2(fx(x1 + grow), fy(y1 + grow)),
    new THREE.Vector2(fx(x0Bottom - grow), fy(y1 + grow)),
  ]
}

/**
 * The black insert panel. Its openings (cartridge recess, POWER strip, button bezel) are cut as
 * real geometry, and the bevel gives each edge a fillet that picks up its own specular line.
 */
function fasciaGeometry(): THREE.BufferGeometry {
  const { w, h, cx, cy } = PANEL_OPENING
  const shape = roundedRectShape(w, h, mm(1), cx, cy)
  const recess = new THREE.Path(recessOutline(0))
  recess.autoClose = true
  shape.holes.push(recess)
  for (const r of [POWER_STRIP, BUTTONS.bezel]) {
    shape.holes.push(roundedRectHole(mm(r.w), mm(r.h), mm(0.8), fx(r.cx), fy(r.cy)))
  }
  const bevel = mm(0.9)
  return extrudeZ(shape, Z_FASCIA_FRONT - mm(3), 40, { depth: mm(3) - bevel, bevel, curveSegments: 6 })
}

/** Graphite ring around the recessed back plate — the 2 mm rebate you can see. */
function rearFrameGeometry(): THREE.BufferGeometry {
  const height = Y_FRAME_TOP - Y_BODY_BOTTOM
  const shape = roundedRectShape(BODY_W, height, CORNER_R, 0, (Y_FRAME_TOP + Y_BODY_BOTTOM) / 2)
  shape.holes.push(roundedRectHole(PLATE_W, PLATE_H, mm(1.5), 0, Y_PLATE_MID))
  const bevel = mm(1.2)
  return extrudeZ(shape, Z_BACK_OUTER + bevel, 46, { depth: mm(4), bevel, curveSegments: 5 })
}

/**
 * Back plate: the lighter grey moulding. Vent slots and connector apertures are real
 * through-holes, so the recess walls catch light at grazing angles.
 */
function backPlateGeometry(): THREE.BufferGeometry {
  const shape = roundedRectShape(PLATE_W, PLATE_H, mm(1.2), 0, Y_PLATE_MID)
  // Square ends with a 0.3 mm corner break: a punched steel louvre, not a stadium capsule.
  for (const slot of VENT_SLOTS) {
    const cx = bx(slot.x + slot.w / 2)
    const cy = by((slot.y0 + slot.y1) / 2)
    shape.holes.push(roundedRectHole(mm(slot.w), mm(slot.y1 - slot.y0), mm(0.3), cx, cy))
  }
  for (const { x, y, hole } of RECT_PORTS) {
    if (hole !== undefined) {
      shape.holes.push(roundedRectHole(mm(hole.w), mm(hole.h), mm(0.6), bx(x), by(y)))
    }
  }
  for (const { x, y, hole } of ROUND_PORTS) {
    if (hole !== undefined) shape.holes.push(circlePath(mm(hole), bx(x), by(y)))
  }
  return extrudeZ(shape, Z_PLATE_FACE, 40, { depth: mm(4), curveSegments: 3 })
}

/** Four soft rubber feet, turned profile with a rounded ground edge. */
function feetGeometries(): THREE.BufferGeometry[] {
  const profile = ([[0, 0], [6.4, 0], [8.2, 0.7], [9, 1.9], [9, 4.6], [8.3, 5.8], [0, 6]] as const).map(
    ([r, y]) => new THREE.Vector2(mm(r), mm(y)),
  )
  const parts: THREE.BufferGeometry[] = []
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const g = new THREE.LatheGeometry(profile, 24)
      g.translate(sx * (BODY_W / 2 - mm(34)), 0, sz * (BODY_D / 2 - mm(34)))
      parts.push(prep(g, 0.05))
    }
  }
  return parts
}

// ---------------------------------------------------------------------------
// Back panel hardware. Sizes and positions are in plate millimetres; every `z` is in metres.
// ---------------------------------------------------------------------------

/** Geometry accumulated per material, merged into one draw call at the end. */
type Bucket = Map<MaterialKey, THREE.BufferGeometry[]>

function put(bucket: Bucket, key: MaterialKey, geo: THREE.BufferGeometry): void {
  const list = bucket.get(key)
  if (list === undefined) bucket.set(key, [geo])
  else list.push(geo)
}

/** `boxAt` on the back plate. */
function plateBox(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return boxAt(mm(w), mm(h), mm(d), bx(x), by(y), z)
}

/**
 * Cylinder along Z. `zFace` is its outward (−Z) end, of radius `rNear`; it grows inward. A cap
 * would sit flat across a connector's mouth and hide its inside: leave those `open`.
 */
function cylZ(
  rFar: number,
  rNear: number,
  len: number,
  x: number,
  y: number,
  zFace: number,
  segments: number,
  ends: 'capped' | 'open' = 'capped',
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(mm(rFar), mm(rNear), mm(len), segments, 1, ends === 'open')
  g.rotateX(Math.PI / 2)
  g.translate(bx(x), by(y), zFace + mm(len) / 2)
  return prep(g)
}

/**
 * Inward-facing wall of a drilled hole: a tube turned inside out. Winding is reversed *and*
 * normals are negated, so it shades as a hole rather than as a peg.
 */
function boreZ(
  r: number,
  len: number,
  x: number,
  y: number,
  zFace: number,
  segments: number,
): THREE.BufferGeometry {
  const g = cylZ(r, r, len, x, y, zFace, segments, 'open')
  for (const { array, itemSize } of Object.values(g.attributes)) {
    // Swap the second and third corner of each triangle.
    for (let i = itemSize; i < array.length; i += 3 * itemSize) {
      const second = array.slice(i, i + itemSize)
      array.copyWithin(i, i + itemSize, i + 2 * itemSize)
      array.set(second, i + itemSize)
    }
  }
  const normal = g.getAttribute('normal')
  for (let i = 0; i < normal.count; i++) {
    normal.setXYZ(i, -normal.getX(i), -normal.getY(i), -normal.getZ(i))
  }
  return g
}

/** Turns a flat shape towards −Z and sets it on the plate. */
function flatZ(g: THREE.BufferGeometry, x: number, y: number, z: number): THREE.BufferGeometry {
  g.rotateY(Math.PI)
  g.translate(bx(x), by(y), z)
  return prep(g)
}

/** Disc, for recessed connector faces and pin fields. */
function discZ(r: number, x: number, y: number, z: number, segments: number): THREE.BufferGeometry {
  return flatZ(new THREE.CircleGeometry(mm(r), segments), x, y, z)
}

/** Flat annulus: connector flanges, washers, chassis-nut rings. */
function ringZ(
  rInner: number,
  rOuter: number,
  x: number,
  y: number,
  z: number,
  segments: number,
): THREE.BufferGeometry {
  return flatZ(new THREE.RingGeometry(mm(rInner), mm(rOuter), segments), x, y, z)
}

/**
 * The walls of a punched louvre, lined in cavity black. The plate's own extrusion walls carry
 * its paint, so under a grazing key every slot would read as a bright-edged groove; real louvre
 * walls see almost no sky and are the darkest thing on the panel.
 */
function lineSlot(bucket: Bucket, slot: (typeof VENT_SLOTS)[number]): void {
  const t = mm(0.16)
  const w = mm(slot.w)
  const h = mm(slot.y1 - slot.y0)
  const depth = mm(2.1)
  const x = bx(slot.x + slot.w / 2)
  const y = by((slot.y0 + slot.y1) / 2)
  const z = Z_PLATE_FACE + mm(0.1) + depth / 2
  put(bucket, 'deepDark', boxAt(t, h, depth, x - w / 2 + t / 2, y, z))
  put(bucket, 'deepDark', boxAt(t, h, depth, x + w / 2 - t / 2, y, z))
  put(bucket, 'deepDark', boxAt(w, t, depth, x, y + h / 2 - t / 2, z))
}

/** A capped cylinder standing `out` proud of the plate: the fuse holder and the cord grommet. */
function plug(bucket: Bucket, r: number, out: number, x: number, y: number): void {
  const faceZ = Z_PLATE_FACE - mm(out)
  put(bucket, 'dark', cylZ(r, r, out + 2, x, y, faceZ, 22))
  put(bucket, 'dark', discZ(r, x, y, faceZ + mm(0.05), 22))
}

/**
 * Pan-head Phillips chassis screw: domed head, a real cross recess with dark walls, and a
 * countersink shadow ring dished into the paint — the three reads that separate a screw from a
 * grey lump at macro distance.
 */
function screw(bucket: Bucket, metalKey: MaterialKey, x: number, y: number, r: number): void {
  const rim = Z_PLATE_FACE - mm(1.25)
  const crown = Z_PLATE_FACE - mm(1.9)
  const rDome = r * 0.62
  put(bucket, 'deepDark', ringZ(r * 0.98, r * 1.5, x, y, Z_PLATE_FACE - mm(0.04), 20))
  // Barrel + dome.
  put(bucket, metalKey, cylZ(r, r, 1.6, x, y, rim, 20, 'open'))
  put(bucket, metalKey, ringZ(rDome, r, x, y, rim, 20))
  put(bucket, metalKey, cylZ(rDome, rDome, 0.7, x, y, crown, 20, 'open'))
  put(bucket, metalKey, discZ(rDome, x, y, crown, 20))
  // Cross recess: two crossed troughs, 0.03 mm proud of the crown to win the depth test.
  const crossZ = crown - mm(0.03) + mm(0.25)
  put(bucket, 'deepDark', plateBox(r * 1.06, r * 0.26, 0.5, x, y, crossZ))
  put(bucket, 'deepDark', plateBox(r * 0.26, r * 1.06, 0.5, x, y, crossZ))
}

interface Pin {
  readonly r: number
  readonly a: number
}

/** The 8 pins of DIN 45326: a 300° arc opening downwards under the keyway. */
const DIN8_PINS: readonly Pin[] = Array.from({ length: 8 }, (_, i) => ({
  r: 3.5,
  a: Math.PI / 2 + ((300 * Math.PI) / 180) * (i / 7 - 0.5),
}))

/** Concentric pin ring, for the 13-way DIN 41524 keyboard connector. */
function dinRing(count: number, r: number, phase: number): Pin[] {
  return Array.from({ length: count }, (_, i) => ({ r, a: phase + (i / count) * Math.PI * 2 }))
}

/**
 * A DIN socket built the way the physical part is, down to the drilled pin sockets: printed dots
 * do not survive this distance.
 */
function dinSocket(bucket: Bucket, x: number, y: number, outerR: number, pins: readonly Pin[]): void {
  // 2.4 mm of moulded flange, matching the wide black ring on the reference part.
  const boreR = outerR - 2.4
  const proud = 2.2
  // Any deeper than 3.4 mm and the insulator sits in its own shadow: a featureless black disc.
  const depth = 3.4
  const faceZ = Z_PLATE_FACE - mm(proud)
  const lipZ = faceZ - mm(0.7)
  const insZ = faceZ + mm(depth)

  // Moulded flange, with a chamfer that catches a rim highlight.
  put(bucket, 'dinBody', cylZ(outerR, outerR, proud + 1.4, x, y, faceZ, 32, 'open'))
  put(bucket, 'dinBody', cylZ(outerR, outerR - 0.7, 0.7, x, y, lipZ, 32, 'open'))
  put(bucket, 'dinBody', ringZ(boreR, outerR - 0.7, x, y, lipZ, 32))
  put(bucket, 'dinBody', boreZ(boreR, depth + 0.7, x, y, lipZ, 32))
  // Steel shield ring just inside the mouth.
  put(bucket, 'dinShell', ringZ(boreR - 0.35, boreR, x, y, faceZ + mm(0.3), 32))
  put(bucket, 'dinShell', boreZ(boreR - 0.35, 1.2, x, y, faceZ + mm(0.3), 32))
  put(bucket, 'dinInsert', discZ(boreR, x, y, insZ, 32))
  // Keyway slot, cut into the shell at the top of the bore.
  put(bucket, 'deepDark', plateBox(2.0, 1.4, 1.6, x, y - (boreR - 0.55), faceZ + mm(0.9)))
  // Pin sockets: a bright contact sleeve round a drilled bore. The sleeve is what makes 8 or 13
  // individual pins countable at macro distance.
  for (const pin of pins) {
    const px = x + Math.cos(pin.a) * pin.r
    const py = y + Math.sin(pin.a) * pin.r
    put(bucket, 'dinShell', ringZ(0.52, 0.86, px, py, insZ - mm(0.04), 12))
    put(bucket, 'deepDark', boreZ(0.52, 1.6, px, py, insZ - mm(0.04), 10))
    put(bucket, 'deepDark', discZ(0.52, px, py, insZ + mm(1.56), 10))
  }
}

/**
 * A shrouded two-row header with ejector latches: BUS EXPANSION and PARALLEL PRINTER on the
 * reference plate. Every element is derived from `len`, so the contact field cannot run past the
 * housing that contains it.
 */
function shroudedHeader(
  bucket: Bucket,
  cx: number,
  cy: number,
  len: number,
  height: number,
  perRow: number,
  rowGap: number,
): void {
  const wall = 2.2
  const depth = 6.4
  const faceZ = Z_PLATE_FACE - mm(2.6)

  // Dark rebate behind the plate aperture: the gap line round the housing.
  put(bucket, 'deepDark', plateBox(len + 4, height + 4, 2.6, cx, cy, Z_PLATE_FACE + mm(1.4)))

  // The shroud is a *frame*: a solid block would occlude its own cavity and hide the contacts.
  const shroudZ = faceZ + mm(depth / 2)
  for (const side of [-1, 1]) {
    put(bucket, 'dinBody', plateBox(len, wall, depth, cx, cy + (side * (height - wall)) / 2, shroudZ))
  }
  for (const side of [-1, 1]) {
    put(bucket, 'dinBody', plateBox(wall, height, depth, cx + (side * (len - wall)) / 2, cy, shroudZ))
  }
  // Cavity back wall.
  put(bucket, 'deepDark', plateBox(len, height, 1.6, cx, cy, faceZ + mm(depth - 0.8)))

  // Pale insulator block the contacts stand on, set back inside the cavity.
  const insW = len - 2 * wall - 1.6
  const insH = height - 2 * wall - 0.8
  const insFace = faceZ + mm(3.0)
  put(bucket, 'connectorBody', plateBox(insW, insH, 2.6, cx, cy, insFace + mm(1.3)))
  // Brushed shield strip along the top lip.
  put(bucket, 'shellMetal', plateBox(len - 2.4, 0.9, 0.9, cx, cy - height / 2 + 0.6, faceZ + mm(0.45)))

  // Flat gold contacts, edge-on.
  const field = insW - 2.4
  for (const dy of [-rowGap / 2, rowGap / 2]) {
    for (let i = 0; i < perRow; i++) {
      const px = cx - field / 2 + (field * (i + 0.5)) / perRow
      put(bucket, 'gold', plateBox(0.85, 1.4, 2.0, px, cy + dy, insFace + mm(0.2)))
    }
  }

  // Ejector latches, inset so nothing overhangs the housing ends.
  for (const side of [-1, 1]) {
    const lx = cx + side * (len / 2 - 1.4)
    put(bucket, 'dinBody', plateBox(2.8, height + 4.4, 4.0, lx, cy, faceZ + mm(2.0)))
    put(bucket, 'dinBody', plateBox(1.5, 1.8, 1.1, lx, cy - height / 2 - 1.8, faceZ + mm(0.55)))
  }
}

/**
 * GND: a brass thumb nut on a dark steel washer over a short threaded post. The knurl is real
 * geometry because the silhouette is visible at this angle.
 */
function groundPost(bucket: Bucket, x: number, y: number): void {
  const washerZ = Z_PLATE_FACE - mm(0.9)
  put(bucket, 'dark', cylZ(4.6, 4.6, 0.9, x, y, washerZ, 26, 'open'))
  put(bucket, 'dark', ringZ(1.8, 4.6, x, y, washerZ, 26))

  const nutZ = Z_PLATE_FACE - mm(3.9)
  const crownZ = nutZ - mm(0.9)
  put(bucket, 'brass', cylZ(3.4, 3.4, 3.0, x, y, nutZ, 32))
  put(bucket, 'brass', cylZ(3.4, 2.1, 0.9, x, y, crownZ, 32))
  put(bucket, 'brass', discZ(2.1, x, y, crownZ, 32))
  // Knurl flutes round the rim; tarnish darkens their valleys via the map.
  for (let i = 0; i < 24; i++) {
    const g = new THREE.BoxGeometry(mm(0.55), mm(0.8), mm(2.6))
    g.translate(0, mm(3.4), 0)
    g.rotateZ((i / 24) * Math.PI * 2)
    g.translate(bx(x), by(y), nutZ + mm(1.5))
    put(bucket, 'brass', prep(g, 0.05))
  }
  put(bucket, 'dark', cylZ(1.7, 1.7, 3.4, x, y, nutZ + mm(3.0), 12))
}

/**
 * Panel-mount RCA. The barrel lives *behind* the plate: only the coloured insulator collar
 * shows, ~3 mm proud, with a black bore and the centre pin recessed inside it.
 */
function rcaJack(bucket: Bucket, y: number, colourKey: MaterialKey): void {
  const x = 54
  const faceZ = Z_PLATE_FACE - mm(3.2)
  // Chassis nut flat on the plate, then the thick black housing rim.
  put(bucket, 'dinBody', ringZ(5.4, 6.4, x, y, Z_PLATE_FACE - mm(0.05), 32))
  put(bucket, 'dinBody', cylZ(5.4, 5.4, 4.2, x, y, faceZ, 32, 'open'))
  put(bucket, 'dinBody', ringZ(4.0, 5.4, x, y, faceZ, 32))
  // Coloured insulator collar: a 1.6 mm ring, the way a panel-mount RCA actually presents.
  const collarZ = faceZ + mm(0.4)
  put(bucket, colourKey, cylZ(4.0, 4.0, 2.0, x, y, collarZ, 32, 'open'))
  put(bucket, colourKey, ringZ(2.4, 4.0, x, y, collarZ, 32))
  put(bucket, colourKey, boreZ(2.4, 1.6, x, y, collarZ, 32))
  // Black bore + recessed centre pin.
  put(bucket, 'deepDark', boreZ(2.3, 4.4, x, y, collarZ + mm(1.6), 28))
  put(bucket, 'deepDark', discZ(2.3, x, y, collarZ + mm(6.0), 28))
  put(bucket, 'chrome', cylZ(0.5, 0.5, 2.6, x, y, collarZ + mm(3.4), 16))
  put(bucket, 'chrome', discZ(0.5, x, y, collarZ + mm(3.4), 16))
}

/** Everything that sticks out of, or is drilled into, the back plate. */
function buildBackHardware(bucket: Bucket, materials: Materials): {
  readonly knobPivot: THREE.Object3D
  readonly voltageSlider: THREE.Mesh
} {
  // ── Interior seen through the vent slots ─────────────────────────────────
  // All of it has to live in the 0.4–2.2 mm window between the plate's inner face and the
  // shell's rear wall (`Z_BODY_BACK` = `Z_PLATE_FACE` + 2 mm). Any deeper it is inside solid
  // plastic and the slots read as opaque grooves.
  put(bucket, 'deepDark', boxAt(PLATE_W, PLATE_H, mm(1.2), 0, Y_PLATE_MID, Z_PLATE_FACE + mm(2.3)))
  for (const slot of VENT_SLOTS) lineSlot(bucket, slot)

  // Traced off the reference at 2.6×: ~80 % of the bank is black. Content appears in one window
  // (panel-mm 74–128): a pale bundle of mains-side wiring dressed against the shell, a varnished
  // amber transformer body glimpsed through the lower row, and thin colour-coded wires crossing
  // the bundle at steep angles. Nothing is horizontal and nothing spans the bank: identical
  // content in every slot reads as a printed barcode.
  for (const part of [
    { key: 'loomPale', x: 96, y: 5.6, z: 1.3, r: 1.5, len: 34, angle: Math.PI / 2 + 0.06, sides: 12 },
    { key: 'loomPale', x: 102, y: 9.2, z: 1.5, r: 1.3, len: 26, angle: Math.PI / 2 - 0.09, sides: 12 },
    { key: 'loomPale', x: 92, y: 12.4, z: 1.2, r: 1.1, len: 18, angle: Math.PI / 2 + 0.13, sides: 12 },
    { key: 'transformer', x: 93, y: 26.5, z: 1.4, r: 4.2, len: 26, angle: Math.PI / 2, sides: 12 },
    { key: 'wireRed', x: 108, y: 8.0, z: 0.85, r: 0.7, len: 15, angle: 1.05, sides: 8 },
    { key: 'wireYellow', x: 116, y: 9.4, z: 0.95, r: 0.7, len: 13, angle: -0.85, sides: 8 },
    { key: 'wireGreen', x: 100, y: 10.6, z: 0.8, r: 0.7, len: 11, angle: 1.25, sides: 8 },
    { key: 'wireRed', x: 122, y: 11.8, z: 0.9, r: 0.7, len: 9, angle: -1.15, sides: 8 },
  ] as const) {
    const g = new THREE.CylinderGeometry(mm(part.r), mm(part.r), mm(part.len), part.sides)
    g.rotateZ(part.angle)
    g.translate(bx(part.x), by(part.y), Z_PLATE_FACE + mm(part.z))
    put(bucket, part.key, prep(g, 0.05))
  }
  // Board sliver at the right end of the upper bank, deep enough to sit in its own shadow.
  put(bucket, 'pcb', plateBox(16, 9, 0.9, 126, 11.0, Z_PLATE_FACE + mm(1.9)))

  // ── SPEAKER LEVEL knob ───────────────────────────────────────────────────
  // Collar ring stays with the panel; the knob body is a named, rotatable child.
  put(bucket, 'dark', ringZ(3.4, 4.9, 29.5, 63, Z_PLATE_FACE - mm(0.05), 26))
  put(bucket, 'dark', cylZ(3.4, 3.4, 1.6, 29.5, 63, Z_PLATE_FACE - mm(1.5), 26, 'open'))
  const knobPivot = new THREE.Object3D()
  knobPivot.name = 'speaker-level-knob-pivot'
  knobPivot.position.set(bx(29.5), by(63), Z_PLATE_FACE - mm(1.5))
  tag(knobPivot, { partId: 'speaker-level-knob', label: 'Volume do alto-falante', cursor: 'grab' })

  // ── AUDIO / VIDEO MONOC RCA jacks ────────────────────────────────────────
  rcaJack(bucket, 57, 'rcaWhite')
  rcaJack(bucket, 70.5, 'rcaYellow')

  // ── DATA CORDER / RGB — 8-pin DIN 45326 ──────────────────────────────────
  for (const x of [80, 107]) dinSocket(bucket, x, 66, 7.7, DIN8_PINS)
  for (const x of [80, 107]) {
    screw(bucket, 'chrome', x, 52.5, 1.9)
    // The two unpopulated mounting holes either side, as photographed.
    for (const dx of [-9, 9]) {
      put(bucket, 'deepDark', boreZ(1.0, 2.0, x + dx, 52.5, Z_PLATE_FACE, 12))
      put(bucket, 'deepDark', discZ(1.0, x + dx, 52.5, Z_PLATE_FACE + mm(2.0), 12))
    }
  }

  groundPost(bucket, 92, 31)

  // ── BUS EXPANSION ────────────────────────────────────────────────────────
  shroudedHeader(bucket, 161.5, 31, 90, 12.6, 25, 4.4)

  // ── KEYBOARD INPUT — 13-pin DIN 41524 ────────────────────────────────────
  dinSocket(bucket, 246, 25, 8.6, [
    ...dinRing(8, 4.5, Math.PI / 8),
    ...dinRing(4, 2.3, Math.PI / 4),
    { r: 0, a: 0 },
  ])
  // Reference: a brass earth screw left of the socket, a plated steel screw right of it.
  screw(bucket, 'brass', 230, 25, 2.1)
  screw(bucket, 'chrome', 262, 25, 2.1)

  // ── PARALLEL PRINTER — 25-pin ribbon header ──────────────────────────────
  shroudedHeader(bucket, 295, 30, 50, 11.4, 13, 3.8)

  // ── FUSE holder — knurled bakelite cap ───────────────────────────────────
  plug(bucket, 4.4, 4, 330, 66)
  put(bucket, 'deepDark', plateBox(5.2, 1, 1, 330, 66, Z_PLATE_FACE - mm(3.9)))

  // ── SWITCHED OUTLET — two mains sockets ──────────────────────────────────
  for (const x of [348, 367]) {
    put(bucket, 'dark', plateBox(13, 27, 3.2, x, 65, Z_PLATE_FACE - mm(0.8)))
    for (const dy of [-6.5, 6.5]) {
      put(bucket, 'deepDark', plateBox(2.6, 7.4, 0.6, x, 65 + dy, Z_PLATE_FACE - mm(2.5)))
      put(bucket, 'deepDark', discZ(2.0, x, 65 + dy - 3.4, Z_PLATE_FACE - mm(2.45), 12))
    }
  }

  // ── AC INPUT — 120 V / 240 V slider ──────────────────────────────────────
  put(bucket, 'deepDark', plateBox(10, 6, 1.2, 374, 42.5, Z_PLATE_FACE - mm(0.3)))
  const slider = boxAt(mm(4.2), mm(4.4), mm(2.4), 0, 0, 0)
  const voltageSlider = makeMesh('voltage-selector', slider, materials.chrome, 'cast')
  voltageSlider.position.set(bx(374) + mm(2.2), by(42.5), Z_PLATE_FACE - mm(1.4))
  tag(voltageSlider, {
    partId: 'voltage-selector',
    label: 'Seletor de tensão — 120 V / 240 V',
    cursor: 'ew-resize',
  })
  screw(bucket, 'chrome', 359, 42.5, 2.1)
  screw(bucket, 'chrome', 389, 42.5, 2.1)

  // ── Mains cord grommet ───────────────────────────────────────────────────
  plug(bucket, 5.4, 2.6, 386, 70)

  for (const p of CHASSIS_SCREWS) screw(bucket, 'chrome', p.x, p.y, p.r)

  return { knobPivot, voltageSlider }
}

/**
 * Splined brass volume shaft with a screwdriver slot, built at the origin so its pivot can spin it. The splines are real
 * geometry, not a normal map: at this camera the knob's *silhouette* is what sells it.
 */
function speakerKnob(materials: Materials): THREE.Object3D {
  const knob = new THREE.Object3D()
  knob.name = 'speaker-level-knob'

  // After `rotateX(+90°)` a cylinder's *first* radius ends up at +Z, against the panel: the knob
  // tapers outward.
  const turned = (rPanel: number, rFace: number, len: number, z: number): THREE.BufferGeometry => {
    const g = new THREE.CylinderGeometry(mm(rPanel), mm(rFace), mm(len), 32)
    g.rotateX(Math.PI / 2)
    g.translate(0, 0, -mm(z))
    return prep(g, 0.05)
  }
  const parts = [turned(3.2, 3.0, 6.6, 3.3)]
  // 20 splines standing 0.3 mm off the barrel.
  for (let i = 0; i < 20; i++) {
    const rib = new THREE.BoxGeometry(mm(0.5), mm(0.8), mm(5.4))
    rib.translate(0, mm(2.95), -mm(3.7))
    rib.rotateZ((i / 20) * Math.PI * 2)
    parts.push(prep(rib, 0.05))
  }
  // Flat top with a rounded edge break.
  parts.push(turned(3.0, 2.5, 0.8, 7.0))
  const cap = new THREE.CircleGeometry(mm(2.5), 32)
  cap.rotateY(Math.PI)
  cap.translate(0, 0, -mm(7.4))
  parts.push(prep(cap, 0.05))
  knob.add(makeMesh('speaker-level-knob-body', mergeGeometries(parts), materials.brass, 'cast'))

  // The slot: a dark groove across the face, so the setting reads.
  const groove = boxAt(mm(0.9), mm(4.4), mm(0.6), 0, 0, -mm(7.2))
  knob.add(makeMesh('speaker-level-knob-pointer', groove, materials.deepDark, 'none'))
  return knob
}

/** Moulded mains cord, leaving the grommet and sagging onto the desk. */
function mainsCord(rubber: THREE.Material): THREE.Mesh {
  const start = new THREE.Vector3(bx(386), by(70), Z_PLATE_FACE - mm(3))
  const deskTouch = new THREE.Vector3(start.x - mm(78), mm(4), start.z - mm(52))
  const curve = new THREE.CatmullRomCurve3([
    ...catenary(start, deskTouch, 0.02, 32),
    new THREE.Vector3(start.x - mm(150), mm(3.5), start.z - mm(66)),
    new THREE.Vector3(start.x - mm(235), mm(3.5), start.z - mm(58)),
  ])
  const tube = prep(new THREE.TubeGeometry(curve, 48, mm(2.3), 10), 0.08)
  return makeMesh('cabo-ac', tube, rubber, 'both')
}

/**
 * The service sticker's lifted corner. Modelled rather than painted, because the tiny shadow it
 * throws is what makes the sticker read as a physical label.
 */
function stickerPeel(): THREE.Mesh {
  const paper = new THREE.MeshPhysicalMaterial({
    name: 'sticker-peel',
    color: INK_AMBER,
    // Aged paper, not a lacquered swatch: it must not mirror the floor.
    roughness: 0.72,
    side: THREE.DoubleSide,
    dithering: true,
  })
  const corner = new THREE.PlaneGeometry(mm(5.5), mm(6), 2, 2)
  const mesh = makeMesh('adesivo-descolando', corner, paper, 'cast')
  mesh.rotation.set(0, Math.PI - 0.34, 0.05)
  mesh.position.set(bx(171.4), by(77.6), Z_PLATE_FACE - mm(0.75))
  return mesh
}

// ---------------------------------------------------------------------------
// Front hardware
// ---------------------------------------------------------------------------

/**
 * A rounded slab facing the viewer, in panel millimetres, with its front face landing exactly
 * on `front` (metres). Buttons and mouldings get a real edge radius this way.
 */
function frontSlab(o: {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly depth: number
  readonly corner: number
  readonly bevel: number
  readonly front: number
}): THREE.BufferGeometry {
  const bevel = mm(o.bevel)
  const depth = mm(o.depth)
  const corner = Math.max(mm(o.corner) - bevel, 1e-4)
  const shape = roundedRectShape(mm(o.w) - 2 * bevel, mm(o.h) - 2 * bevel, corner, fx(o.x), fy(o.y))
  return extrudeZ(shape, o.front - depth + bevel, 44, { depth: depth - 2 * bevel, bevel, curveSegments: 4 })
}

/**
 * The 2 mm slab that closes a recess of the front panel from behind, wider and taller than it by
 * `margin` mm.
 */
function recessSlab(recess: typeof POWER_STRIP, margin: number): THREE.BufferGeometry {
  const { w, h, cx, cy, z } = recess
  return boxAt(mm(w + margin), mm(h + margin), mm(2), fx(cx), fy(cy), z - mm(1))
}

/**
 * Floor of the recessed cartridge zone, `RECESS.depth` behind the panel, with a real opening
 * for each bay. The 0.8 mm margin between the opening and the dust cover is the parting gap: it
 * carries the cover's own AO and makes the flap read as a separate moulding.
 */
function recessFloorGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape(recessOutline(1))
  for (const x0 of [BAY_A_X_MM, BAY_B_X_MM]) {
    const cx = fx(x0) + COVER_W / 2
    shape.holes.push(roundedRectHole(COVER_W + mm(1.6), COVER_H + mm(1.6), mm(1.4), cx, fy(COVER_MID_MM)))
  }
  return extrudeZ(shape, Z_RECESS_FLOOR - mm(2), 40, { depth: mm(2), curveSegments: 4 })
}

/**
 * Dust-cover slab, built in the hinge pivot's local frame: origin on the hinge line at the
 * cover's top edge, +Z forward, the recess floor at z = 0. The aperture is a genuine hole, so
 * the strip behind it picks up its own occlusion at the top edge and lip highlight below.
 */
function coverGeometry(): THREE.BufferGeometry {
  const shape = roundedRectShape(COVER_W, COVER_H, mm(1.2), 0, -COVER_H / 2)
  shape.holes.push(roundedRectHole(COVER_W * 0.7, COVER_H * 0.3, mm(0.5), 0, -COVER_H * 0.5))
  const bevel = mm(0.5)
  const depth = mm(3.2)
  return extrudeZ(shape, COVER_FACE_Z - depth, 42, { depth: depth - bevel, bevel, curveSegments: 5 })
}

/** One cartridge bay: the hinge with its flap, and the empty a cartridge starts its slide from. */
function coverAssembly(
  materials: Materials,
  xLeft: number,
  letter: 'A' | 'B',
): { readonly pivot: THREE.Object3D; readonly mouth: THREE.Object3D } {
  const slot = letter === 'A' ? 'slot-a' : 'slot-b'
  const cx = fx(xLeft) + COVER_W / 2
  // Hinge line: the cover's top edge, inside the recess.
  const pivot = new THREE.Object3D()
  pivot.name = `${slot}-pivot`
  pivot.position.set(cx, fy(COVER_TOP_MM), Z_RECESS_FLOOR)

  const cover = makeMesh(`${slot}-cover`, coverGeometry(), materials.cover, 'both')
  tag(cover, {
    partId: `${slot}-cover`,
    label: `Slot de cartucho ${letter} — empurre para reiniciar`,
    cursor: 'pointer',
  })
  // Behind the aperture: a strip ~1/3 of the cover's height and ~70 % of its width, as on the
  // reference. The MSX mark is centred on it.
  const strip = boxAt(COVER_W * 0.74, COVER_H * 0.34, mm(1.4), 0, -COVER_H * 0.5, COVER_FACE_Z - mm(1.9))
  pivot.add(cover, makeMesh(`${slot}-recess`, strip, materials.deepDark, 'receive'))

  const mouth = new THREE.Object3D()
  mouth.name = `${slot}-mouth`
  mouth.position.set(cx, fy(COVER_MID_MM), Z_RECESS_FLOOR - mm(4))
  return { pivot, mouth }
}

/** Cartridge bay behind a dust cover: dark cavity, guide rails, card-edge socket at the back. */
function cartridgeBay(bucket: Bucket, xLeft: number): void {
  const cx = fx(xLeft) + COVER_W / 2
  const cy = fy(COVER_MID_MM)
  put(bucket, 'deepDark', boxAt(mm(102), mm(20), mm(46), cx, cy, Z_FASCIA_FRONT - mm(26)))
  for (const dy of [-8.5, 8.5]) {
    put(bucket, 'dark', boxAt(mm(96), mm(1.6), mm(40), cx, cy + mm(dy), Z_FASCIA_FRONT - mm(24)))
  }
  put(bucket, 'connectorBody', boxAt(mm(90), mm(6), mm(4), cx, cy, Z_FASCIA_FRONT - mm(47)))
}

/**
 * The ten pushbuttons (SPEC §2.1) in their bezel. Real bodies rather than paint, so every cap
 * gets its own highlight and its own contact shadow.
 */
function buttonCluster(bucket: Bucket): void {
  const { bezel, capW, capH } = BUTTONS
  const front = bezel.z + mm(0.8)
  put(bucket, 'dark', recessSlab(bezel, 1.6))
  for (const y of BUTTONS.rowY) {
    for (let col = 0; col < 5; col++) {
      const x = BUTTONS.x0 + col * BUTTONS.pitch + capW / 2
      const cap = frontSlab({ x, y, w: capW, h: capH, depth: 2.4, corner: 0.35, bevel: 0.3, front })
      put(bucket, 'buttonCap', cap)
    }
  }
}

// ---------------------------------------------------------------------------
// Decal layers
// ---------------------------------------------------------------------------

/** A silkscreen or label layer. */
interface DecalSpec {
  readonly name: string
  readonly draw: DecalDraw
  /** Canvas width and height. Unless their ratio is the face's, the type stretches. */
  readonly px: readonly [number, number]
  /** Size and centre of the face the layer covers, in metres. */
  readonly width: number
  readonly height: number
  readonly position: readonly [number, number, number]
  /** Roughness of the substrate underneath; the ink map lowers it locally. */
  readonly roughness: number
  readonly relief: number
  readonly normalScale?: number
  readonly wear?: number
  readonly seed?: number
  readonly ink?: string
}

/**
 * Adds one layer to `parent`: real geometry floating just off its substrate, with ink that is
 * slightly raised and slightly glossier than the plastic under it (SPEC §4). Alpha-blended, never
 * depth-writing, so ports that protrude in front of it occlude it correctly.
 */
async function addDecal(
  parent: THREE.Object3D,
  spec: DecalSpec,
): Promise<THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>> {
  const { relief, normalScale = 0.85, wear = 0.16, seed = 0x2b71f5, ink = INK_WHITE } = spec
  const [width, height] = spec.px
  const maps = await silkscreenDecal(spec.draw, { width, height, ink, relief, wear, seed })
  const material = new THREE.MeshPhysicalMaterial({
    ...maps,
    name: `decal-${spec.name}`,
    normalScale: new THREE.Vector2(normalScale, normalScale),
    // Silkscreen ink is ~50% smoother than the substrate; empty pixels are alpha=0.
    roughness: spec.roughness * 0.5,
    ior: 1.52,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    dithering: true,
  })
  const plane = new THREE.PlaneGeometry(spec.width, spec.height)
  const mesh = makeMesh(material.name, plane, material, 'receive')
  mesh.position.set(...spec.position)
  mesh.renderOrder = 2
  parent.add(mesh)
  return mesh
}

/**
 * Builds every silkscreen / label layer, each on the exact plane it is printed on. The front has
 * four depths (panel, bezel, POWER strip, cartridge recess), and a single decal plane would leave
 * millimetres of parallax on the macro poses.
 */
async function addDecals(
  root: THREE.Group,
  pivotA: THREE.Object3D,
  pivotB: THREE.Object3D,
  anisotropy: number,
): Promise<void> {
  const panel = PANEL_OPENING
  await addDecal(root, {
    name: 'fascia', draw: drawFasciaPanel,
    px: [2560, 516],
    width: panel.w, height: panel.h, position: [panel.cx, panel.cy, Z_FASCIA_FRONT + mm(0.12)],
    roughness: 0.66, relief: 2.4,
  })
  const strip = POWER_STRIP
  await addDecal(root, {
    name: 'power-strip', draw: drawPowerStrip, px: [768, 207],
    width: mm(strip.w), height: mm(strip.h),
    position: [fx(strip.cx), fy(strip.cy), strip.z + mm(0.12)],
    roughness: 0.2, relief: 1.8, normalScale: 0.6,
  })
  const { bezel } = BUTTONS
  await addDecal(root, {
    name: 'button-bezel', draw: drawButtonBezel, px: [768, 452],
    width: mm(bezel.w), height: mm(bezel.h),
    position: [fx(bezel.cx), fy(bezel.cy), bezel.z + mm(0.1)],
    roughness: 0.74, relief: 1.4, normalScale: 0.5, wear: 0.24, seed: 0x2ad901,
  })
  await addDecal(root, {
    name: 'cartridge-recess', draw: drawRecess, px: [2048, 376],
    width: mm(RECESS.w), height: mm(RECESS.h),
    position: [fx(RECESS.cx), fy(RECESS.cy), Z_RECESS_FLOOR + mm(0.12)],
    roughness: 0.68, relief: 2.0, seed: 0x51ab73,
  })
  for (const [pivot, name, seed] of [
    [pivotA, 'cover-a', 0x51ab41],
    [pivotB, 'cover-b', 0x51ab42],
  ] as const) {
    await addDecal(pivot, {
      name, draw: drawCoverFace, px: [1024, 280],
      width: COVER_W, height: COVER_H, position: [0, -COVER_H / 2, COVER_FACE_Z + mm(0.1)],
      // The mark is legible only through the raised ink's specular at grazing angles.
      roughness: 0.6, relief: 2.6, normalScale: 1.1, seed,
    })
  }
  const back = await addDecal(root, {
    name: 'back-panel', draw: drawBackPanel,
    // 4096 px across is the floor here: below it the 0.5 mm silkscreen rules and the accents in
    // ATENÇÃO / INSTRUÇÕES mip-collapse into grey mush at any oblique angle.
    px: [4096, 872],
    width: PLATE_W, height: PLATE_H, position: [0, Y_PLATE_MID, Z_PLATE_FACE - mm(0.15)],
    // Silkscreen is *printed*, not moulded. At relief 2.8 and normalScale 0.95 the emboss shadow
    // (p05 145 against a plate median of 163) cancelled the ink's own brightness gain, and every
    // legend read as debossed plate. Heavier wear eats the thin strokes before the mips do.
    roughness: 0.6, relief: 1.0, normalScale: 0.45, wear: 0.07, seed: 0x77c3d1, ink: INK_BACK,
  })
  back.rotation.y = Math.PI
  sharpen(back.material, anisotropy)

  const riseAngle = Math.atan2(REAR_RISE, BODY_D)
  const top = await addDecal(root, {
    name: 'top-wear', draw: drawServiceLabel, px: [1024, 780],
    width: BODY_W, height: BODY_D / Math.cos(riseAngle),
    position: [0, Y_FASCIA_TOP + SHELL_H + mm(0.15), 0],
    roughness: 0.72, relief: 1.1, normalScale: 0.5, wear: 0.05, seed: 0x9f14c2,
  })
  top.rotation.x = -Math.PI / 2 + riseAngle
}

// ---------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------

/**
 * Where the console sits on the desk. Pushed back so the detached keyboard has ~100 mm of clear
 * desk in front of it; X-centred, bottom of the feet on y = 0.
 */
const UNIT_Z = mm(-75)

/** The parts the interaction layer moves, and how far the flaps swing. */
interface MainUnitHandles {
  /** Hinge at the top edge of each dust cover. Rotate +X to push the flap in. */
  readonly slotACoverPivot: THREE.Object3D
  readonly slotBCoverPivot: THREE.Object3D
  /** Empty at the mouth of each bay: where a cartridge starts its slide. */
  readonly slotAMouth: THREE.Object3D
  readonly slotBMouth: THREE.Object3D
  readonly powerSwitch: THREE.Mesh
  /** Flap angle (rad) for the reset push, and for a fully opened bay. */
  readonly coverPushAngle: number
  readonly coverOpenAngle: number
}

class MainUnitModule implements SceneModule {
  readonly name = 'MainUnit'

  /** Null before `build()`. */
  handles: MainUnitHandles | null = null
  private powerLens: THREE.MeshPhysicalMaterial | null = null

  async build(ctx: ModuleContext): Promise<THREE.Group> {
    const root = new THREE.Group()
    root.name = 'unidade-principal'
    root.position.z = UNIT_Z
    const anisotropy = Math.min(16, ctx.renderer.capabilities.getMaxAnisotropy())
    const materials = createMaterials(ctx.materials, anisotropy)

    // ── Static geometry, one mesh per material ────────────────────────────
    const bucket: Bucket = new Map([
      ['graphite', [shellGeometry(), chassisGeometry(), frontRailGeometry(), rearFrameGeometry()]],
      ['fascia', [fasciaGeometry(), recessFloorGeometry()]],
      ['plate', [backPlateGeometry()]],
      ['gloss', [recessSlab(POWER_STRIP, 1.4)]],
      ['rubber', feetGeometries()],
    ])
    const back = buildBackHardware(bucket, materials)
    cartridgeBay(bucket, BAY_A_X_MM)
    cartridgeBay(bucket, BAY_B_X_MM)
    buttonCluster(bucket)

    // O merge dos buckets é o trecho de geometria mais caro do módulo: fatia própria.
    // Agrupa somente buckets com a MESMA base de material e rugosidade exata (SPEC §4)
    // via cor de vértice, cortando chamadas sem alterar nenhum acabamento especificado.
    await yieldToMain()
    const mergedGroups: ReadonlyArray<{
      readonly name: string
      readonly keys: readonly MaterialKey[]
    }> = [
      { name: 'wires', keys: ['wireRed', 'wireGreen', 'wireYellow'] },
      { name: 'rca', keys: ['rcaWhite', 'rcaYellow'] },
      { name: 'dinPcb', keys: ['dinBody', 'pcb'] },
    ]
    const groupedKeys = new Set<MaterialKey>()
    for (const group of mergedGroups) {
      const tinted: THREE.BufferGeometry[] = []
      let baseMat: THREE.MeshPhysicalMaterial | null = null
      for (const key of group.keys) {
        groupedKeys.add(key)
        const parts = bucket.get(key)
        if (!parts || parts.length === 0) continue
        const mat = materials[key]
        baseMat ??= mat
        const { r, g, b } = mat.color
        for (const part of parts) {
          const count = part.getAttribute('position').count
          const colors = new Float32Array(count * 3)
          for (let i = 0; i < count; i++) {
            const o = i * 3
            colors[o] = r
            colors[o + 1] = g
            colors[o + 2] = b
          }
          part.setAttribute('color', new THREE.BufferAttribute(colors, 3))
          tinted.push(part)
        }
      }
      if (tinted.length > 0 && baseMat !== null) {
        const mergedMat = derive(baseMat, {
          name: `unidade-${group.name}`,
          color: 0xffffff,
          vertexColors: true,
        })
        root.add(makeMesh(`unidade-${group.name}`, mergeGeometries(tinted), mergedMat, 'both'))
        for (const part of tinted) part.dispose()
      }
    }
    for (const [key, parts] of bucket) {
      if (groupedKeys.has(key)) continue
      root.add(makeMesh(`unidade-${key}`, mergeGeometries(parts), materials[key], 'both'))
      for (const part of parts) part.dispose()
    }

    // ── Interactive hardware ──────────────────────────────────────────────
    back.knobPivot.add(speakerKnob(materials))

    // The reference front panel has **no rocker and no orange LED**, just the long glossy strip
    // with POWER printed on it. The strip is therefore the switch: a real body that travels
    // inward when pressed (SPEC §8).
    const strip = POWER_STRIP
    const button = frontSlab({
      x: strip.cx, y: strip.cy, w: strip.w - 0.6, h: strip.h - 0.6,
      depth: 1.2, corner: 0.7, bevel: 0.25, front: strip.z,
    })
    const powerSwitch = makeMesh('power-switch', button, materials.gloss, 'both')
    tag(powerSwitch, { partId: 'power-switch', label: 'Liga / desliga', cursor: 'pointer' })

    // A pin-head lens at the right end of the strip, nearly invisible when off.
    const lens = new THREE.MeshPhysicalMaterial({
      name: 'power-lens',
      color: 0x2a0d0a,
      emissive: 0xff5a2a,
      emissiveIntensity: 0,
      roughness: 0.16,
      ior: 1.55,
      dithering: true,
    })
    const pinHead = frontSlab({
      x: strip.x1 - 5, y: strip.y0 + 4.6, w: 1.8, h: 1.4,
      depth: 1, corner: 0.4, bevel: 0.2, front: strip.z + mm(0.15),
    })
    const powerIndicator = makeMesh('power-indicator', pinHead, lens, 'none')

    const bayA = coverAssembly(materials, BAY_A_X_MM, 'A')
    const bayB = coverAssembly(materials, BAY_B_X_MM, 'B')
    root.add(back.knobPivot, back.voltageSlider, powerSwitch, powerIndicator)
    root.add(bayA.pivot, bayA.mouth, bayB.pivot, bayB.mouth)

    await addDecals(root, bayA.pivot, bayB.pivot, anisotropy)
    root.add(mainsCord(materials.rubber), stickerPeel())

    this.powerLens = lens
    this.handles = {
      slotACoverPivot: bayA.pivot,
      slotBCoverPivot: bayB.pivot,
      slotAMouth: bayA.mouth,
      slotBMouth: bayB.mouth,
      powerSwitch,
      coverPushAngle: 0.20,
      coverOpenAngle: 1.05,
    }
    return root
  }

  /**
   * Drives the front indicator from the machine's power state. `warmth` is the CRT warm-up ramp
   * (SPEC §8): the lamp follows it so nothing snaps on.
   */
  setPower({ on, warmth }: PowerState): void {
    if (this.powerLens === null) return
    this.powerLens.emissiveIntensity = on ? (0.25 + 0.75 * clamp01(warmth)) * 2.6 : 0
  }
}

/** The instance `main.ts` and the interaction layer share. */
export const MainUnit = new MainUnitModule()
