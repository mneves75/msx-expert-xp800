import { RGFormat, Vector3, type IUniform, type PerspectiveCamera, type Texture, type WebGLRenderTarget } from 'three'
import { FULLSCREEN_VERT, type Compositor, type Pass } from './Compositor'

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
uniform vec2 texelSize;
uniform float kernel;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
void main() {
  vec2 uv = position.xy * 0.5 + 0.5;
  vec2 dUv = texelSize * (kernel + 0.5);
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
uniform mediump sampler2D cocBuffer;
uniform float scale;
varying vec2 vUv;
void main() {
  float mask = clamp(texture2D(cocBuffer, vUv).g * scale, 0.0, 1.0);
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

/** Centre of the machine, always in focus. */
const FOCUS = new Vector3(0, 0.05, 0.12)

/** A golden-angle spiral of 80 taps, two per vector. Every fifth goes to the fill pass. */
function bokehKernels(): { base: number[]; fill: number[] } {
  const base: number[] = []
  const fill: number[] = []
  for (let i = 0; i < 80; i++) {
    const theta = i * 2.39996323
    const r = Math.sqrt(i) / Math.sqrt(80)
    const kernel = i % 5 === 0 ? fill : base
    kernel.push(r * Math.cos(theta), r * Math.sin(theta))
  }
  return { base, fill }
}

/**
 * Depth of field matching postprocessing's DepthOfFieldEffect: circle of confusion, medium
 * Kawase blur of the foreground's, masked far bokeh, near bokeh, combine.
 */
export function createDepthOfFieldPass(compositor: Compositor, camera: PerspectiveCamera, depth: Texture | null): Pass {
  // Only the near and far radii survive. blurA also carries full colour during bokeh.
  const coc = compositor.target(0, { format: RGFormat })
  const blurA = compositor.target()
  const blurB = compositor.target(0, { format: RGFormat })
  const far = compositor.target()
  const near = compositor.target()

  const kernels = bokehKernels()
  const focusDistance = { value: 0 }
  const kernel = { value: 0 }
  const scale = { value: 0.3 }
  const cocBuffer: IUniform = { value: null }
  const foreground = { value: 0 }

  const circleOfConfusion = compositor.material(FULLSCREEN_VERT, COC_FRAG, {
    depthBuffer: { value: depth },
    projectionMatrix: { value: camera.projectionMatrix },
    projectionMatrixInverse: { value: camera.projectionMatrixInverse },
    cameraNear: { value: camera.near },
    cameraFar: { value: camera.far },
    focusDistance,
    focusRange: { value: 0.9 },
  })
  const kawase = compositor.material(KAWASE_VERT, KAWASE_FRAG, { kernel })
  const mask = compositor.material(FULLSCREEN_VERT, MASK_FRAG, { cocBuffer, scale })
  const bokehBase = compositor.material(FULLSCREEN_VERT, BOKEH_BASE_FRAG, {
    cocBuffer,
    kernel64: { value: kernels.base },
    scale,
    foreground,
  })
  const bokehFill = compositor.material(FULLSCREEN_VERT, BOKEH_FILL_FRAG, {
    cocBuffer,
    kernel16: { value: kernels.fill },
    scale,
    foreground,
  })
  const combine = compositor.material(FULLSCREEN_VERT, COMBINE_FRAG, {
    nearColorBuffer: { value: near.texture },
    farColorBuffer: { value: far.texture },
    nearCoCBuffer: { value: blurB.texture },
    farCoCBuffer: { value: coc.texture },
    scale,
  })

  const position = new Vector3()
  const bokeh = (source: WebGLRenderTarget, result: WebGLRenderTarget): void => {
    // Nothing reads blurA any more.
    compositor.draw(bokehBase, source, blurA)
    compositor.draw(bokehFill, blurA, result)
  }

  let cachedDepth: number | undefined
  return {
    enabled: true,
    render(input, output, depthRevision) {
      if (depthRevision === undefined || depthRevision !== cachedDepth) {
        focusDistance.value = camera.getWorldPosition(position).distanceTo(FOCUS)
        compositor.draw(circleOfConfusion, input, coc)
        for (const [from, to, size] of [[coc, blurA, 0], [blurA, blurB, 1], [blurB, blurA, 1], [blurA, blurB, 2]] as const) {
          kernel.value = size
          compositor.draw(kawase, from, to)
        }
        cachedDepth = depthRevision
      }

      cocBuffer.value = coc.texture
      foreground.value = 0
      compositor.draw(mask, input, output)
      bokeh(output, far)

      cocBuffer.value = blurB.texture
      foreground.value = 1
      bokeh(input, near)

      compositor.draw(combine, input, output)
    },
  }
}
