import type * as THREE from 'three'
import type { MaterialLibrary } from './Materials'

/**
 * Shared contracts. Every model module implements `SceneModule` so the Engine can
 * compose them without knowing their internals. Physical model modules share these
 * contracts; the interaction layer coordinates their explicit control APIs.
 */

/** Names of interactive parts, used for raycast hit-testing and the HUD. */
export type PartId =
  | 'power-switch'
  | 'slot-a-cover'
  | 'slot-b-cover'
  | 'cartridge-a'
  | 'cartridge-b'
  | 'keyboard-key'
  | 'crt-screen'
  | 'crt-knob-brightness'
  | 'crt-knob-contrast'
  | 'joystick-stick'
  | 'joystick-button-a'
  | 'joystick-button-b'
  | 'speaker-level-knob'
  | 'voltage-selector'

/** Attached to `Object3D.userData` on every interactive mesh. */
export interface InteractiveUserData {
  readonly partId: PartId
  /** Free-form key identity for keyboard caps, e.g. 'KeyA', 'Enter', 'F1'. */
  readonly keyCode?: string
  /** pt-BR tooltip shown on hover. */
  readonly label: string
  /** Cursor to show on hover. */
  readonly cursor?: 'pointer' | 'grab' | 'ew-resize'
}

export interface ModuleContext {
  readonly scene: THREE.Scene
  readonly renderer: THREE.WebGLRenderer
  readonly camera: THREE.PerspectiveCamera
  /** Shared PBR material library — never construct case plastic yourself. */
  readonly materials: MaterialLibrary
}

export interface SceneModule {
  readonly name: string
  /** Build geometry. Must be pure — no side effects outside the returned group. */
  build(ctx: ModuleContext): Promise<THREE.Group> | THREE.Group
  /**
   * Per-frame update. `dt` in seconds, up to 1/4 s on a slow frame. Integrate all of it
   * and subdivide where a solver needs short steps; a private clamp is slow motion. Optional.
   *
   * Return `false` to declare the module *settled* — nothing it owns will change
   * pixels this frame. When every module is settled (and the camera too) the Engine
   * skips presenting the frame entirely: render-on-demand. `true` or `undefined`
   * keep the frame rendering, so a module that never opts in never regresses.
   *
   * A module that moves shadow-casting geometry must also raise
   * `renderer.shadowMap.needsUpdate = true` on the frames it writes transforms —
   * the shadow atlas is frozen (`shadowMap.autoUpdate = false`) and only redraws
   * when asked, the same dirty idiom as `instanceMatrix.needsUpdate`.
   */
  update?(dt: number): boolean | void
  /**
   * Called only on frames that will actually be presented, after every `update()`
   * and immediately before the pipeline renders. This is where render-coupled work
   * belongs (reflection probes, contact captures): work done here never runs for a
   * frame the Engine decided to skip.
   */
  beforeRender?(dt: number): void
  /** Undo what lives outside WebGL: listeners, timers, DOM. The engine drops the context. */
  dispose?(): void
}

export interface PowerState {
  readonly on: boolean
  /** 0→1 CRT warm-up ramp. Screen brightness follows this, never snaps on. */
  readonly warmth: number
}
