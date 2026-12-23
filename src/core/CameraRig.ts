import * as THREE from 'three'
import { clamp, smoothstep } from './util'

/**
 * Spherical orbit, pan and zoom with damped inertia. In-house because the screenshot harness needs
 * instant poses, the desk needs a floor that depends on the target height, and a press must stay
 * available to the raycast layer until it travels far enough to be a drag.
 *
 * Azimuth 0° looks from +Z towards −Z and 90° from +X. Elevation 0° is level, 90° straight above.
 */

/** Camera pose. Angles in **degrees**, distance in **metres**. All fields optional. */
export interface CameraPose {
  readonly azimuth?: number
  readonly elevation?: number
  readonly distance?: number
  readonly target?: Vec3Like
}

/** Every field present. */
interface ResolvedCameraPose {
  readonly azimuth: number
  readonly elevation: number
  readonly distance: number
  readonly target: readonly [number, number, number]
}

type Vec3Like =
  | readonly [number, number, number]
  | { readonly x: number; readonly y: number; readonly z: number }

const DEG = Math.PI / 180
const TAU = Math.PI * 2

const MIN_DISTANCE = 0.15
const MAX_DISTANCE = 2.5
const MIN_ELEVATION = 1.5 * DEG
/** Short of the pole, where the azimuth loses its meaning. */
const MAX_ELEVATION = 89 * DEG
/** The desk surface is y = 0; the camera stays this far above it. */
const FLOOR_Y = 0.015
/** Seconds without input before the turntable starts, and to reach full speed. */
const IDLE_DELAY = 8
const AUTO_ROTATE_RAMP = 2.2
const AUTO_ROTATE_SPEED = 2.6 * DEG
/** Exponential damping rate (1/s). */
const DAMPING = 9
/** Pixels a press may travel before it becomes a drag. */
const DRAG_THRESHOLD = 4
/** Keeps the user from panning off the set. */
const PAN_BOUNDS = new THREE.Box3(new THREE.Vector3(-0.7, -0.05, -0.7), new THREE.Vector3(0.7, 0.55, 0.7))

const DEFAULT_POSE: ResolvedCameraPose = {
  azimuth: 38,
  elevation: 20,
  distance: 1.12,
  target: [0, 0.32, -0.06],
}

/** Front-on framing keeps the enlarged CRT screen inside a portrait viewport. */
const PORTRAIT_POSE: ResolvedCameraPose = {
  azimuth: 0,
  elevation: 10,
  distance: 1.9,
  target: [0, 0.23, -0.12],
}

const defaultPose = (): ResolvedCameraPose =>
  window.innerHeight > window.innerWidth ? PORTRAIT_POSE : DEFAULT_POSE

/** Signed shortest angular delta from `from` to `to`, in radians. */
function shortestDelta(from: number, to: number): number {
  return ((((to - from) % TAU) + TAU + Math.PI) % TAU) - Math.PI
}

function readVec3(v: Vec3Like, out: THREE.Vector3): void {
  if ('x' in v) out.set(v.x, v.y, v.z)
  else out.set(...v)
}

/** Off for reduced motion and for touch, where an idle turntable costs battery. */
const defaultAutoRotate = (): boolean =>
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !window.matchMedia('(pointer: coarse)').matches

interface PointerSample {
  x: number
  y: number
}

type DragMode = 'none' | 'orbit' | 'pan' | 'gesture'

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera
  readonly domElement: HTMLElement

  /** Set false to hand pointer control over to another system (e.g. dragging a part). */
  enabled = true

  private screenBounds: THREE.Box3 | null = null
  private framedAspect = 0

  // Goal is what input drives, cur what the camera shows.
  private goalAzimuth = 0
  private goalElevation = 0
  private goalDistance = 0
  private readonly goalTarget = new THREE.Vector3()

  private curAzimuth = 0
  private curElevation = 0
  private curDistance = 0
  private readonly curTarget = new THREE.Vector3()

  private autoRotateEnabled = defaultAutoRotate()
  private idleTime = 0

  private readonly pointers = new Map<number, PointerSample>()
  private dragMode: DragMode = 'none'
  private dragArmed = false
  private dragging = false
  private downX = 0
  private downY = 0
  private lastX = 0
  private lastY = 0
  private gestureDistance = 0
  private gestureMidX = 0
  private gestureMidY = 0

  private disposed = false

  private readonly scratchVec = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly up = new THREE.Vector3()

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera
    this.domElement = domElement
    const pose = defaultPose()
    this.goalAzimuth = pose.azimuth * DEG
    this.setGoals(pose)
    this.land()
    this.attach()
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Drive the camera to a pose. Angles in degrees, distance in metres.
   * Omitted fields keep their current goal.
   *
   * @param immediate skip damping and land on the pose this instant (screenshot harness).
   */
  setPose(pose: CameraPose, immediate = false): void {
    this.screenBounds = null
    // Take the short way round so a 359°→1° move does not spin the whole scene.
    if (pose.azimuth !== undefined) this.goalAzimuth += shortestDelta(this.goalAzimuth, pose.azimuth * DEG)
    this.setGoals(pose)
    if (immediate) this.land()
    this.notifyInteraction()
  }

  /** Land on a pose instantly, with no damping. Used by `window.__msxCamera`. */
  jumpTo(pose: CameraPose): void {
    this.setPose(pose, true)
  }

  /** Current *goal* pose, in degrees / metres. */
  getPose(): ResolvedCameraPose {
    return {
      azimuth: this.goalAzimuth / DEG,
      elevation: this.goalElevation / DEG,
      distance: this.goalDistance,
      target: [this.goalTarget.x, this.goalTarget.y, this.goalTarget.z],
    }
  }

  /** Keep the CRT framed through rotations until the user chooses another view. */
  frameScreen(bounds: THREE.Box3): void {
    const { aspect, fov } = this.camera
    const size = bounds.getSize(new THREE.Vector3())
    const target = bounds.getCenter(new THREE.Vector3())
    // In landscape the d-pad needs three 44px keys, two gaps and the edge inset.
    const sideRoom = Math.max(0.24, 164 / Math.max(1, this.domElement.clientWidth))
    const width = aspect < 1 ? 0.86 : Math.max(0.25, 1 - 2 * sideRoom)
    const height = aspect < 1 ? 0.5 : 0.74
    const halfFov = Math.tan(fov * DEG / 2)
    const distance = Math.max(size.x / (width * aspect), size.y / height) / (2 * halfFov)
    if (aspect < 1) target.y -= 0.24 * distance * halfFov
    this.jumpTo({ azimuth: 0, elevation: 2, distance, target })
    this.screenBounds = bounds
    this.framedAspect = aspect
  }

  resetPose(immediate = false): void {
    this.setPose(defaultPose(), immediate)
  }

  setAutoRotate(enabled: boolean): void {
    if (enabled) this.screenBounds = null
    this.autoRotateEnabled = enabled
    if (!enabled) this.idleTime = 0
  }

  get autoRotate(): boolean {
    return this.autoRotateEnabled
  }

  get autoRotating(): boolean {
    return this.autoRotateEnabled && this.idleTime > IDLE_DELAY
  }

  /** Reset the idle timer — call this from any other system that counts as user input. */
  notifyInteraction(): void {
    this.idleTime = 0
  }

  /**
   * True when the damping has landed and the auto-rotate is not driving: the next
   * `update()` will not move the camera. The Engine reads this (plus a raw camera
   * matrix comparison) to decide whether a frame needs presenting at all.
   */
  get isSettled(): boolean {
    return (
      !this.autoRotating &&
      this.curAzimuth === this.goalAzimuth &&
      this.curElevation === this.goalElevation &&
      this.curDistance === this.goalDistance &&
      this.curTarget.equals(this.goalTarget)
    )
  }

  /** Advance damping and auto-rotate, then write the result to the camera. */
  update(dt: number): void {
    if (this.disposed) return
    if (this.screenBounds && this.camera.aspect !== this.framedAspect) {
      this.frameScreen(this.screenBounds)
    }
    this.idleTime += dt
    if (this.autoRotating) {
      const ramp = smoothstep(0, AUTO_ROTATE_RAMP, this.idleTime - IDLE_DELAY)
      this.goalAzimuth += AUTO_ROTATE_SPEED * ramp * dt
    }

    this.clampGoals()

    if (this.isSettled) return

    // Frame-rate independent exponential smoothing.
    const k = 1 - Math.exp(-DAMPING * dt)
    this.curAzimuth += shortestDelta(this.curAzimuth, this.goalAzimuth) * k
    this.curElevation += (this.goalElevation - this.curElevation) * k
    this.curDistance += (this.goalDistance - this.curDistance) * k
    this.curTarget.lerp(this.goalTarget, k)

    // Snap once inside the sub-pixel band, so the exponential approach converges in
    // finite time instead of asymptotically. 1e-5 rad at 0.95 m is ≈ 0.01 mm of
    // subject motion — far below a pixel at 1440p — and without the snap the loop
    // would keep re-rendering forever chasing deltas the screen cannot show.
    if (
      Math.abs(shortestDelta(this.curAzimuth, this.goalAzimuth)) < 1e-5 &&
      Math.abs(this.goalElevation - this.curElevation) < 1e-5 &&
      Math.abs(this.goalDistance - this.curDistance) < 1e-6 &&
      this.curTarget.distanceToSquared(this.goalTarget) < 1e-12
    ) {
      this.land()
    } else {
      this.applyToCamera()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detach()
    this.pointers.clear()
  }

  // ── Internals ───────────────────────────────────────────────────────────────

  /** Everything but the azimuth. Omitted fields keep their goal. */
  private setGoals(pose: CameraPose): void {
    if (pose.elevation !== undefined) this.goalElevation = pose.elevation * DEG
    if (pose.distance !== undefined) this.goalDistance = pose.distance
    if (pose.target !== undefined) readVec3(pose.target, this.goalTarget)
    this.clampGoals()
  }

  private land(): void {
    this.curAzimuth = this.goalAzimuth
    this.curElevation = this.goalElevation
    this.curDistance = this.goalDistance
    this.curTarget.copy(this.goalTarget)
    this.applyToCamera()
  }

  private clampGoals(): void {
    this.goalDistance = clamp(this.goalDistance, MIN_DISTANCE, MAX_DISTANCE)
    this.goalTarget.clamp(PAN_BOUNDS.min, PAN_BOUNDS.max)

    // The camera must never dip below the desk plane. With the target possibly raised
    // above the desk, the admissible minimum elevation depends on the distance.
    const rise = FLOOR_Y - this.goalTarget.y
    const geometricMin = Math.asin(clamp(rise / this.goalDistance, -1, 1))
    const lo = Math.max(MIN_ELEVATION, geometricMin)
    const hi = Math.max(lo, MAX_ELEVATION)
    this.goalElevation = clamp(this.goalElevation, lo, hi)
  }

  private applyToCamera(): void {
    const cosE = Math.cos(this.curElevation)
    const sinE = Math.sin(this.curElevation)
    this.camera.position.set(
      this.curTarget.x + this.curDistance * cosE * Math.sin(this.curAzimuth),
      this.curTarget.y + this.curDistance * sinE,
      this.curTarget.z + this.curDistance * cosE * Math.cos(this.curAzimuth),
    )
    // Belt and braces: even mid-damping the camera stays above the desk.
    this.camera.position.y = Math.max(this.camera.position.y, FLOOR_Y)
    this.camera.lookAt(this.curTarget)
    this.camera.updateMatrixWorld()
  }

  private attach(): void {
    const el = this.domElement
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('wheel', this.onWheel, { passive: false })
    el.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('pointermove', this.onPointerMove, { passive: false })
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onPointerUp)
    window.addEventListener('blur', this.onBlur)
  }

  private detach(): void {
    const el = this.domElement
    el.removeEventListener('pointerdown', this.onPointerDown)
    el.removeEventListener('wheel', this.onWheel)
    el.removeEventListener('contextmenu', this.onContextMenu)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onPointerUp)
    window.removeEventListener('blur', this.onBlur)
  }

  private readonly onContextMenu = (e: Event): void => {
    e.preventDefault()
  }

  private readonly onBlur = (): void => {
    this.pointers.clear()
    this.dragMode = 'none'
    this.dragArmed = false
    this.dragging = false
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    this.notifyInteraction()

    if (this.pointers.size === 1) {
      const wantsPan = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey
      this.dragMode = wantsPan ? 'pan' : 'orbit'
      this.dragArmed = true
      this.dragging = false
      this.downX = e.clientX
      this.downY = e.clientY
      this.lastX = e.clientX
      this.lastY = e.clientY
    } else if (this.pointers.size === 2) {
      this.dragMode = 'gesture'
      this.dragArmed = true
      this.dragging = true
      this.readGesture()
    } else {
      this.dragMode = 'none'
    }
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.enabled || !this.pointers.has(e.pointerId)) return
    const sample = this.pointers.get(e.pointerId)
    if (!sample) return
    sample.x = e.clientX
    sample.y = e.clientY

    if (this.dragMode === 'gesture') {
      this.screenBounds = null
      this.applyGesture()
      this.notifyInteraction()
      if (e.cancelable) e.preventDefault()
      return
    }
    if (!this.dragArmed || this.dragMode === 'none') return

    if (!this.dragging) {
      const travel = Math.hypot(e.clientX - this.downX, e.clientY - this.downY)
      // Below the threshold the press still belongs to the raycast interaction layer.
      if (travel < DRAG_THRESHOLD) return
      this.dragging = true
    }

    const dx = e.clientX - this.lastX
    const dy = e.clientY - this.lastY
    this.lastX = e.clientX
    this.lastY = e.clientY

    this.screenBounds = null
    if (this.dragMode === 'pan') this.pan(dx, dy)
    else this.orbit(dx, dy)

    this.notifyInteraction()
    if (e.cancelable) e.preventDefault()
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return
    if (this.pointers.size === 1) {
      // Dropped from a two-finger gesture back to one finger: re-seat the orbit anchor.
      const remaining = this.pointers.values().next().value
      if (remaining) {
        this.dragMode = 'orbit'
        this.dragArmed = true
        this.dragging = true
        this.lastX = remaining.x
        this.lastY = remaining.y
        this.downX = remaining.x
        this.downY = remaining.y
      }
    } else if (this.pointers.size === 0) {
      this.dragMode = 'none'
      this.dragArmed = false
      this.dragging = false
    }
    this.notifyInteraction()
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.enabled) return
    this.screenBounds = null
    e.preventDefault()
    // Normalise line / page deltas to pixels.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewportHeight() : 1
    const delta = clamp(e.deltaY * unit, -600, 600)
    this.goalDistance *= Math.exp(delta * 0.0011)
    this.clampGoals()
    this.notifyInteraction()
  }

  private orbit(dx: number, dy: number): void {
    const h = this.viewportHeight()
    const speed = 0.85
    this.goalAzimuth -= (TAU * dx * speed) / h
    this.goalElevation += (TAU * dy * speed) / h
    this.clampGoals()
  }

  private pan(dx: number, dy: number): void {
    const h = this.viewportHeight()
    // World units per screen pixel at the target plane.
    const perPx = (2 * this.goalDistance * Math.tan((this.camera.fov * DEG) / 2)) / h
    const m = this.camera.matrixWorld.elements
    this.right.set(m[0] ?? 1, m[1] ?? 0, m[2] ?? 0)
    this.up.set(m[4] ?? 0, m[5] ?? 1, m[6] ?? 0)

    this.goalTarget.add(this.scratchVec.copy(this.right).multiplyScalar(-dx * perPx))
    this.goalTarget.add(this.scratchVec.copy(this.up).multiplyScalar(dy * perPx))
    this.clampGoals()
  }

  private readGesture(): void {
    const it = this.pointers.values()
    const a = it.next().value
    const b = it.next().value
    if (!a || !b) return
    this.gestureDistance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
    this.gestureMidX = (a.x + b.x) / 2
    this.gestureMidY = (a.y + b.y) / 2
  }

  private applyGesture(): void {
    const it = this.pointers.values()
    const a = it.next().value
    const b = it.next().value
    if (!a || !b) return

    const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
    const midX = (a.x + b.x) / 2
    const midY = (a.y + b.y) / 2

    // Pinch → zoom.
    this.goalDistance *= this.gestureDistance / dist
    // Two-finger drag → pan.
    this.pan(midX - this.gestureMidX, midY - this.gestureMidY)

    this.gestureDistance = dist
    this.gestureMidX = midX
    this.gestureMidY = midY
    this.clampGoals()
  }

  private viewportHeight(): number {
    return Math.max(1, this.domElement.clientHeight || window.innerHeight)
  }
}
