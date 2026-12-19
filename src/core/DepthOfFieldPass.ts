import {
  HalfFloatType,
  LinearFilter,
  NoBlending,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three'
import type { FullscreenBlit, PipelinePass } from './fullscreen'

const COMMON_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const COC_FRAG = /* glsl */ `
#include <common>
#include <packing>
uniform highp sampler2D depthBuffer;
uniform mat4 projectionMatrix;
uniform mat4 projectionMatrixInverse;
uniform float cameraNear;
uniform float cameraFar;
uniform float focusDistance;
uniform float focusRange;
varying vec2 vUv;
void main() {
  float depth = texture2D(depthBuffer, vUv).r;
  float viewZ = perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
  vec4 clipPosition = vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
  float clipW = projectionMatrix[2][3] * viewZ + projectionMatrix[3][3];
  clipPosition *= clipW;
  vec3 viewPosition = (projectionMatrixInverse * clipPosition).xyz;
  float dist = length(viewPosition);
  float signedDistance = dist - focusDistance;
  float magnitude = smoothstep(0.0, focusRange, abs(signedDistance));
  gl_FragColor = vec4(magnitude * step(signedDistance, 0.0), magnitude * step(0.0, signedDistance), 0.0, 1.0);
}
`

const KAWASE_VERT = /* glsl */ `
uniform vec4 texelSize;
uniform float kernel;
uniform float scale;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
void main() {
  vec2 uv = position.xy * 0.5 + 0.5;
  vec2 dUv = (texelSize.xy * vec2(kernel) + texelSize.zw) * scale;
  vUv0 = vec2(uv.x - dUv.x, uv.y + dUv.y);
  vUv1 = vec2(uv.x + dUv.x, uv.y + dUv.y);
  vUv2 = vec2(uv.x + dUv.x, uv.y - dUv.y);
  vUv3 = vec2(uv.x - dUv.x, uv.y - dUv.y);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const KAWASE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
void main() {
  vec4 sum = texture2D(inputBuffer, vUv0);
  sum += texture2D(inputBuffer, vUv1);
  sum += texture2D(inputBuffer, vUv2);
  sum += texture2D(inputBuffer, vUv3);
  gl_FragColor = sum * 0.25;
}
`

const MASK_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform mediump sampler2D maskTexture;
uniform float strength;
varying vec2 vUv;
void main() {
  float mask = clamp(texture2D(maskTexture, vUv).g * strength, 0.0, 1.0);
  gl_FragColor = mask * texture2D(inputBuffer, vUv);
}
`

const BOKEH_BASE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform lowp sampler2D cocBuffer;
uniform vec4 kernel64[32];
uniform vec2 texelSize;
uniform float scale;
uniform float foreground;
varying vec2 vUv;
void main() {
  vec2 cocNearFar = texture2D(cocBuffer, vUv).rg * scale;
  float coc = mix(cocNearFar.y, cocNearFar.x, foreground);
  if (coc == 0.0) {
    gl_FragColor = texture2D(inputBuffer, vUv);
  } else {
    float span = mix(coc, max(cocNearFar.x, cocNearFar.y), foreground);
    vec2 stepUv = texelSize * span;
    vec4 acc = vec4(0.0);
    for (int i = 0; i < 32; ++i) {
      vec4 k = kernel64[i];
      acc += texture2D(inputBuffer, stepUv * k.xy + vUv);
      acc += texture2D(inputBuffer, stepUv * k.zw + vUv);
    }
    gl_FragColor = acc / 64.0;
  }
}
`

const BOKEH_FILL_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform lowp sampler2D cocBuffer;
uniform vec4 kernel16[8];
uniform vec2 texelSize;
uniform float scale;
uniform float foreground;
varying vec2 vUv;
void main() {
  vec2 cocNearFar = texture2D(cocBuffer, vUv).rg * scale;
  float coc = mix(cocNearFar.y, cocNearFar.x, foreground);
  if (coc == 0.0) {
    gl_FragColor = texture2D(inputBuffer, vUv);
  } else {
    float span = mix(coc, max(cocNearFar.x, cocNearFar.y), foreground);
    vec2 stepUv = texelSize * span;
    vec4 maxValue = texture2D(inputBuffer, vUv);
    for (int i = 0; i < 8; ++i) {
      vec4 k = kernel16[i];
      maxValue = max(texture2D(inputBuffer, stepUv * k.xy + vUv), maxValue);
      maxValue = max(texture2D(inputBuffer, stepUv * k.zw + vUv), maxValue);
    }
    gl_FragColor = maxValue;
  }
}
`

const COMBINE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform mediump sampler2D nearColorBuffer;
uniform mediump sampler2D farColorBuffer;
uniform lowp sampler2D nearCoCBuffer;
uniform lowp sampler2D farCoCBuffer;
uniform float scale;
varying vec2 vUv;
void main() {
  vec4 inputColor = texture2D(inputBuffer, vUv);
  vec4 colorNear = texture2D(nearColorBuffer, vUv);
  vec4 colorFar = texture2D(farColorBuffer, vUv);
  float cocNear = min(texture2D(nearCoCBuffer, vUv).r * scale, 1.0);
  float cocFar = min(texture2D(farCoCBuffer, vUv).g * scale, 1.0);
  colorFar.a *= cocFar;
  vec4 result = inputColor * (1.0 - cocFar) + colorFar;
  result = mix(result, colorNear, cocNear);
  gl_FragColor = result;
}
`

const KAWASE_MEDIUM_KERNEL = [0, 1, 1, 2] as const

function makeTarget(): WebGLRenderTarget {
  return new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  })
}

function generateBokehKernels(): { k64: Vector4[]; k16: Vector4[] } {
  const GOLDEN_ANGLE = 2.39996323
  const sqrt80 = Math.sqrt(80)
  const p64: number[] = []
  const p16: number[] = []
  for (let i = 0; i < 80; i++) {
    const theta = i * GOLDEN_ANGLE
    const r = Math.sqrt(i) / sqrt80
    const u = r * Math.cos(theta)
    const v = r * Math.sin(theta)
    if (i % 5 === 0) p16.push(u, v)
    else p64.push(u, v)
  }
  const pack = (arr: number[]): Vector4[] => {
    const out: Vector4[] = []
    for (let i = 0; i < arr.length; i += 4) {
      out.push(new Vector4(arr[i] ?? 0, arr[i + 1] ?? 0, arr[i + 2] ?? 0, arr[i + 3] ?? 0))
    }
    return out
  }
  return { k64: pack(p64), k16: pack(p16) }
}

export interface DepthOfFieldHandle {
  mainCamera: PerspectiveCamera
  target: Vector3 | null
  bokehScale: number
  readonly resolution: { scale: number }
}

/**
 * Depth-of-field pass matching postprocessing's DepthOfFieldEffect (CoC,
 * medium Kawase foreground CoC blur, masked far bokeh, near bokeh, combine).
 */
export class DepthOfFieldPass implements PipelinePass {
  public enabled = true
  public target: Vector3 | null = null
  public bokehScale: number
  public focusDistance: number
  public focusRange: number
  private resolutionScale: number
  private width = 1
  private height = 1
  private depthTexture: Texture | null = null
  private readonly camPos = new Vector3()
  private readonly texelFull = new Vector2(1, 1)
  private readonly texelScaled = new Vector2(1, 1)
  private readonly kawaseTexel = new Vector4(1, 1, 0.5, 0.5)

  private readonly cocTarget = makeTarget()
  private readonly cocBlurA = makeTarget()
  private readonly cocBlurB = makeTarget()
  private readonly maskedTarget = makeTarget()
  private readonly farTarget = makeTarget()
  private readonly farWorkTarget = makeTarget()
  private readonly workTarget = makeTarget()
  private readonly nearTarget = makeTarget()

  private readonly cocMat: ShaderMaterial
  private readonly kawaseMat: ShaderMaterial
  private readonly maskMat: ShaderMaterial
  private readonly bokehBaseMat: ShaderMaterial
  private readonly bokehFillMat: ShaderMaterial
  private readonly combineMat: ShaderMaterial

  public readonly handle: DepthOfFieldHandle

  public constructor(
    private camera: PerspectiveCamera,
    private readonly blit: FullscreenBlit,
    opts: {
      focusDistance: number
      focusRange: number
      bokehScale: number
      resolutionScale: number
    },
  ) {
    this.focusDistance = opts.focusDistance
    this.focusRange = opts.focusRange
    this.bokehScale = opts.bokehScale
    this.resolutionScale = opts.resolutionScale

    const { k64, k16 } = generateBokehKernels()

    this.cocMat = new ShaderMaterial({
      uniforms: {
        depthBuffer: { value: null },
        projectionMatrix: { value: camera.projectionMatrix },
        projectionMatrixInverse: { value: camera.projectionMatrixInverse },
        cameraNear: { value: camera.near },
        cameraFar: { value: camera.far },
        focusDistance: { value: opts.focusDistance },
        focusRange: { value: opts.focusRange },
      },
      vertexShader: COMMON_VERT,
      fragmentShader: COC_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.kawaseMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        texelSize: { value: this.kawaseTexel },
        kernel: { value: 0 },
        scale: { value: 1 },
      },
      vertexShader: KAWASE_VERT,
      fragmentShader: KAWASE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.maskMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        maskTexture: { value: this.cocTarget.texture },
        strength: { value: opts.bokehScale },
      },
      vertexShader: COMMON_VERT,
      fragmentShader: MASK_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.bokehBaseMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        cocBuffer: { value: null },
        kernel64: { value: k64 },
        texelSize: { value: this.texelFull },
        scale: { value: opts.bokehScale },
        foreground: { value: 0 },
      },
      vertexShader: COMMON_VERT,
      fragmentShader: BOKEH_BASE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.bokehFillMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        cocBuffer: { value: null },
        kernel16: { value: k16 },
        texelSize: { value: this.texelFull },
        scale: { value: opts.bokehScale },
        foreground: { value: 0 },
      },
      vertexShader: COMMON_VERT,
      fragmentShader: BOKEH_FILL_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.combineMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        nearColorBuffer: { value: this.nearTarget.texture },
        farColorBuffer: { value: this.farTarget.texture },
        nearCoCBuffer: { value: this.cocBlurB.texture },
        farCoCBuffer: { value: this.cocTarget.texture },
        scale: { value: opts.bokehScale },
      },
      vertexShader: COMMON_VERT,
      fragmentShader: COMBINE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    const self = this
    this.handle = {
      get mainCamera(): PerspectiveCamera {
        return self.camera
      },
      set mainCamera(value: PerspectiveCamera) {
        self.camera = value
      },
      get target(): Vector3 | null {
        return self.target
      },
      set target(value: Vector3 | null) {
        self.target = value
      },
      get bokehScale(): number {
        return self.bokehScale
      },
      set bokehScale(value: number) {
        self.bokehScale = value
      },
      resolution: {
        get scale(): number {
          return self.resolutionScale
        },
        set scale(value: number) {
          self.setResolutionScale(value)
        },
      },
    }
  }

  public setDepthTexture(depthTexture: Texture): void {
    this.depthTexture = depthTexture
  }

  public setResolutionScale(scale: number): void {
    const next = Math.max(0.1, Math.min(1, scale))
    if (next === this.resolutionScale) return
    this.resolutionScale = next
    this.resizeTargets()
  }

  public setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width))
    this.height = Math.max(1, Math.floor(height))
    this.resizeTargets()
  }

  private resizeTargets(): void {
    const w = this.width
    const h = this.height
    const sw = Math.max(1, Math.floor(w * this.resolutionScale))
    const sh = Math.max(1, Math.floor(h * this.resolutionScale))
    this.cocTarget.setSize(w, h)
    this.maskedTarget.setSize(w, h)
    this.farWorkTarget.setSize(w, h)
    this.farTarget.setSize(w, h)
    this.cocBlurA.setSize(sw, sh)
    this.cocBlurB.setSize(sw, sh)
    this.workTarget.setSize(sw, sh)
    this.nearTarget.setSize(sw, sh)
    this.texelFull.set(1 / w, 1 / h)
    this.texelScaled.set(1 / sw, 1 / sh)
    this.kawaseTexel.set(1 / sw, 1 / sh, 0.5 / sw, 0.5 / sh)
  }

  public render(
    renderer: WebGLRenderer,
    inputBuffer: WebGLRenderTarget,
    outputBuffer: WebGLRenderTarget | null,
  ): void {
    if (this.depthTexture === null) return

    if (this.target !== null) {
      this.focusDistance = this.camera.getWorldPosition(this.camPos).distanceTo(this.target)
    }

    const cu = this.cocMat.uniforms
    cu['depthBuffer']!.value = this.depthTexture
    cu['projectionMatrix']!.value = this.camera.projectionMatrix
    cu['projectionMatrixInverse']!.value = this.camera.projectionMatrixInverse
    cu['cameraNear']!.value = this.camera.near
    cu['cameraFar']!.value = this.camera.far
    cu['focusDistance']!.value = this.focusDistance
    cu['focusRange']!.value = this.focusRange
    this.blit.render(renderer, this.cocMat, this.cocTarget)

    // Medium Kawase blur on foreground CoC (4 taps: [0, 1, 1, 2], ends in cocBlurB).
    let src: WebGLRenderTarget = this.cocTarget
    let dst: WebGLRenderTarget = this.cocBlurA
    for (let i = 0; i < KAWASE_MEDIUM_KERNEL.length; i++) {
      const target = i === KAWASE_MEDIUM_KERNEL.length - 1 ? this.cocBlurB : dst
      this.kawaseMat.uniforms['inputBuffer']!.value = src.texture
      this.kawaseMat.uniforms['kernel']!.value = KAWASE_MEDIUM_KERNEL[i] ?? 0
      this.blit.render(renderer, this.kawaseMat, target)
      src = target
      dst = target === this.cocBlurA ? this.cocBlurB : this.cocBlurA
    }

    this.maskMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    this.maskMat.uniforms['maskTexture']!.value = this.cocTarget.texture
    this.maskMat.uniforms['strength']!.value = this.bokehScale
    this.blit.render(renderer, this.maskMat, this.maskedTarget)

    // Far bokeh (full resolution).
    this.bokehBaseMat.uniforms['inputBuffer']!.value = this.maskedTarget.texture
    this.bokehBaseMat.uniforms['cocBuffer']!.value = this.cocTarget.texture
    this.bokehBaseMat.uniforms['texelSize']!.value = this.texelFull
    this.bokehBaseMat.uniforms['scale']!.value = this.bokehScale
    this.bokehBaseMat.uniforms['foreground']!.value = 0
    this.blit.render(renderer, this.bokehBaseMat, this.farWorkTarget)

    this.bokehFillMat.uniforms['inputBuffer']!.value = this.farWorkTarget.texture
    this.bokehFillMat.uniforms['cocBuffer']!.value = this.cocTarget.texture
    this.bokehFillMat.uniforms['texelSize']!.value = this.texelFull
    this.bokehFillMat.uniforms['scale']!.value = this.bokehScale
    this.bokehFillMat.uniforms['foreground']!.value = 0
    this.blit.render(renderer, this.bokehFillMat, this.farTarget)

    // Near bokeh (scaled resolution).
    this.bokehBaseMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    this.bokehBaseMat.uniforms['cocBuffer']!.value = this.cocBlurB.texture
    this.bokehBaseMat.uniforms['texelSize']!.value = this.texelScaled
    this.bokehBaseMat.uniforms['foreground']!.value = 1
    this.blit.render(renderer, this.bokehBaseMat, this.workTarget)

    this.bokehFillMat.uniforms['inputBuffer']!.value = this.workTarget.texture
    this.bokehFillMat.uniforms['cocBuffer']!.value = this.cocBlurB.texture
    this.bokehFillMat.uniforms['texelSize']!.value = this.texelScaled
    this.bokehFillMat.uniforms['foreground']!.value = 1
    this.blit.render(renderer, this.bokehFillMat, this.nearTarget)

    this.combineMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    this.combineMat.uniforms['nearCoCBuffer']!.value = this.cocBlurB.texture
    this.combineMat.uniforms['farCoCBuffer']!.value = this.cocTarget.texture
    this.combineMat.uniforms['scale']!.value = this.bokehScale
    this.blit.render(renderer, this.combineMat, outputBuffer)
  }

  public dispose(): void {
    this.cocTarget.dispose()
    this.cocBlurA.dispose()
    this.cocBlurB.dispose()
    this.maskedTarget.dispose()
    this.farWorkTarget.dispose()
    this.farTarget.dispose()
    this.workTarget.dispose()
    this.nearTarget.dispose()
    this.cocMat.dispose()
    this.kawaseMat.dispose()
    this.maskMat.dispose()
    this.bokehBaseMat.dispose()
    this.bokehFillMat.dispose()
    this.combineMat.dispose()
  }
}
