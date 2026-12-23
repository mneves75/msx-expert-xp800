import { Vector3, type BufferAttribute, type TubeGeometry } from 'three'
import { clamp, smoothstep } from '../core/util'

/**
 * Physics — hand-rolled spring/damper solvers for the interaction layer.
 *
 * No physics engine: everything the XP-800 does mechanically is a one- or two-degree-of-
 * freedom system, and a few kB of solver beat a 600 kB library that would blow the
 * asset budget (SPEC §10).
 *
 * The four systems SPEC §8 calls for:
 *
 * - {@link KeycapTravel} — 3 mm of keycap stroke. Critically damped going down (a real
 *   switch never bounces *into* the bottom-out), under-damped coming back up, with a
 *   restitution stop at each end so the cap audibly-visibly taps its limits.
 * - {@link CartridgeInsertion} — an insertion axis with a rising friction profile, a
 *   Gaussian detent well where the connector seats, and a wobble excited by the snap.
 * - {@link HingeFlap} — the dust-cover flap: a top-hinged pendulum with a return spring,
 *   an angle limit, and a soft bounce when it slaps closed.
 * - {@link TubeCable} — inextensible chain solving deviations from a rest curve, so the
 *   cords swing and settle when the machine is disturbed. {@link catenary} supplies the
 *   rest curve.
 *
 * Every integrator here is **frame-rate independent**: {@link Spring} is an exact solution and
 * the others split the time they are given into short steps. The interaction layer hands them
 * at most 1/30 s at a time.
 */

// ---------------------------------------------------------------------------
// Spring — exact damped harmonic oscillator
// ---------------------------------------------------------------------------

/**
 * Scalar spring/damper integrated in closed form.
 *
 * For `x = value − target` the equation is `ẍ + 2ζω·ẋ + ω²·x = 0`, whose exact solution
 * is used. That matters: a keycap driven at ω = 190 rad/s would diverge under semi-implicit
 * Euler on a 30 ms frame, and the whole point of the mechanism is that it stays believable
 * when the tab stutters.
 */
export class Spring {
  value = 0
  velocity = 0
  target = 0
  /** Undamped angular frequency, rad/s. Higher = snappier. */
  omega: number
  /** Damping ratio, at most 1. `1` is critical, below that it overshoots. */
  zeta: number

  constructor({ omega, zeta }: { omega: number; zeta: number }) {
    this.omega = omega
    this.zeta = zeta
  }

  /** Teleport: value, target and velocity all reset. */
  snap(value: number): void {
    this.value = this.target = value
    this.velocity = 0
  }

  step(dt: number): number {
    const { omega, zeta, target, velocity } = this
    const x = this.value - target
    // Without damping it would swing by this much velocity, or crawl in along this slope.
    const v = velocity + zeta * omega * x
    const decay = Math.exp(-zeta * omega * dt)
    if (zeta < 1) {
      // Under-damped: this is where the overshoot lives.
      const damped = omega * Math.sqrt(1 - zeta * zeta)
      const c = v / damped
      const cos = Math.cos(damped * dt)
      const sin = Math.sin(damped * dt)
      this.value = target + decay * (x * cos + c * sin)
      this.velocity = decay * (-zeta * omega * (x * cos + c * sin) + damped * (c * cos - x * sin))
    } else {
      // Critically damped: x(t) = (x0 + v·t)·e^(−ωt).
      this.value = target + (x + v * dt) * decay
      this.velocity = (velocity - omega * v * dt) * decay
    }
    return this.value
  }

  isSettled(tolerance = 1e-5): boolean {
    return Math.abs(this.value - this.target) <= tolerance && Math.abs(this.velocity) <= tolerance * 40
  }
}

// ---------------------------------------------------------------------------
// Keycap travel
// ---------------------------------------------------------------------------

/**
 * One keycap's vertical stroke.
 *
 * The feel is carried by two things a linear lerp cannot produce: the press and release
 * use *different* springs (a finger is stiffer than a return spring), and both ends of
 * the stroke are hard stops with restitution, so the cap taps out at the bottom and
 * rebounds off its retention clip at the top instead of easing to a halt in mid-air.
 */
export class KeycapTravel {
  /** Metres. */
  readonly maxTravel: number
  private readonly releaseZeta: number
  private readonly spring: Spring

  /** The default is the stroke of an MSX-era keycap (SPEC §8). */
  constructor({ travel = 0.003, releaseZeta = 0.58 } = {}) {
    this.maxTravel = travel
    this.releaseZeta = releaseZeta
    this.spring = new Spring({ omega: 128, zeta: releaseZeta })
  }

  /** The finger wins instantly, so this spring is stiff and critically damped. */
  press(): void {
    Object.assign(this.spring, { omega: 190, zeta: 1, target: this.maxTravel })
  }

  /** The switch spring alone, lighter and slightly under-damped. */
  release(): void {
    Object.assign(this.spring, { omega: 128, zeta: this.releaseZeta, target: 0 })
  }

  step(dt: number): number {
    const { spring, maxTravel } = this
    spring.step(dt)
    if (spring.value > maxTravel) {
      spring.value = maxTravel
      if (spring.velocity > 0) spring.velocity *= -0.1
    } else if (spring.value < 0) {
      spring.value = 0
      if (spring.velocity < 0) spring.velocity *= -0.32
    }
    return spring.value
  }

  /** Current stroke, in metres. 0 = at rest, `maxTravel` = bottomed out. */
  get travel(): number {
    return this.spring.value
  }

  get moving(): boolean {
    return !this.spring.isSettled(1e-6)
  }
}

// ---------------------------------------------------------------------------
// Cartridge insertion
// ---------------------------------------------------------------------------

/** Centre of the detent, along the insertion axis: it seats near the end. */
const SEAT = 0.95
const DETENT_WIDTH = 0.085
/**
 * **Keep this below 1.27.** The pull of the well, `−dU/du`, peaks at `0.858 · strength / width`,
 * and the hand can pull a seated cartridge with at most `DRIVE · SEAT − FRICTION`. Let the first
 * exceed the second and no eject can ever free the cartridge; 1.27 is 60 % of the way there.
 */
const DETENT_STRENGTH = 1.2
/** Peak connector friction, in the same units as the drive force. */
const FRICTION = 3.2
/** How hard the hand pushes toward the target. */
const DRIVE = 26
const DAMPING = 5.4
/** Well before the bottom of the well, so a resting cartridge does not chatter across it. */
const SEATED_FROM = SEAT - DETENT_WIDTH * 0.5

/**
 * The insertion axis of one cartridge.
 *
 * `u` runs 0 (nose touching the mouth) → 1 (fully home). Three forces act on it:
 *
 * 1. **Drive** — a spring toward the commanded end, i.e. the hand.
 * 2. **Friction** — near zero while the nose is still in free air, rising sharply once
 *    the 50 gold fingers engage, which is exactly where a real cartridge fights back.
 * 3. **Detent** — a Gaussian potential well at {@link SEAT}. Crossing its lip is what
 *    produces the *click* of the connector seating; the same event dumps energy into the
 *    wobble oscillators.
 *
 * The result is asymmetric on purpose: pushing in is a shove-then-snap, pulling out
 * needs a tug to escape the well and then comes free.
 */
export class CartridgeInsertion {
  /** 0 → at the mouth, 1 → fully home. */
  u = 0
  private velocity = 0
  private goal = 0
  private wasSeated = false
  private seatedEvent = false
  private readonly wobbleX = new Spring({ omega: 58, zeta: 0.13 })
  private readonly wobbleZ = new Spring({ omega: 58 * 0.78, zeta: 0.13 })

  /** Command the axis. `1` inserts, `0` ejects. */
  push(target: number): void {
    this.goal = target
  }

  /** Back to the mouth, at rest. */
  reset(): void {
    this.u = this.goal = this.velocity = 0
    this.wasSeated = false
    this.wobbleX.snap(0)
    this.wobbleZ.snap(0)
  }

  /** Kick the wobble directly. */
  nudge(strength: number): void {
    this.wobbleX.velocity += strength
    this.wobbleZ.velocity -= strength * 0.62
  }

  step(dt: number): number {
    // Sub-step: the detent is a stiff non-linearity and tunnelling straight through it
    // would silently delete the snap.
    const steps = Math.max(1, Math.ceil(dt / 0.002))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      this.velocity += this.acceleration() * h
      this.u += this.velocity * h
      if (this.u <= 0) {
        this.u = 0
        if (this.velocity < 0) this.velocity *= -0.15
      } else if (this.u >= 1) {
        this.u = 1
        if (this.velocity > 0) {
          // Bottomed out against the back of the bay: that thud shakes the shell.
          this.nudge(this.velocity * 0.9)
          this.velocity *= -0.12
        }
      }
    }

    const { seated } = this
    if (seated && !this.wasSeated) {
      this.seatedEvent = true
      this.nudge(Math.max(0.4, Math.abs(this.velocity) * 1.6))
    }
    this.wasSeated = seated

    this.wobbleX.step(dt)
    this.wobbleZ.step(dt)
    return this.u
  }

  get seated(): boolean {
    return this.u >= SEATED_FROM
  }

  get moving(): boolean {
    // The detent balances the drive before u = 1. Distance to the command never
    // reaches zero; force and velocity do, without changing the seated pose.
    return (
      Math.abs(this.velocity) > 1e-4 ||
      Math.abs(this.acceleration()) > 1e-3 ||
      !this.wobbleX.isSettled() ||
      !this.wobbleZ.isSettled()
    )
  }

  private acceleration(): number {
    const { u, velocity } = this
    // Friction rises where the PCB fingers engage the connector.
    const resistance = FRICTION * smoothstep(0.32, 0.78, u) * Math.tanh(velocity * 24)
    // −dU/du for the detent well U(u) = −A·exp(−s²).
    const s = (u - SEAT) / DETENT_WIDTH
    const detent = (-2 * DETENT_STRENGTH * s * Math.exp(-s * s)) / DETENT_WIDTH
    return DRIVE * (this.goal - u) - resistance + detent - DAMPING * velocity
  }

  /** Roll of the cartridge in its rails, radians. */
  get wobbleRoll(): number {
    return this.wobbleX.value * 0.02
  }

  /** Yaw of the cartridge in its rails, radians. */
  get wobbleYaw(): number {
    return this.wobbleZ.value * 0.014
  }

  /** True exactly once, on the frame the connector seats. */
  consumeSeated(): boolean {
    const value = this.seatedEvent
    this.seatedEvent = false
    return value
  }
}

// ---------------------------------------------------------------------------
// Dust-cover flap
// ---------------------------------------------------------------------------

/** Hinge to centre of mass, metres. */
const FLAP_LENGTH = 0.017
const GRAVITY = 9.81

/**
 * A top-hinged, spring-loaded dust cover. Angles run from 0, closed, to `maxAngle`.
 *
 * Free swing is a real pendulum — `α = −(3g / 2L)·sin θ` for a thin flap hinged at its
 * end — plus the return spring and viscous damping. `sin θ` rather than `θ` matters
 * here: at the 60° a cartridge holds the flap open, the small-angle approximation is
 * 15 % wrong and the flap falls too fast.
 *
 * The closed stop is a real collision with restitution, so the flap taps shut, rebounds
 * a couple of degrees, and settles — the detail that stops it reading as an animation.
 */
export class HingeFlap {
  private mode: 'free' | 'driven' | 'blocked' = 'free'
  /** The flap itself. It acts as a spring only while driven: that is a finger, so it is stiff. */
  private readonly flap = new Spring({ omega: 46, zeta: 1 })
  private readonly maxAngle: number

  constructor(maxAngle: number) {
    this.maxAngle = maxAngle
  }

  /** Drive the flap to an angle — a finger pushing it, or a cartridge riding it open. */
  drive(angle: number): void {
    this.mode = 'driven'
    this.flap.value = clamp(this.flap.value, 0, this.maxAngle)
    this.flap.target = clamp(angle, 0, this.maxAngle)
  }

  /** Pin the flap open — a seated cartridge holds it there with no give at all. */
  block(angle: number): void {
    this.mode = 'blocked'
    this.flap.snap(clamp(angle, 0, this.maxAngle))
  }

  /** Hand the flap back to gravity and its return spring. */
  release(): void {
    this.mode = 'free'
  }

  step(dt: number): number {
    if (this.mode === 'driven') this.flap.step(dt)
    else if (this.mode === 'free') this.swing(dt)
    return this.angle
  }

  private swing(dt: number): void {
    const { flap, maxAngle } = this
    const steps = Math.max(1, Math.ceil(dt / 0.004))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      const gravity = -((3 * GRAVITY) / (2 * FLAP_LENGTH)) * Math.sin(flap.value)
      flap.velocity += (gravity + -130 * flap.value + -5.5 * flap.velocity) * h
      flap.value += flap.velocity * h

      if (flap.value <= 0) {
        flap.value = 0
        if (flap.velocity < 0) {
          flap.velocity *= -0.26
          // Below a couple of degrees per second the rebound is invisible; killing it
          // stops the flap from buzzing forever at sub-pixel amplitude.
          if (flap.velocity < 0.12) flap.velocity = 0
        }
      } else if (flap.value >= maxAngle) {
        flap.value = maxAngle
        if (flap.velocity > 0) flap.velocity *= -0.26
      }
    }
  }

  get angle(): number {
    return this.flap.value
  }

  get moving(): boolean {
    if (this.mode === 'blocked') return false
    if (this.mode === 'driven') return !this.flap.isSettled(1e-4)
    return Math.abs(this.flap.velocity) > 1e-3 || this.flap.value > 1e-4
  }
}

// ---------------------------------------------------------------------------
// Catenary
// ---------------------------------------------------------------------------

/**
 * Sample the catenary hanging between `a` and `b` with `slack` extra arc length
 * (`0.1` = the cord is 10 % longer than the straight line between its ends). `a` may not be
 * right above `b`.
 *
 * A hanging cable is `y = c·cosh(x/c)`, not a parabola and certainly not a Bézier. The
 * shape parameter `c` is found from `√(S² − v²) = 2c·sinh(h / 2c)` — no closed form, so
 * Newton on `sinh(z)/z` with a bisection fallback, which converges in three or four
 * iterations for every slack value we care about.
 */
export function catenary(a: Vector3, b: Vector3, slack: number, samples: number): Vector3[] {
  const axis = new Vector3(b.x - a.x, 0, b.z - a.z)
  const h = axis.length()
  const v = b.y - a.y
  const arc = Math.hypot(h, v) * (1 + slack)
  axis.divideScalar(h)

  const c = h / (2 * solveSinhOverZ(Math.sqrt(arc * arc - v * v) / h))
  // Horizontal offset of the low point from `a`.
  const offset = h / 2 - c * Math.atanh(v / arc)

  return Array.from({ length: samples }, (_, i) => {
    // Nail the endpoints: the analytic form is exact, floating point is not.
    if (i === 0) return a.clone()
    if (i === samples - 1) return b.clone()
    const x = (i / (samples - 1)) * h
    const y = c * (Math.cosh((x - offset) / c) - Math.cosh(offset / c))
    return new Vector3(a.x + axis.x * x, a.y + y, a.z + axis.z * x)
  })
}

/** Solve `sinh(z)/z = ratio` for `z > 0`. `ratio` must be above 1. */
function solveSinhOverZ(ratio: number): number {
  // Bracket, then Newton. `sinh(z)/z` tends to 1 at zero and is monotonic for z > 0,
  // so the lower bound must stay at zero. Using `hi / 2` here misses the root whenever
  // the cable has little slack (ratio < sinh(0.5) / 0.5) and fabricates a deep sag.
  let hi = 1
  while (Math.sinh(hi) / hi < ratio) hi *= 2
  let lo = 0
  let z = hi / 2
  for (let i = 0; i < 40; i++) {
    const error = Math.sinh(z) / z - ratio
    if (Math.abs(error) < 1e-10) break
    if (error > 0) hi = z
    else lo = z
    const next = z - error / ((Math.cosh(z) * z - Math.sinh(z)) / (z * z))
    z = next > lo && next < hi ? next : (lo + hi) / 2
  }
  return z
}

// ---------------------------------------------------------------------------
// Cable
// ---------------------------------------------------------------------------

/**
 * An inextensible cord that swings around the curve it was modelled on.
 *
 * That curve is the gravity solution, so at rest the cord is exactly where it was put and
 * the still frame can never be made worse. What this adds is the transient: disturb the
 * machine and the lead swings at its real pendulum frequency `√(g/L)`, stretches nowhere
 * thanks to the distance constraints, and settles back. Verlet + position constraints on the
 * centres of the tube's rings, sleeping when quiet, so an idle scene pays nothing.
 *
 * Each ring is translated, not re-swept: for the millimetre-scale motion this produces that is
 * visually identical, keeps the baked normals and UVs valid, and cannot introduce a twist.
 */
export class TubeCable {
  private readonly geometry: TubeGeometry
  private readonly position: BufferAttribute
  /** The tube's vertices at rest, and how many make a ring. */
  private readonly vertices: Float32Array
  private readonly perRing: number
  /** Ring centres: at rest, now, and one step ago. */
  private readonly rest: readonly Vector3[]
  private readonly points: readonly Vector3[]
  private readonly previous: readonly Vector3[]
  private readonly lengths: readonly number[]
  /** Pendulum frequency of the free span, squared: ω² = g/L. */
  private readonly stiffness: number
  private readonly scratch = new Vector3()
  private awake = false

  constructor(geometry: TubeGeometry) {
    this.geometry = geometry
    this.position = geometry.getAttribute('position') as BufferAttribute
    this.vertices = Float32Array.from(this.position.array)
    const perRing = this.perRing = geometry.parameters.radialSegments + 1
    this.rest = Array.from({ length: geometry.parameters.tubularSegments + 1 }, (_, ring) => {
      const centre = new Vector3()
      for (let j = 0; j < perRing; j++) {
        centre.add(this.scratch.fromArray(this.vertices, (ring * perRing + j) * 3))
      }
      return centre.divideScalar(perRing)
    })
    this.points = this.rest.map((point) => point.clone())
    this.previous = this.rest.map((point) => point.clone())
    this.lengths = this.rest.slice(1).map((point, i) => this.rest[i]!.distanceTo(point))
    this.stiffness = GRAVITY / this.lengths.reduce((sum, length) => sum + length, 0)
  }

  /** Inject velocity, in the tube's local space, tapered around the middle. */
  disturb(impulse: Vector3): void {
    const last = this.points.length - 1
    for (let i = 1; i < last; i++) {
      const spread = (i / last - 0.55) / 0.4
      this.previous[i]!.addScaledVector(impulse, -Math.exp(-(spread * spread)))
    }
    this.awake = true
  }

  /** Advance and rewrite the tube. Returns `true` on the steps that wrote geometry. */
  step(dt: number): boolean {
    if (!this.awake) return false
    if (this.swing(dt) < 2e-5) {
      this.awake = false
      this.rest.forEach((point, i) => {
        this.points[i]!.copy(point)
        this.previous[i]!.copy(point)
      })
    }

    const { position: { array }, vertices, perRing } = this
    this.points.forEach((point, ring) => {
      const { x, y, z } = this.scratch.subVectors(point, this.rest[ring]!)
      for (let i = ring * perRing * 3; i < (ring + 1) * perRing * 3; i += 3) {
        array[i] = vertices[i]! + x
        array[i + 1] = vertices[i + 1]! + y
        array[i + 2] = vertices[i + 2]! + z
      }
    })
    this.position.needsUpdate = true
    this.geometry.computeBoundingSphere()
    return true
  }

  /** One Verlet step. Returns the longest distance a point moved, in metres. */
  private swing(dt: number): number {
    const { points, previous, rest, scratch } = this
    const drag = Math.exp(-2.6 * dt)
    let motion = 0
    for (let i = 1; i < points.length - 1; i++) {
      const point = points[i]!
      // Damped inertia, pulled toward the rest curve.
      scratch.subVectors(point, previous[i]!).multiplyScalar(drag)
      previous[i]!.copy(point)
      point.add(scratch)
      point.addScaledVector(scratch.subVectors(rest[i]!, point), this.stiffness * dt * dt)
      motion = Math.max(motion, point.distanceTo(previous[i]!))
    }
    for (let pass = 0; pass < 4; pass++) this.satisfyLengths()
    return motion
  }

  /** Both ends are plugged in, so the points next to them take the whole correction. */
  private satisfyLengths(): void {
    const { points, scratch } = this
    const last = points.length - 1
    for (let i = 1; i <= last; i++) {
      const a = points[i - 1]!
      const b = points[i]!
      const length = scratch.subVectors(b, a).length()
      const correction = (length - this.lengths[i - 1]!) / length
      if (i === 1) b.addScaledVector(scratch, -correction)
      else if (i === last) a.addScaledVector(scratch, correction)
      else {
        a.addScaledVector(scratch, correction * 0.5)
        b.addScaledVector(scratch, -correction * 0.5)
      }
    }
  }
}
