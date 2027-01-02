import { RGFormat, UnsignedByteType, Vector3, type PerspectiveCamera, type Texture } from 'three'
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

/**
 * Single-pass sub-texel bokeh and combine. At `scale = 0.3` texels the blur disk
 * lies strictly within the immediate 3×3 neighborhood (a <= 0.127 texels).
 *
 * Far bokeh evaluates exact premultiplied `mask(q) * input(q)` via `texelFetch` on
 * the 3×3 neighborhood with the analytical quadrant-centroid disk weights so bright
 * in-focus pixels (`mask == 0`) can never bleed across depth discontinuities.
 * Near bokeh filters the unmasked foreground with 4 bilinear quadrant-centroid taps.
 */
const COMBINE_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
uniform lowp sampler2D nearCoCBuffer;
uniform lowp sampler2D farCoCBuffer;
uniform vec2 texelSize;
uniform vec2 resolution;
uniform float scale;
varying vec2 vUv;

const float QUAD_CENTROID = 0.42441318;

vec4 farPremul(ivec2 coord, ivec2 maxCoord) {
  ivec2 p = clamp(coord, ivec2(0), maxCoord);
  float m = min(texelFetch(farCoCBuffer, p, 0).g * scale, 1.0);
  return m * texelFetch(inputBuffer, p, 0);
}

void main() {
  vec4 inputColor = texture2D(inputBuffer, vUv);
  float cocFar = min(texture2D(farCoCBuffer, vUv).g * scale, 1.0);
  vec2 nearRaw = texture2D(nearCoCBuffer, vUv).rg * scale;
  float cocNear = min(nearRaw.x, 1.0);

  if (cocFar <= 0.0 && cocNear <= 0.0) {
    gl_FragColor = inputColor;
    return;
  }

  vec4 result = inputColor;
  if (cocFar > 0.0) {
    ivec2 maxCoord = ivec2(resolution) - 1;
    ivec2 center = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxCoord);
    float a = cocFar * QUAD_CENTROID;
    float w0 = (1.0 - a) * (1.0 - a);
    float w1 = 0.5 * a * (1.0 - a);
    float w2 = 0.25 * a * a;
    vec4 colorFar = (cocFar * inputColor) * w0
      + (
        farPremul(center + ivec2( 1,  0), maxCoord) +
        farPremul(center + ivec2(-1,  0), maxCoord) +
        farPremul(center + ivec2( 0,  1), maxCoord) +
        farPremul(center + ivec2( 0, -1), maxCoord)
      ) * w1
      + (
        farPremul(center + ivec2( 1,  1), maxCoord) +
        farPremul(center + ivec2(-1,  1), maxCoord) +
        farPremul(center + ivec2(-1, -1), maxCoord) +
        farPremul(center + ivec2( 1, -1), maxCoord)
      ) * w2;
    colorFar.a *= cocFar;
    result = inputColor * (1.0 - cocFar) + colorFar;
  }

  if (cocNear > 0.0) {
    float span = max(nearRaw.x, nearRaw.y);
    vec2 d = texelSize * (span * QUAD_CENTROID);
    vec4 colorNear = (
      texture2D(inputBuffer, vUv + vec2( d.x,  d.y)) +
      texture2D(inputBuffer, vUv + vec2(-d.x,  d.y)) +
      texture2D(inputBuffer, vUv + vec2(-d.x, -d.y)) +
      texture2D(inputBuffer, vUv + vec2( d.x, -d.y))
    ) * 0.25;
    result = mix(result, colorNear, cocNear);
  }

  gl_FragColor = result;
}
`

/** Centre of the machine, always in focus. */
const FOCUS = new Vector3(0, 0.05, 0.12)

/**
 * Depth of field: RG8 circle of confusion + medium Kawase blur of the foreground CoC
 * (cached while depth is stationary), followed by a single fused sub-texel bokeh/combine pass.
 */
export function createDepthOfFieldPass(compositor: Compositor, camera: PerspectiveCamera, depth: Texture | null): Pass {
  // CoC radii live in [0, 1] and are scaled to <= 0.3 texels; RG8 is lossless here and 4× smaller than RGBA16F.
  const cocOpts = { format: RGFormat, type: UnsignedByteType }
  const coc = compositor.target(0, cocOpts)
  const blurA = compositor.target(0, cocOpts)
  const blurB = compositor.target(0, cocOpts)

  const focusDistance = { value: 0 }
  const kernel = { value: 0 }
  const scale = { value: 0.3 }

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
  const combine = compositor.material(FULLSCREEN_VERT, COMBINE_FRAG, {
    nearCoCBuffer: { value: blurB.texture },
    farCoCBuffer: { value: coc.texture },
    scale,
  })

  const position = new Vector3()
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

      compositor.draw(combine, input, output)
    },
  }
}
