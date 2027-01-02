import * as THREE from 'three'
import type { CameraRig } from '../core/CameraRig'
import type { InteractiveUserData } from '../core/types'
import { pickNearest } from './raycastBvh'

/**
 * Picker — raycast hit-testing, hover state, and pointer gestures over the 3D scene.
 *
 * Interactive parts are tagged by their own modules with {@link InteractiveUserData}. The ray runs
 * against a small dedicated set: the tagged meshes, plus a box around every opaque mesh. That keeps
 * occlusion without intersecting the complete production mesh tree on every hover frame. The
 * nearest intersection decides: a tagged mesh is the hit, a box means nothing is hit. See-through
 * meshes stay out of the set, so the silkscreen decal floating 0.15 mm in front of a cartridge
 * cover does not eat its own click, and the CRT faceplate does not shield the phosphor behind it.
 *
 * The keycaps render from a handful of `InstancedMesh`es, so `Keyboard.ts` adds an invisible proxy
 * box per key that carries the tag: three's raycaster ignores `visible`.
 *
 * The picker shares the canvas with `CameraRig` and disables the rig while a part is held. Hover is
 * recomputed once per frame rather than on every `pointermove`, which keeps the cost flat when a
 * trackpad fires 240 events a second. Touch has no hover, so it gets no tooltip either.
 */

/** Pixels of travel before a press becomes a drag. Must match `CameraRig`'s. */
const DRAG_THRESHOLD = 4
/** Milliseconds the pointer must rest on a part before the tooltip appears. */
const TOOLTIP_DELAY = 130

/** The part under the pointer: its own tag, plus where the ray found it. */
export interface PickHit extends InteractiveUserData {
  readonly cursor: NonNullable<InteractiveUserData['cursor']>
  /** The tagged object — not necessarily the mesh the ray touched. */
  readonly object: THREE.Object3D
  /** Set when the tagged object is an `InstancedMesh`. */
  readonly instanceId: number | undefined
  /** Set on cartridges. */
  readonly romId?: string
}

interface PickerHandlers {
  /** Hover entered, moved to another part, or left (`null`). */
  onHover(hit: PickHit | null): void
  onPress(hit: PickHit): void
  /** Pointer moved past the drag threshold while pressing `hit`. Deltas in pixels. */
  onDrag(hit: PickHit, dx: number, dy: number): void
  /** Gesture finished. `dragged` distinguishes a click from a drag. */
  onRelease(hit: PickHit, dragged: boolean): void
  /** Tooltip text, which may depend on state the part's own label cannot know. */
  labelFor(hit: PickHit): string
}

/** `object` or its nearest ancestor that carries a tag. */
function taggedAncestor(object: THREE.Object3D): THREE.Object3D | null {
  let node: THREE.Object3D | null = object
  while (node !== null && node.userData['partId'] === undefined) node = node.parent
  return node
}

/** Can the ray keep going through this mesh, or does it stop here? */
function isSeeThrough(mesh: THREE.Mesh): boolean {
  return [mesh.material].flat().every(({ transparent, depthWrite }) => transparent || !depthWrite)
}

function boundsOf({ geometry }: THREE.Mesh): THREE.Box3 {
  if (geometry.boundingBox === null) geometry.computeBoundingBox()
  return geometry.boundingBox!
}

export class RaycastPicker {
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly pickObjects: THREE.Object3D[] = []
  /** Tagged mesh → the object that carries its tag. Any other pick object is a blocker. */
  private readonly targets = new Map<THREE.Object3D, THREE.Object3D>()
  /** Unit box → the opaque mesh it stands in for. Its `matrix` is relative to that mesh. */
  private readonly boxes = new Map<THREE.Mesh, THREE.Mesh>()
  private readonly boxGeometry = new THREE.BoxGeometry(1, 1, 1)
  private readonly boxMaterial = new THREE.MeshBasicMaterial()
  private pickSetDirty = false

  private hoverHit: PickHit | null = null
  private hoverStale = false
  private pointerDirty = true
  private pointerInside = false
  private pointerReachable = false
  private pointerIsFine = true
  private clientX = 0
  private clientY = 0

  private activeHit: PickHit | null = null
  private activePointerId: number | null = null
  private activeDragged = false
  private lastX = 0
  private lastY = 0

  private tooltip: HTMLDivElement | null = null
  private tooltipTimer = 0

  private cachedRect: DOMRectReadOnly | null = null
  private readonly cameraWorld = new THREE.Matrix4()
  private readonly cameraProjection = new THREE.Matrix4()

  constructor(
    private readonly camera: THREE.Camera,
    private readonly scene: THREE.Scene,
    private readonly domElement: HTMLElement,
    private readonly orbit: CameraRig,
    private readonly handlers: PickerHandlers,
    /** Aborting it removes every listener. */
    signal: AbortSignal,
  ) {
    this.refreshPickSet()
    const resizeObserver = new ResizeObserver(this.markRectDirty)
    resizeObserver.observe(domElement)
    signal.addEventListener('abort', () => {
      resizeObserver.disconnect()
      window.clearTimeout(this.tooltipTimer)
      this.tooltip?.remove()
      this.tooltip = null
      this.boxGeometry.dispose()
      this.boxMaterial.dispose()
    }, { once: true })
    domElement.addEventListener('pointerdown', this.onPointerDown, { signal })
    domElement.addEventListener('pointerenter', this.onPointerEnter, { signal })
    domElement.addEventListener('pointerleave', this.onPointerLeave, { signal })
    window.addEventListener('pointermove', this.onPointerMove, { passive: true, signal })
    window.addEventListener('pointerup', this.onPointerUp, { signal })
    window.addEventListener('pointercancel', this.onPointerCancel, { signal })
    window.addEventListener('blur', this.onWindowBlur, { signal })
    window.addEventListener('resize', this.markRectDirty, { signal })
    window.addEventListener('scroll', this.markRectDirty, { capture: true, signal })
  }

  // ── Frame hook ─────────────────────────────────────────────────────────────

  /** Recompute hover. Call once per frame — the camera may have moved on its own. */
  update(): void {
    if (!this.cameraMoved() && !this.pointerDirty && !this.hoverStale && !this.pickSetDirty) return

    if (this.pickSetDirty) this.refreshPickSet()
    if (this.pointerDirty) this.pointerReachable = this.pointerInside && this.canvasIsOnTop()
    this.pointerDirty = false

    if (!this.pointerReachable) {
      if (this.hoverHit !== null) this.setHover(null)
      return
    }
    if (this.activeHit !== null) return

    if (this.hoverStale) {
      this.hoverStale = false
      this.hoverHit = null
    }
    this.setHover(this.pickAt(this.clientX, this.clientY))
  }

  /**
   * Drop the cached hover so the next frame re-emits it. Call after the scene changed
   * under a stationary cursor — a cartridge left the slot, a label became stale.
   */
  invalidate(): void {
    this.hoverStale = true
    this.pickSetDirty = true
  }

  /**
   * `pointerenter` alone is not enough: the HUD floats over the canvas, and hovering a control
   * panel must not also light up the machine behind it. Asked again only when the pointer or the
   * canvas rect changes, so camera auto-rotation does not trigger a DOM hit-test by itself.
   */
  private canvasIsOnTop(): boolean {
    const { left, right, top, bottom } = this.readRect()
    if (this.clientX < left || this.clientX > right || this.clientY < top || this.clientY > bottom) {
      return false
    }
    const topmost = document.elementFromPoint(this.clientX, this.clientY)
    return topmost === null || topmost === this.domElement
  }

  private readonly markRectDirty = (): void => {
    this.cachedRect = null
    this.pointerDirty = true
  }

  private readRect(): DOMRectReadOnly {
    return (this.cachedRect ??= this.domElement.getBoundingClientRect())
  }

  /** Has the camera changed since the last call? */
  private cameraMoved(): boolean {
    const { matrixWorld, projectionMatrix } = this.camera
    if (this.cameraWorld.equals(matrixWorld) && this.cameraProjection.equals(projectionMatrix)) {
      return false
    }
    this.cameraWorld.copy(matrixWorld)
    this.cameraProjection.copy(projectionMatrix)
    return true
  }

  // ── Picking ────────────────────────────────────────────────────────────────

  /** Hit-test at viewport coordinates. Returns the nearest reachable tagged part. */
  private pickAt(clientX: number, clientY: number): PickHit | null {
    if (this.pickSetDirty) this.refreshPickSet()
    const rect = this.readRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(this.pointer, this.camera)
    for (const [box, mesh] of this.boxes) {
      box.matrixWorld.multiplyMatrices(mesh.matrixWorld, box.matrix)
    }

    const nearest = pickNearest(this.raycaster, this.pickObjects)
    const object = nearest && this.targets.get(nearest.object)
    if (!nearest || !object) return null
    return {
      cursor: 'pointer',
      ...(object.userData as InteractiveUserData),
      object,
      instanceId: nearest.object === object ? nearest.instanceId : undefined,
    }
  }

  private refreshPickSet(): void {
    this.pickSetDirty = false
    this.pickObjects.length = 0
    this.targets.clear()
    this.boxes.clear()
    this.scene.updateMatrixWorld()

    const targetCentres: THREE.Vector3[] = []
    const blockers: THREE.Mesh[] = []
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      const tagged = taggedAncestor(object)
      if (tagged !== null) {
        this.pickObjects.push(object)
        this.targets.set(object, tagged)
        const centre = boundsOf(object).getCenter(new THREE.Vector3())
        targetCentres.push(centre.applyMatrix4(object.matrixWorld))
      } else if (!isSeeThrough(object)) {
        blockers.push(object)
      }
    })

    for (const mesh of blockers) {
      const bounds = boundsOf(mesh)
      const worldBounds = bounds.clone().applyMatrix4(mesh.matrixWorld)
      // A box cannot stand in for a bezel, shell, or panel whose aperture contains an
      // interactive control: it would fill that aperture and make the target unreachable.
      // Those keep their exact geometry, and so do instanced meshes, whose parts lie apart.
      // Every other opaque detail gets a 12-triangle box.
      if (
        mesh instanceof THREE.InstancedMesh ||
        targetCentres.some((point) => worldBounds.containsPoint(point))
      ) {
        this.pickObjects.push(mesh)
        continue
      }

      const size = bounds.getSize(new THREE.Vector3())
      if (size.x <= 0 || size.y <= 0 || size.z <= 0) continue
      const box = new THREE.Mesh(this.boxGeometry, this.boxMaterial)
      box.matrix.makeScale(size.x, size.y, size.z)
      box.matrix.setPosition(bounds.getCenter(new THREE.Vector3()))
      this.pickObjects.push(box)
      this.boxes.set(box, mesh)
    }
  }

  // ── Hover ──────────────────────────────────────────────────────────────────

  private setHover(hit: PickHit | null): void {
    const previous = this.hoverHit
    this.hoverHit = hit

    if (hit !== null && previous?.object === hit.object && previous.instanceId === hit.instanceId) {
      // Same part, new ray position: only the tooltip needs to follow the cursor.
      this.positionTooltip()
      return
    }

    // Mid-gesture the cursor belongs to the gesture, not to whatever is under the ray.
    if (this.activeHit === null) this.domElement.style.cursor = hit?.cursor ?? ''
    this.updateTooltip(hit)
    this.handlers.onHover(hit)
  }

  // ── Tooltip ────────────────────────────────────────────────────────────────

  private createTooltip(): HTMLDivElement {
    const node = document.createElement('div')
    node.dataset['msxTooltip'] = ''
    node.setAttribute('role', 'tooltip')
    // Inline so the HUD's stylesheet is never a load-bearing dependency; every value is
    // a custom property the HUD can override without touching this file.
    node.style.cssText = [
      'position:fixed',
      'z-index:8',
      'pointer-events:none',
      'opacity:0',
      'transform:translate3d(0,4px,0)',
      'transition:opacity 120ms ease,transform 120ms ease',
      'padding:var(--msx-tip-pad,5px 9px)',
      'border-radius:var(--msx-tip-radius,3px)',
      'border:1px solid var(--msx-tip-border,rgba(214,210,199,0.16))',
      'background:var(--msx-tip-bg,rgba(14,14,16,0.92))',
      'color:var(--msx-tip-fg,#d8d5cc)',
      'font:500 11.5px/1.35 Inter,system-ui,sans-serif',
      'letter-spacing:0.02em',
      // Wraps rather than truncating: a hover label that ends in "…" tells the user
      // nothing, and these labels are full sentences in pt-BR.
      'max-width:min(300px,62vw)',
      'white-space:normal',
      'text-wrap:balance',
      'backdrop-filter:blur(6px)',
      '-webkit-backdrop-filter:blur(6px)',
    ].join(';')
    const host = this.domElement.parentElement ?? document.body
    host.appendChild(node)
    return node
  }

  private updateTooltip(hit: PickHit | null): void {
    window.clearTimeout(this.tooltipTimer)
    if (hit === null || !this.pointerIsFine || this.activeHit !== null) {
      this.hideTooltip()
      return
    }
    const text = this.handlers.labelFor(hit)
    this.tooltipTimer = window.setTimeout(() => this.showTooltip(text), TOOLTIP_DELAY)
  }

  private showTooltip(text: string): void {
    this.tooltip ??= this.createTooltip()
    this.tooltip.textContent = text
    this.tooltip.setAttribute('aria-hidden', 'false')
    this.tooltip.style.opacity = '1'
    this.tooltip.style.transform = 'translate3d(0,0,0)'
    this.positionTooltip()
  }

  private positionTooltip(): void {
    const node = this.tooltip
    if (node === null || node.style.opacity === '0') return
    const width = node.offsetWidth
    const height = node.offsetHeight
    const margin = 14
    const left = Math.min(this.clientX + margin, window.innerWidth - width - 8)
    // Flip above the cursor when there is no room below.
    const below = this.clientY + margin
    const top = below + height > window.innerHeight - 8 ? this.clientY - height - margin : below
    node.style.left = `${Math.max(8, left)}px`
    node.style.top = `${Math.max(8, top)}px`
  }

  private hideTooltip(): void {
    const node = this.tooltip
    if (node === null) return
    node.style.opacity = '0'
    node.style.transform = 'translate3d(0,4px,0)'
    node.setAttribute('aria-hidden', 'true')
  }

  // ── Pointer plumbing ───────────────────────────────────────────────────────

  private trackPointer(event: PointerEvent): void {
    this.clientX = event.clientX
    this.clientY = event.clientY
    this.pointerIsFine = event.pointerType !== 'touch'
  }

  private readonly onPointerEnter = (event: PointerEvent): void => {
    this.trackPointer(event)
    this.pointerInside = true
    this.pointerDirty = true
  }

  private readonly onPointerLeave = (): void => {
    this.pointerInside = false
    this.pointerReachable = false
    this.pointerDirty = true
    if (this.activeHit === null) this.setHover(null)
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const onCanvas = event.target === this.domElement
    if (
      event.clientX !== this.clientX ||
      event.clientY !== this.clientY ||
      this.pointerIsFine !== (event.pointerType !== 'touch') ||
      (onCanvas && !this.pointerInside)
    ) {
      this.pointerDirty = true
    }
    this.trackPointer(event)
    if (onCanvas) this.pointerInside = true

    if (this.activeHit === null) {
      this.positionTooltip()
      return
    }
    if (event.pointerId !== this.activePointerId) return

    const dx = event.clientX - this.lastX
    const dy = event.clientY - this.lastY
    if (!this.activeDragged && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    this.activeDragged = true
    this.lastX = event.clientX
    this.lastY = event.clientY
    this.handlers.onDrag(this.activeHit, dx, dy)
    this.orbit.notifyInteraction()
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Two fingers belong to the camera, wherever they land. It has counted this one already.
    // The first finger is primary even with a mouse button down, and that is no pinch.
    if (this.orbit.multiTouch && !event.isPrimary) {
      this.releaseActive(true)
      return
    }
    if (this.activeHit !== null) return
    // Secondary and middle buttons belong to the camera rig (pan).
    if (event.button !== 0 && event.pointerType === 'mouse') return

    // A touch press comes without a move before it.
    this.onPointerEnter(event)
    const hit = this.pickAt(event.clientX, event.clientY)
    if (hit === null) return

    this.activeHit = hit
    this.activePointerId = event.pointerId
    this.lastX = event.clientX
    this.lastY = event.clientY

    // Take the gesture away from the orbit controller: dragging a knob must not also
    // swing the camera. `CameraRig` reads `enabled` inside its own move handler, so
    // flipping it here is enough — no event has to be swallowed.
    this.orbit.enabled = false
    this.orbit.notifyInteraction()

    this.hideTooltip()
    window.clearTimeout(this.tooltipTimer)
    this.domElement.style.cursor = hit.cursor === 'grab' ? 'grabbing' : hit.cursor
    this.handlers.onPress(hit)
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.finishGesture(event, this.activeDragged)
  }

  /** A cancelled gesture counts as a drag, so it never turns into a click. */
  private readonly onPointerCancel = (event: PointerEvent): void => {
    this.finishGesture(event, true)
  }

  private finishGesture(event: PointerEvent, dragged: boolean): void {
    if (this.activeHit === null || event.pointerId !== this.activePointerId) return
    this.releaseActive(dragged)
    if (this.pointerIsFine && this.pointerInside) {
      this.setHover(this.pickAt(event.clientX, event.clientY))
      this.pointerDirty = false
    } else {
      this.setHover(null)
    }
  }

  private readonly onWindowBlur = (): void => {
    this.releaseActive(true)
    this.setHover(null)
    this.pointerDirty = true
  }

  /** Hands the pointer back to the camera and reports the end of the gesture, if there is one. */
  private releaseActive(dragged: boolean): void {
    const hit = this.activeHit
    if (hit === null) return
    this.activeHit = null
    this.activePointerId = null
    this.activeDragged = false
    this.orbit.enabled = true
    this.handlers.onRelease(hit, dragged)
  }
}
