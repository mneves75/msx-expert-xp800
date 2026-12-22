import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  NoBlending,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  type IUniform,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three'

/** A material that overwrites its whole target, as every pass except AO does. */
export function makePassMaterial(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, IUniform>,
): ShaderMaterial {
  return new ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    blending: NoBlending,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  })
}

/**
 * Shared fullscreen-triangle blit helper for the lean WebGL2 post-processing chain.
 * One triangle covers clip space [-1, 1]^2 with UVs [0, 1]^2 and avoids the diagonal
 * quad seam where fragment derivatives are evaluated twice.
 */
export class FullscreenBlit {
  private readonly geometry: BufferGeometry
  private readonly mesh: Mesh<BufferGeometry, ShaderMaterial>
  private readonly scene: Scene
  private readonly camera: OrthographicCamera

  public constructor(initialMaterial: ShaderMaterial) {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    )
    geometry.setAttribute(
      'uv',
      new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2),
    )
    this.geometry = geometry
    this.mesh = new Mesh(geometry, initialMaterial)
    this.mesh.frustumCulled = false
    this.scene = new Scene()
    this.scene.add(this.mesh)
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  }

  public render(
    renderer: WebGLRenderer,
    material: ShaderMaterial,
    target: WebGLRenderTarget | null,
  ): void {
    this.mesh.material = material
    renderer.setRenderTarget(target)
    renderer.render(this.scene, this.camera)
  }

  public dispose(): void {
    this.geometry.dispose()
  }
}

export interface PipelinePass {
  enabled: boolean
}
