import {
  BufferAttribute,
  BufferGeometry,
  HalfFloatType,
  Mesh,
  NoBlending,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type IUniform,
  type RenderTargetOptions,
  type Texture,
  type WebGLRenderer,
} from 'three'

/** One effect of the chain. */
export interface Pass {
  enabled: boolean
  /** Overwrites `output`, which it may use as scratch space until then. */
  render(input: WebGLRenderTarget, output: WebGLRenderTarget): void
}

export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

/** Draws fullscreen passes, and owns every material, target and texture they are made of. */
export class Compositor {
  /** The texture being read. Every material has these, so its shader need only declare them. */
  readonly uniforms = {
    inputBuffer: { value: null as Texture | null },
    texelSize: { value: new Vector2() },
    resolution: { value: new Vector2() },
  }

  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly mesh: Mesh
  private readonly targets: { readonly target: WebGLRenderTarget; readonly halvings: number }[] = []
  private readonly owned: { dispose(): void }[] = []

  constructor(private readonly renderer: WebGLRenderer) {
    // One triangle covers the target. Two would shade the pixels along their shared edge twice.
    const geometry = this.own(new BufferGeometry())
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2))
    this.mesh = new Mesh(geometry)
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
  }

  own<T extends { dispose(): void }>(resource: T): T {
    this.owned.push(resource)
    return resource
  }

  /** A material that overwrites its whole target. */
  material(vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>): ShaderMaterial {
    return this.own(
      new ShaderMaterial({
        uniforms: { ...this.uniforms, ...uniforms },
        vertexShader,
        fragmentShader,
        blending: NoBlending,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      }),
    )
  }

  /**
   * A target that follows the drawing buffer's size, halved `halvings` times. It takes GPU
   * memory only while something draws into it.
   */
  target(halvings = 0, options: RenderTargetOptions = {}): WebGLRenderTarget {
    const target = this.own(new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, ...options }))
    this.targets.push({ target, halvings })
    return target
  }

  setSize(width: number, height: number): void {
    for (const { target, halvings } of this.targets) {
      target.setSize(Math.max(1, width >> halvings), Math.max(1, height >> halvings))
    }
  }

  draw(material: ShaderMaterial, input: WebGLRenderTarget, output: WebGLRenderTarget | null): void {
    const { inputBuffer, texelSize, resolution } = this.uniforms
    inputBuffer.value = input.texture
    texelSize.value.set(1 / input.width, 1 / input.height)
    resolution.value.set(input.width, input.height)
    this.mesh.material = material
    this.renderer.setRenderTarget(output)
    this.renderer.render(this.scene, this.camera)
  }

  /** Frees the memory of every target. The next draw into one allocates it again. */
  releaseTargets(): void {
    for (const { target } of this.targets) target.dispose()
  }

  dispose(): void {
    for (const resource of this.owned) resource.dispose()
  }
}
