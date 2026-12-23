import type { IUniform, WebGLRenderTarget } from 'three'
import { FULLSCREEN_VERT, type Compositor, type Pass } from './Compositor'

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

/**
 * Mipmap-blur HDR bloom matching postprocessing's BloomEffect (13-tap Jimenez
 * downsample, 9-tap tent upsample, Screen blend onto the HDR buffer).
 */
export function createBloomPass(compositor: Compositor, levels: number): Pass {
  const down = Array.from({ length: levels }, (_, i) => compositor.target(i + 1))
  const up = down.slice(1).map((_, i) => compositor.target(i + 1))
  const supportBuffer: IUniform = { value: null }

  const luminance = compositor.material(FULLSCREEN_VERT, LUMINANCE_FRAG, {
    threshold: { value: 1.45 },
    smoothing: { value: 0.22 },
  })
  const downsample = compositor.material(DOWNSAMPLE_VERT, DOWNSAMPLE_FRAG, {})
  const upsample = compositor.material(UPSAMPLE_VERT, UPSAMPLE_FRAG, { supportBuffer, radius: { value: 0.72 } })
  const composite = compositor.material(FULLSCREEN_VERT, COMPOSITE_FRAG, {
    bloomMap: { value: up[0]!.texture },
    intensity: { value: 0.6 },
  })

  return {
    enabled: true,
    render(input, output) {
      compositor.draw(luminance, input, output)
      let last: WebGLRenderTarget = output
      for (const target of down) {
        compositor.draw(downsample, last, target)
        last = target
      }
      for (let i = up.length - 1; i >= 0; i--) {
        supportBuffer.value = down[i]!.texture
        compositor.draw(upsample, last, up[i]!)
        last = up[i]!
      }
      compositor.draw(composite, input, output)
    },
  }
}
