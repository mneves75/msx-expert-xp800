import { Texture, type Object3D, type WebGLRenderer } from 'three'
import { breathe } from './cooperative'
import type { Engine } from './Engine'
import type { AdaptiveQualityHandle } from './AdaptiveQuality'
import type { PostFX } from './PostFX'
import { readPrograms } from './programs'

const POLL_MS = 4
/** A driver that never reports completion must delay the first frame, not prevent it. */
const DRIVER_WAIT_MS = 20_000

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Coarse pointers see the scene while the active profile's AO programs link. */
export function deferAmbientOcclusion(engine: Engine, postFX: PostFX, quality: AdaptiveQualityHandle): void {
  const enable = async (): Promise<void> => {
    if (quality.tier >= 2) return
    const { ao } = postFX.passes
    ao.enabled = true
    const linked = postFX.linkEffects()
    ao.enabled = false
    await linked
    // The quality controller can replace the profile while the driver is busy.
    if (postFX.passes.ao !== ao) return enable()
    ao.enabled = quality.tier < 2
    engine.requestRender(2)
  }
  if ('requestIdleCallback' in window) window.requestIdleCallback(() => void enable(), { timeout: 1000 })
  else setTimeout(() => void enable(), 250)
}

/** Deliberately hidden meshes, such as picking proxies, stay out. */
function visibleMeshes(root: Object3D): Object3D[] {
  const meshes: Object3D[] = []
  root.traverse((object) => {
    if ((object as { isMesh?: boolean }).isMesh === true && object.visible) meshes.push(object)
  })
  return meshes
}

function texturesOf(root: Object3D): Set<Texture> {
  const textures = new Set<Texture>()
  root.traverse((object) => {
    for (const material of [(object as { material?: unknown }).material].flat()) {
      for (const slot of Object.values(material ?? {})) if (slot instanceof Texture) textures.add(slot)
    }
  })
  return textures
}

/** Waits, without blocking, until the driver has worked through everything submitted so far. */
async function driverIdle(renderer: WebGLRenderer): Promise<void> {
  const gl = renderer.getContext() as WebGL2RenderingContext
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (fence === null) return
  gl.flush()
  const deadline = performance.now() + DRIVER_WAIT_MS
  while (gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.UNSIGNALED && performance.now() < deadline) {
    await delay(POLL_MS)
  }
  gl.deleteSync(fence)
}

/**
 * Prepares the GPU for each part of the scene while the rest is still being built.
 *
 * On a first visit the driver's shader compiler takes longer than the whole of this app's own
 * startup work, so it has to start early and run beside it. Programs link in parallel. Then each
 * mesh is drawn once behind the boot veil, which makes the driver generate the machine code, one
 * pipeline after another. That leaves the first real frame nothing to create.
 */
export class Warmup {
  private queue: Promise<void> = Promise.resolve()

  public constructor(
    private readonly engine: Engine,
    private readonly postFX: PostFX,
  ) {}

  /** A boot that failed has already released everything this draws with. */
  private get cancelled(): boolean {
    return this.engine.lifecycle === 'disposed'
  }

  /** Resolves when everything added so far is ready. Never rejects: Three creates what is missing. */
  public get done(): Promise<void> {
    return this.queue
  }

  public addScene(root: Object3D): void {
    // Listed now: by the time it draws, the scene also holds groups whose programs are not linked.
    const meshes = visibleMeshes(root)
    const textures = texturesOf(root)
    this.add(this.postFX.linkScene(root), () => this.drawOnce(meshes, textures))
  }

  /** `draw` runs after the earlier ones, once `linked` resolves and the driver is free. */
  public add(linked: Promise<void>, draw: () => void | Promise<void>): void {
    this.queue = Promise.all([this.queue, Promise.race([linked, delay(DRIVER_WAIT_MS)])])
      .then(async () => {
        await driverIdle(this.engine.renderer)
        if (!this.cancelled) await draw()
      })
      .catch((error: unknown) => console.warn('[warmup] aquecimento falhou:', error))
  }

  private async drawOnce(meshes: Object3D[], textures: Set<Texture>): Promise<void> {
    const { renderer, scene } = this.engine
    for (const texture of textures) {
      await breathe()
      if (this.cancelled) return
      renderer.initTexture(texture)
    }

    readPrograms(renderer)
    const others = visibleMeshes(scene).filter((mesh) => !meshes.includes(mesh))
    // The opening view leaves out part of the joystick, which the first turn would then wait for.
    const culled = meshes.filter((mesh) => mesh.frustumCulled)
    for (const mesh of others) mesh.visible = false
    for (const mesh of culled) mesh.frustumCulled = false
    try {
      // Shadow casters need their own programs, and only a dirty atlas draws them.
      renderer.shadowMap.needsUpdate = true
      this.postFX.primeScene()
    } finally {
      for (const mesh of others) mesh.visible = true
      for (const mesh of culled) mesh.frustumCulled = true
    }
  }
}
