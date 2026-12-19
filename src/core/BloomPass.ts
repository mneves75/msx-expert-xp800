import {
  HalfFloatType,
  LinearFilter,
  NoBlending,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import type { FullscreenBlit, PipelinePass } from './fullscreen'

const LUMINANCE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const LUMINANCE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform float threshold;
uniform float smoothing;
varying vec2 vUv;
void main() {
  vec4 texel = texture2D(inputBuffer, vUv);
  float l = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
  float mask = smoothstep(threshold, threshold + smoothing, l);
  gl_FragColor = texel * mask;
}
`

const DOWNSAMPLE_VERT = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vUv00;
varying vec2 vUv01;
varying vec2 vUv02;
varying vec2 vUv03;
varying vec2 vUv04;
varying vec2 vUv05;
varying vec2 vUv06;
varying vec2 vUv07;
varying vec2 vUv08;
varying vec2 vUv09;
varying vec2 vUv10;
varying vec2 vUv11;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vUv00 = vUv + texelSize * vec2(-1.0, 1.0);
  vUv01 = vUv + texelSize * vec2(1.0, 1.0);
  vUv02 = vUv + texelSize * vec2(-1.0, -1.0);
  vUv03 = vUv + texelSize * vec2(1.0, -1.0);
  vUv04 = vUv + texelSize * vec2(-2.0, 2.0);
  vUv05 = vUv + texelSize * vec2(0.0, 2.0);
  vUv06 = vUv + texelSize * vec2(2.0, 2.0);
  vUv07 = vUv + texelSize * vec2(-2.0, 0.0);
  vUv08 = vUv + texelSize * vec2(2.0, 0.0);
  vUv09 = vUv + texelSize * vec2(-2.0, -2.0);
  vUv10 = vUv + texelSize * vec2(0.0, -2.0);
  vUv11 = vUv + texelSize * vec2(2.0, -2.0);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const DOWNSAMPLE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
#define WEIGHT_INNER 0.125
#define WEIGHT_OUTER 0.05556
varying vec2 vUv;
varying vec2 vUv00;
varying vec2 vUv01;
varying vec2 vUv02;
varying vec2 vUv03;
varying vec2 vUv04;
varying vec2 vUv05;
varying vec2 vUv06;
varying vec2 vUv07;
varying vec2 vUv08;
varying vec2 vUv09;
varying vec2 vUv10;
varying vec2 vUv11;
float clampToBorder(const in vec2 uv) {
  return float(uv.s >= 0.0 && uv.s <= 1.0 && uv.t >= 0.0 && uv.t <= 1.0);
}
void main() {
  vec4 c = vec4(0.0);
  vec4 w = WEIGHT_INNER * vec4(clampToBorder(vUv00), clampToBorder(vUv01), clampToBorder(vUv02), clampToBorder(vUv03));
  c += w.x * texture2D(inputBuffer, vUv00);
  c += w.y * texture2D(inputBuffer, vUv01);
  c += w.z * texture2D(inputBuffer, vUv02);
  c += w.w * texture2D(inputBuffer, vUv03);
  w = WEIGHT_OUTER * vec4(clampToBorder(vUv04), clampToBorder(vUv05), clampToBorder(vUv06), clampToBorder(vUv07));
  c += w.x * texture2D(inputBuffer, vUv04);
  c += w.y * texture2D(inputBuffer, vUv05);
  c += w.z * texture2D(inputBuffer, vUv06);
  c += w.w * texture2D(inputBuffer, vUv07);
  w = WEIGHT_OUTER * vec4(clampToBorder(vUv08), clampToBorder(vUv09), clampToBorder(vUv10), clampToBorder(vUv11));
  c += w.x * texture2D(inputBuffer, vUv08);
  c += w.y * texture2D(inputBuffer, vUv09);
  c += w.z * texture2D(inputBuffer, vUv10);
  c += w.w * texture2D(inputBuffer, vUv11);
  c += WEIGHT_OUTER * texture2D(inputBuffer, vUv);
  gl_FragColor = c;
}
`

const UPSAMPLE_VERT = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
varying vec2 vUv4;
varying vec2 vUv5;
varying vec2 vUv6;
varying vec2 vUv7;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vUv0 = vUv + texelSize * vec2(-1.0, 1.0);
  vUv1 = vUv + texelSize * vec2(0.0, 1.0);
  vUv2 = vUv + texelSize * vec2(1.0, 1.0);
  vUv3 = vUv + texelSize * vec2(-1.0, 0.0);
  vUv4 = vUv + texelSize * vec2(1.0, 0.0);
  vUv5 = vUv + texelSize * vec2(-1.0, -1.0);
  vUv6 = vUv + texelSize * vec2(0.0, -1.0);
  vUv7 = vUv + texelSize * vec2(1.0, -1.0);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const UPSAMPLE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform mediump sampler2D supportBuffer;
uniform float radius;
varying vec2 vUv;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
varying vec2 vUv4;
varying vec2 vUv5;
varying vec2 vUv6;
varying vec2 vUv7;
void main() {
  vec4 c = vec4(0.0);
  c += texture2D(inputBuffer, vUv0) * 0.0625;
  c += texture2D(inputBuffer, vUv1) * 0.125;
  c += texture2D(inputBuffer, vUv2) * 0.0625;
  c += texture2D(inputBuffer, vUv3) * 0.125;
  c += texture2D(inputBuffer, vUv) * 0.25;
  c += texture2D(inputBuffer, vUv4) * 0.125;
  c += texture2D(inputBuffer, vUv5) * 0.0625;
  c += texture2D(inputBuffer, vUv6) * 0.125;
  c += texture2D(inputBuffer, vUv7) * 0.0625;
  vec4 baseColor = texture2D(supportBuffer, vUv);
  gl_FragColor = mix(baseColor, c, radius);
}
`

const COMPOSITE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform mediump sampler2D bloomMap;
uniform float intensity;
varying vec2 vUv;
void main() {
  vec4 dst = texture2D(inputBuffer, vUv);
  vec4 src = texture2D(bloomMap, vUv) * intensity;
  vec3 c = dst.rgb + src.rgb - min(dst.rgb * src.rgb, vec3(1.0));
  gl_FragColor = vec4(c, max(dst.a, src.a));
}
`

function makeMipTarget(): WebGLRenderTarget {
  return new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  })
}

export interface BloomHandle {
  readonly mipmapBlurPass: { levels: number; radius: number }
  intensity: number
  luminanceThreshold: number
  luminanceSmoothing: number
}

/**
 * Mipmap-blur HDR bloom matching postprocessing's BloomEffect (13-tap Jimenez
 * downsample, 9-tap tent upsample, Screen blend onto the HDR buffer).
 */
export class BloomPass implements PipelinePass {
  public enabled = true
  public intensity: number
  public luminanceThreshold: number
  public luminanceSmoothing: number
  public radius: number

  private levelCount: number
  private width = 1
  private height = 1
  private readonly lumTarget = makeMipTarget()
  private downMips: WebGLRenderTarget[] = []
  private upMips: WebGLRenderTarget[] = []

  private readonly lumMat: ShaderMaterial
  private readonly downMat: ShaderMaterial
  private readonly upMat: ShaderMaterial
  private readonly compositeMat: ShaderMaterial
  private readonly downTexel = new Vector2(1, 1)
  private readonly upTexel = new Vector2(1, 1)

  public readonly handle: BloomHandle

  public constructor(
    private readonly blit: FullscreenBlit,
    opts: {
      luminanceThreshold: number
      luminanceSmoothing: number
      intensity: number
      radius: number
      levels: number
    },
  ) {
    this.luminanceThreshold = opts.luminanceThreshold
    this.luminanceSmoothing = opts.luminanceSmoothing
    this.intensity = opts.intensity
    this.radius = opts.radius
    this.levelCount = opts.levels

    this.lumMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        threshold: { value: opts.luminanceThreshold },
        smoothing: { value: opts.luminanceSmoothing },
      },
      vertexShader: LUMINANCE_VERT,
      fragmentShader: LUMINANCE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.downMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        texelSize: { value: this.downTexel },
      },
      vertexShader: DOWNSAMPLE_VERT,
      fragmentShader: DOWNSAMPLE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.upMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        supportBuffer: { value: null },
        texelSize: { value: this.upTexel },
        radius: { value: opts.radius },
      },
      vertexShader: UPSAMPLE_VERT,
      fragmentShader: UPSAMPLE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.compositeMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        bloomMap: { value: null },
        intensity: { value: opts.intensity },
      },
      vertexShader: LUMINANCE_VERT,
      fragmentShader: COMPOSITE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    this.rebuildMips()

    const self = this
    this.handle = {
      mipmapBlurPass: {
        get levels(): number {
          return self.levelCount
        },
        set levels(value: number) {
          self.setLevels(value)
        },
        get radius(): number {
          return self.radius
        },
        set radius(value: number) {
          self.radius = value
        },
      },
      get intensity(): number {
        return self.intensity
      },
      set intensity(value: number) {
        self.intensity = value
      },
      get luminanceThreshold(): number {
        return self.luminanceThreshold
      },
      set luminanceThreshold(value: number) {
        self.luminanceThreshold = value
      },
      get luminanceSmoothing(): number {
        return self.luminanceSmoothing
      },
      set luminanceSmoothing(value: number) {
        self.luminanceSmoothing = value
      },
    }
  }

  public setLevels(levels: number): void {
    const next = Math.max(2, Math.floor(levels))
    if (next === this.levelCount) return
    this.levelCount = next
    this.rebuildMips()
  }

  private disposeMips(): void {
    for (const t of this.downMips) t.dispose()
    for (const t of this.upMips) t.dispose()
    this.downMips = []
    this.upMips = []
  }

  private rebuildMips(): void {
    this.disposeMips()
    for (let i = 0; i < this.levelCount; i++) {
      this.downMips.push(makeMipTarget())
    }
    for (let i = 0; i < Math.max(1, this.levelCount - 1); i++) {
      this.upMips.push(makeMipTarget())
    }
    this.resizeMips()
  }

  public setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width))
    this.height = Math.max(1, Math.floor(height))
    this.resizeMips()
  }

  private resizeMips(): void {
    this.lumTarget.setSize(this.width, this.height)
    let w = this.width
    let h = this.height
    for (let i = 0; i < this.downMips.length; i++) {
      w = Math.max(1, w >> 1)
      h = Math.max(1, h >> 1)
      this.downMips[i]!.setSize(w, h)
      const up = this.upMips[i]
      if (up !== undefined) up.setSize(w, h)
    }
  }

  public render(
    renderer: WebGLRenderer,
    inputBuffer: WebGLRenderTarget,
    outputBuffer: WebGLRenderTarget | null,
  ): void {
    this.lumMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    this.lumMat.uniforms['threshold']!.value = this.luminanceThreshold
    this.lumMat.uniforms['smoothing']!.value = this.luminanceSmoothing
    this.blit.render(renderer, this.lumMat, this.lumTarget)

    let prev: WebGLRenderTarget = this.lumTarget
    for (let i = 0; i < this.downMips.length; i++) {
      const target = this.downMips[i]!
      this.downTexel.set(1 / prev.width, 1 / prev.height)
      this.downMat.uniforms['inputBuffer']!.value = prev.texture
      this.blit.render(renderer, this.downMat, target)
      prev = target
    }

    this.upMat.uniforms['radius']!.value = this.radius
    for (let i = this.upMips.length - 1; i >= 0; i--) {
      const target = this.upMips[i]!
      const support = this.downMips[i]!
      this.upTexel.set(1 / prev.width, 1 / prev.height)
      this.upMat.uniforms['inputBuffer']!.value = prev.texture
      this.upMat.uniforms['supportBuffer']!.value = support.texture
      this.blit.render(renderer, this.upMat, target)
      prev = target
    }

    this.compositeMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    this.compositeMat.uniforms['bloomMap']!.value = prev.texture
    this.compositeMat.uniforms['intensity']!.value = this.intensity
    this.blit.render(renderer, this.compositeMat, outputBuffer)
  }

  public dispose(): void {
    this.lumTarget.dispose()
    this.disposeMips()
    this.lumMat.dispose()
    this.downMat.dispose()
    this.upMat.dispose()
    this.compositeMat.dispose()
  }
}
