import {
  Color,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  NoBlending,
  NoColorSpace,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import type { FullscreenBlit, PipelinePass } from './fullscreen'
import { buildSmaaAreaData, buildSmaaSearchData } from './smaaTables'

export enum SMAAPreset {
  LOW = 0,
  MEDIUM = 1,
  HIGH = 2,
  ULTRA = 3,
}

const EDGE_VERT = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
varying vec2 vUv4;
varying vec2 vUv5;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vUv0 = vUv + texelSize * vec2(-1.0, 0.0);
  vUv1 = vUv + texelSize * vec2(0.0, -1.0);
  vUv2 = vUv + texelSize * vec2(1.0, 0.0);
  vUv3 = vUv + texelSize * vec2(0.0, 1.0);
  vUv4 = vUv + texelSize * vec2(-2.0, 0.0);
  vUv5 = vUv + texelSize * vec2(0.0, -2.0);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const EDGE_FRAG = /* glsl */ `
uniform sampler2D inputBuffer;
uniform float edgeThreshold;
varying vec2 vUv;
varying vec2 vUv0;
varying vec2 vUv1;
varying vec2 vUv2;
varying vec2 vUv3;
varying vec2 vUv4;
varying vec2 vUv5;
void main() {
  vec2 threshold = vec2(edgeThreshold);
  vec4 delta;
  vec3 c = texture2D(inputBuffer, vUv).rgb;
  vec3 t = abs(c - texture2D(inputBuffer, vUv0).rgb);
  delta.x = max(max(t.r, t.g), t.b);
  t = abs(c - texture2D(inputBuffer, vUv1).rgb);
  delta.y = max(max(t.r, t.g), t.b);
  vec2 edges = step(threshold, delta.xy);
  if (dot(edges, vec2(1.0)) == 0.0) { discard; }
  t = abs(c - texture2D(inputBuffer, vUv2).rgb);
  delta.z = max(max(t.r, t.g), t.b);
  t = abs(c - texture2D(inputBuffer, vUv3).rgb);
  delta.w = max(max(t.r, t.g), t.b);
  vec2 maxDelta = max(delta.xy, delta.zw);
  t = abs(c - texture2D(inputBuffer, vUv4).rgb);
  delta.z = max(max(t.r, t.g), t.b);
  t = abs(c - texture2D(inputBuffer, vUv5).rgb);
  delta.w = max(max(t.r, t.g), t.b);
  maxDelta = max(maxDelta.xy, delta.zw);
  float finalDelta = max(maxDelta.x, maxDelta.y);
  edges *= step(finalDelta, 2.0 * delta.xy);
  gl_FragColor = vec4(edges, 0.0, 1.0);
}
`

const WEIGHTS_VERT = /* glsl */ `
uniform vec2 texelSize;
uniform vec2 resolution;
varying vec2 vUv;
varying vec4 vOffset[3];
varying vec2 vPixCoord;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vPixCoord = vUv * resolution;
  vOffset[0] = vUv.xyxy + texelSize.xyxy * vec4(-0.25, -0.125, 1.25, -0.125);
  vOffset[1] = vUv.xyxy + texelSize.xyxy * vec4(-0.125, -0.25, -0.125, 1.25);
  vOffset[2] = vec4(vOffset[0].xz, vOffset[1].yw) + vec4(-2.0, 2.0, -2.0, 2.0) * texelSize.xxyy * MAX_SEARCH_STEPS_FLOAT;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const WEIGHTS_FRAG = /* glsl */ `
#define sampleLevelZeroOffset(t, coord, offset) texture2D(t, coord + offset * texelSize)
uniform sampler2D inputBuffer;
uniform sampler2D searchTexture;
uniform sampler2D areaTexture;
uniform vec2 texelSize;
uniform vec2 resolution;
varying vec2 vUv;
varying vec4 vOffset[3];
varying vec2 vPixCoord;
void movec(const in bvec2 c, inout vec2 variable, const in vec2 value) {
  if (c.x) variable.x = value.x;
  if (c.y) variable.y = value.y;
}
void movec(const in bvec4 c, inout vec4 variable, const in vec4 value) {
  movec(c.xy, variable.xy, value.xy);
  movec(c.zw, variable.zw, value.zw);
}
vec2 decodeDiagBilinearAccess(in vec2 e) {
  e.r = e.r * abs(5.0 * e.r - 5.0 * 0.75);
  return round(e);
}
vec4 decodeDiagBilinearAccess(in vec4 e) {
  e.rb = e.rb * abs(5.0 * e.rb - 5.0 * 0.75);
  return round(e);
}
vec2 searchDiag1(const in vec2 texCoord, const in vec2 dir, out vec2 e) {
  vec4 coord = vec4(texCoord, -1.0, 1.0);
  vec3 t = vec3(texelSize, 1.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(coord.z < float(MAX_SEARCH_STEPS_DIAG_INT - 1) && coord.w > 0.9)) break;
    coord.xyz = t * vec3(dir, 1.0) + coord.xyz;
    e = texture2D(inputBuffer, coord.xy).rg;
    coord.w = dot(e, vec2(0.5));
  }
  return coord.zw;
}
vec2 searchDiag2(const in vec2 texCoord, const in vec2 dir, out vec2 e) {
  vec4 coord = vec4(texCoord, -1.0, 1.0);
  coord.x += 0.25 * texelSize.x;
  vec3 t = vec3(texelSize, 1.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(coord.z < float(MAX_SEARCH_STEPS_DIAG_INT - 1) && coord.w > 0.9)) break;
    coord.xyz = t * vec3(dir, 1.0) + coord.xyz;
    e = texture2D(inputBuffer, coord.xy).rg;
    e = decodeDiagBilinearAccess(e);
    coord.w = dot(e, vec2(0.5));
  }
  return coord.zw;
}
vec2 areaDiag(const in vec2 dist, const in vec2 e, const in float offset) {
  vec2 texCoord = vec2(AREATEX_MAX_DISTANCE_DIAG) * e + dist;
  texCoord = AREATEX_PIXEL_SIZE * texCoord + 0.5 * AREATEX_PIXEL_SIZE;
  texCoord.x += 0.5;
  texCoord.y += AREATEX_SUBTEX_SIZE * offset;
  return texture2D(areaTexture, texCoord).rg;
}
vec2 calculateDiagWeights(const in vec2 texCoord, const in vec2 e, const in vec4 subsampleIndices) {
  vec2 weights = vec2(0.0);
  vec4 d;
  vec2 end;
  if (e.r > 0.0) {
    d.xz = searchDiag1(texCoord, vec2(-1.0, 1.0), end);
    d.x += float(end.y > 0.9);
  } else {
    d.xz = vec2(0.0);
  }
  d.yw = searchDiag1(texCoord, vec2(1.0, -1.0), end);
  if (d.x + d.y > 2.0) {
    vec4 coords = vec4(-d.x + 0.25, d.x, d.y, -d.y - 0.25) * texelSize.xyxy + texCoord.xyxy;
    vec4 c;
    c.xy = sampleLevelZeroOffset(inputBuffer, coords.xy, vec2(-1, 0)).rg;
    c.zw = sampleLevelZeroOffset(inputBuffer, coords.zw, vec2(1, 0)).rg;
    c.yxwz = decodeDiagBilinearAccess(c.xyzw);
    vec2 cc = vec2(2.0) * c.xz + c.yw;
    movec(bvec2(step(0.9, d.zw)), cc, vec2(0.0));
    weights += areaDiag(d.xy, cc, subsampleIndices.z);
  }
  d.xz = searchDiag2(texCoord, vec2(-1.0, -1.0), end);
  if (sampleLevelZeroOffset(inputBuffer, texCoord, vec2(1, 0)).r > 0.0) {
    d.yw = searchDiag2(texCoord, vec2(1.0), end);
    d.y += float(end.y > 0.9);
  } else {
    d.yw = vec2(0.0);
  }
  if (d.x + d.y > 2.0) {
    vec4 coords = vec4(-d.x, -d.x, d.y, d.y) * texelSize.xyxy + texCoord.xyxy;
    vec4 c;
    c.x = sampleLevelZeroOffset(inputBuffer, coords.xy, vec2(-1, 0)).g;
    c.y = sampleLevelZeroOffset(inputBuffer, coords.xy, vec2(0, -1)).r;
    c.zw = sampleLevelZeroOffset(inputBuffer, coords.zw, vec2(1, 0)).gr;
    vec2 cc = vec2(2.0) * c.xz + c.yw;
    movec(bvec2(step(0.9, d.zw)), cc, vec2(0.0));
    weights += areaDiag(d.xy, cc, subsampleIndices.w).gr;
  }
  return weights;
}
float searchLength(const in vec2 e, const in float offset) {
  vec2 scale = SEARCHTEX_SIZE * vec2(0.5, -1.0);
  vec2 bias = SEARCHTEX_SIZE * vec2(offset, 1.0);
  scale += vec2(-1.0, 1.0);
  bias += vec2(0.5, -0.5);
  scale *= 1.0 / SEARCHTEX_PACKED_SIZE;
  bias *= 1.0 / SEARCHTEX_PACKED_SIZE;
  return texture2D(searchTexture, scale * e + bias).r;
}
float searchXLeft(in vec2 texCoord, const in float end) {
  vec2 e = vec2(0.0, 1.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(texCoord.x > end && e.g > 0.8281 && e.r == 0.0)) break;
    e = texture2D(inputBuffer, texCoord).rg;
    texCoord = vec2(-2.0, 0.0) * texelSize + texCoord;
  }
  float offset = -(255.0 / 127.0) * searchLength(e, 0.0) + 3.25;
  return texelSize.x * offset + texCoord.x;
}
float searchXRight(vec2 texCoord, const in float end) {
  vec2 e = vec2(0.0, 1.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(texCoord.x < end && e.g > 0.8281 && e.r == 0.0)) break;
    e = texture2D(inputBuffer, texCoord).rg;
    texCoord = vec2(2.0, 0.0) * texelSize.xy + texCoord;
  }
  float offset = -(255.0 / 127.0) * searchLength(e, 0.5) + 3.25;
  return -texelSize.x * offset + texCoord.x;
}
float searchYUp(vec2 texCoord, const in float end) {
  vec2 e = vec2(1.0, 0.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(texCoord.y > end && e.r > 0.8281 && e.g == 0.0)) break;
    e = texture2D(inputBuffer, texCoord).rg;
    texCoord = -vec2(0.0, 2.0) * texelSize.xy + texCoord;
  }
  float offset = -(255.0 / 127.0) * searchLength(e.gr, 0.0) + 3.25;
  return texelSize.y * offset + texCoord.y;
}
float searchYDown(vec2 texCoord, const in float end) {
  vec2 e = vec2(1.0, 0.0);
  for (int i = 0; i < MAX_SEARCH_STEPS_INT; ++i) {
    if (!(texCoord.y < end && e.r > 0.8281 && e.g == 0.0)) break;
    e = texture2D(inputBuffer, texCoord).rg;
    texCoord = vec2(0.0, 2.0) * texelSize.xy + texCoord;
  }
  float offset = -(255.0 / 127.0) * searchLength(e.gr, 0.5) + 3.25;
  return -texelSize.y * offset + texCoord.y;
}
vec2 area(const in vec2 dist, const in float e1, const in float e2, const in float offset) {
  vec2 texCoord = vec2(AREATEX_MAX_DISTANCE) * round(4.0 * vec2(e1, e2)) + dist;
  texCoord = AREATEX_PIXEL_SIZE * texCoord + 0.5 * AREATEX_PIXEL_SIZE;
  texCoord.y = AREATEX_SUBTEX_SIZE * offset + texCoord.y;
  return texture2D(areaTexture, texCoord).rg;
}
void detectHorizontalCornerPattern(inout vec2 weights, const in vec4 texCoord, const in vec2 d) {
#if !defined(DISABLE_CORNER_DETECTION)
  vec2 leftRight = step(d.xy, d.yx);
  vec2 rounding = (1.0 - CORNER_ROUNDING_NORM) * leftRight;
  rounding /= leftRight.x + leftRight.y;
  vec2 factor = vec2(1.0);
  factor.x -= rounding.x * sampleLevelZeroOffset(inputBuffer, texCoord.xy, vec2(0, 1)).r;
  factor.x -= rounding.y * sampleLevelZeroOffset(inputBuffer, texCoord.zw, vec2(1, 1)).r;
  factor.y -= rounding.x * sampleLevelZeroOffset(inputBuffer, texCoord.xy, vec2(0, -2)).r;
  factor.y -= rounding.y * sampleLevelZeroOffset(inputBuffer, texCoord.zw, vec2(1, -2)).r;
  weights *= clamp(factor, 0.0, 1.0);
#endif
}
void detectVerticalCornerPattern(inout vec2 weights, const in vec4 texCoord, const in vec2 d) {
#if !defined(DISABLE_CORNER_DETECTION)
  vec2 leftRight = step(d.xy, d.yx);
  vec2 rounding = (1.0 - CORNER_ROUNDING_NORM) * leftRight;
  rounding /= leftRight.x + leftRight.y;
  vec2 factor = vec2(1.0);
  factor.x -= rounding.x * sampleLevelZeroOffset(inputBuffer, texCoord.xy, vec2(1, 0)).g;
  factor.x -= rounding.y * sampleLevelZeroOffset(inputBuffer, texCoord.zw, vec2(1, 1)).g;
  factor.y -= rounding.x * sampleLevelZeroOffset(inputBuffer, texCoord.xy, vec2(-2, 0)).g;
  factor.y -= rounding.y * sampleLevelZeroOffset(inputBuffer, texCoord.zw, vec2(-2, 1)).g;
  weights *= clamp(factor, 0.0, 1.0);
#endif
}
void main() {
  vec4 weights = vec4(0.0);
  vec4 subsampleIndices = vec4(0.0);
  vec2 e = texture2D(inputBuffer, vUv).rg;
  if (e.g > 0.0) {
#if !defined(DISABLE_DIAG_DETECTION)
    weights.rg = calculateDiagWeights(vUv, e, subsampleIndices);
    if (weights.r == -weights.g) {
#endif
      vec2 d;
      vec3 coords;
      coords.x = searchXLeft(vOffset[0].xy, vOffset[2].x);
      coords.y = vOffset[1].y;
      d.x = coords.x;
      float e1 = texture2D(inputBuffer, coords.xy).r;
      coords.z = searchXRight(vOffset[0].zw, vOffset[2].y);
      d.y = coords.z;
      d = round(resolution.xx * d - vPixCoord.xx);
      vec2 sqrtD = sqrt(abs(d));
      float e2 = sampleLevelZeroOffset(inputBuffer, coords.zy, vec2(1, 0)).r;
      weights.rg = area(sqrtD, e1, e2, subsampleIndices.y);
      coords.y = vUv.y;
      detectHorizontalCornerPattern(weights.rg, coords.xyzy, d);
#if !defined(DISABLE_DIAG_DETECTION)
    } else {
      e.r = 0.0;
    }
#endif
  }
  if (e.r > 0.0) {
    vec2 d;
    vec3 coords;
    coords.y = searchYUp(vOffset[1].xy, vOffset[2].z);
    coords.x = vOffset[0].x;
    d.x = coords.y;
    float e1 = texture2D(inputBuffer, coords.xy).g;
    coords.z = searchYDown(vOffset[1].zw, vOffset[2].w);
    d.y = coords.z;
    d = round(resolution.yy * d - vPixCoord.yy);
    vec2 sqrtD = sqrt(abs(d));
    float e2 = sampleLevelZeroOffset(inputBuffer, coords.xz, vec2(0, 1)).g;
    weights.ba = area(sqrtD, e1, e2, subsampleIndices.x);
    coords.x = vUv.x;
    detectVerticalCornerPattern(weights.ba, coords.xyxz, d);
  }
  gl_FragColor = weights;
}
`

const BLEND_VERT = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vOffset0;
varying vec2 vOffset1;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vOffset0 = vUv + texelSize * vec2(1.0, 0.0);
  vOffset1 = vUv + texelSize * vec2(0.0, 1.0);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const BLEND_FRAG = /* glsl */ `
uniform sampler2D inputBuffer;
uniform sampler2D weightMap;
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vOffset0;
varying vec2 vOffset1;
void movec(const in bvec2 c, inout vec2 variable, const in vec2 value) {
  if (c.x) variable.x = value.x;
  if (c.y) variable.y = value.y;
}
void movec(const in bvec4 c, inout vec4 variable, const in vec4 value) {
  movec(c.xy, variable.xy, value.xy);
  movec(c.zw, variable.zw, value.zw);
}
void main() {
  vec4 a;
  a.x = texture2D(weightMap, vOffset0).a;
  a.y = texture2D(weightMap, vOffset1).g;
  a.wz = texture2D(weightMap, vUv).rb;
  vec4 color = texture2D(inputBuffer, vUv);
  if (dot(a, vec4(1.0)) >= 1e-5) {
    bool h = max(a.x, a.z) > max(a.y, a.w);
    vec4 blendingOffset = vec4(0.0, a.y, 0.0, a.w);
    vec2 blendingWeight = a.yw;
    movec(bvec4(h), blendingOffset, vec4(a.x, 0.0, a.z, 0.0));
    movec(bvec2(h), blendingWeight, a.xz);
    blendingWeight /= dot(blendingWeight, vec2(1.0));
    vec4 blendingCoord = blendingOffset * vec4(texelSize, -texelSize) + vUv.xyxy;
    color = blendingWeight.x * texture2D(inputBuffer, blendingCoord.xy);
    color += blendingWeight.y * texture2D(inputBuffer, blendingCoord.zw);
  }
  gl_FragColor = color;
#ifdef ENCODE_OUTPUT
  #include <colorspace_fragment>
#endif
}
`

const FXAA_VERT = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vUvDown;
varying vec2 vUvUp;
varying vec2 vUvLeft;
varying vec2 vUvRight;
varying vec2 vUvDownLeft;
varying vec2 vUvUpRight;
varying vec2 vUvUpLeft;
varying vec2 vUvDownRight;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vUvDown = vUv + vec2(0.0, -1.0) * texelSize;
  vUvUp = vUv + vec2(0.0, 1.0) * texelSize;
  vUvRight = vUv + vec2(1.0, 0.0) * texelSize;
  vUvLeft = vUv + vec2(-1.0, 0.0) * texelSize;
  vUvDownLeft = vUv + vec2(-1.0, -1.0) * texelSize;
  vUvUpRight = vUv + vec2(1.0, 1.0) * texelSize;
  vUvUpLeft = vUv + vec2(-1.0, 1.0) * texelSize;
  vUvDownRight = vUv + vec2(1.0, -1.0) * texelSize;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const FXAA_FRAG = /* glsl */ `
#include <common>
#define EDGE_THRESHOLD_MIN 0.0312
#define EDGE_THRESHOLD_MAX 0.125
#define SUBPIXEL_QUALITY 0.75
#define SAMPLES 12
#define QUALITY(q) ((q) < 5 ? 1.0 : ((q) > 5 ? ((q) < 10 ? 2.0 : ((q) < 11 ? 4.0 : 8.0)) : 1.5))
uniform sampler2D inputBuffer;
uniform vec2 texelSize;
varying vec2 vUv;
varying vec2 vUvDown;
varying vec2 vUvUp;
varying vec2 vUvLeft;
varying vec2 vUvRight;
varying vec2 vUvDownLeft;
varying vec2 vUvUpRight;
varying vec2 vUvUpLeft;
varying vec2 vUvDownRight;
void main() {
  vec4 inputColor = texture2D(inputBuffer, vUv);
  float lumaCenter = luminance(inputColor.rgb);
  float lumaDown = luminance(texture2D(inputBuffer, vUvDown).rgb);
  float lumaUp = luminance(texture2D(inputBuffer, vUvUp).rgb);
  float lumaLeft = luminance(texture2D(inputBuffer, vUvLeft).rgb);
  float lumaRight = luminance(texture2D(inputBuffer, vUvRight).rgb);
  float lumaMin = min(lumaCenter, min(min(lumaDown, lumaUp), min(lumaLeft, lumaRight)));
  float lumaMax = max(lumaCenter, max(max(lumaDown, lumaUp), max(lumaLeft, lumaRight)));
  float lumaRange = lumaMax - lumaMin;
  if (lumaRange < max(EDGE_THRESHOLD_MIN, lumaMax * EDGE_THRESHOLD_MAX)) {
    gl_FragColor = inputColor;
#ifdef ENCODE_OUTPUT
    #include <colorspace_fragment>
#endif
    return;
  }
  float lumaDownLeft = luminance(texture2D(inputBuffer, vUvDownLeft).rgb);
  float lumaUpRight = luminance(texture2D(inputBuffer, vUvUpRight).rgb);
  float lumaUpLeft = luminance(texture2D(inputBuffer, vUvUpLeft).rgb);
  float lumaDownRight = luminance(texture2D(inputBuffer, vUvDownRight).rgb);
  float lumaDownUp = lumaDown + lumaUp;
  float lumaLeftRight = lumaLeft + lumaRight;
  float lumaLeftCorners = lumaDownLeft + lumaUpLeft;
  float lumaDownCorners = lumaDownLeft + lumaDownRight;
  float lumaRightCorners = lumaDownRight + lumaUpRight;
  float lumaUpCorners = lumaUpRight + lumaUpLeft;
  float edgeHorizontal = abs(-2.0 * lumaLeft + lumaLeftCorners) + abs(-2.0 * lumaCenter + lumaDownUp) * 2.0 + abs(-2.0 * lumaRight + lumaRightCorners);
  float edgeVertical = abs(-2.0 * lumaUp + lumaUpCorners) + abs(-2.0 * lumaCenter + lumaLeftRight) * 2.0 + abs(-2.0 * lumaDown + lumaDownCorners);
  bool isHorizontal = edgeHorizontal >= edgeVertical;
  float stepLength = isHorizontal ? texelSize.y : texelSize.x;
  float luma1 = isHorizontal ? lumaDown : lumaLeft;
  float luma2 = isHorizontal ? lumaUp : lumaRight;
  float gradient1 = abs(luma1 - lumaCenter);
  float gradient2 = abs(luma2 - lumaCenter);
  bool is1Steepest = gradient1 >= gradient2;
  float gradientScaled = 0.25 * max(gradient1, gradient2);
  float lumaLocalAverage = is1Steepest ? 0.5 * (luma1 + lumaCenter) : 0.5 * (luma2 + lumaCenter);
  if (is1Steepest) stepLength = -stepLength;
  vec2 currentUv = vUv;
  if (isHorizontal) currentUv.y += stepLength * 0.5;
  else currentUv.x += stepLength * 0.5;
  vec2 offset = isHorizontal ? vec2(texelSize.x, 0.0) : vec2(0.0, texelSize.y);
  vec2 uv1 = currentUv - offset * QUALITY(0);
  vec2 uv2 = currentUv + offset * QUALITY(0);
  float lumaEnd1 = luminance(texture2D(inputBuffer, uv1).rgb) - lumaLocalAverage;
  float lumaEnd2 = luminance(texture2D(inputBuffer, uv2).rgb) - lumaLocalAverage;
  bool reached1 = abs(lumaEnd1) >= gradientScaled;
  bool reached2 = abs(lumaEnd2) >= gradientScaled;
  bool reachedBoth = reached1 && reached2;
  if (!reached1) uv1 -= offset * QUALITY(1);
  if (!reached2) uv2 += offset * QUALITY(1);
  if (!reachedBoth) {
    for (int i = 2; i < SAMPLES; ++i) {
      if (!reached1) lumaEnd1 = luminance(texture2D(inputBuffer, uv1).rgb) - lumaLocalAverage;
      if (!reached2) lumaEnd2 = luminance(texture2D(inputBuffer, uv2).rgb) - lumaLocalAverage;
      reached1 = abs(lumaEnd1) >= gradientScaled;
      reached2 = abs(lumaEnd2) >= gradientScaled;
      reachedBoth = reached1 && reached2;
      if (!reached1) uv1 -= offset * QUALITY(i);
      if (!reached2) uv2 += offset * QUALITY(i);
      if (reachedBoth) break;
    }
  }
  float distance1 = isHorizontal ? (vUv.x - uv1.x) : (vUv.y - uv1.y);
  float distance2 = isHorizontal ? (uv2.x - vUv.x) : (uv2.y - vUv.y);
  bool isDirection1 = distance1 < distance2;
  float distanceFinal = min(distance1, distance2);
  float edgeThickness = distance1 + distance2;
  bool isLumaCenterSmaller = lumaCenter < lumaLocalAverage;
  bool correctVariation = isDirection1
    ? (lumaEnd1 < 0.0) != isLumaCenterSmaller
    : (lumaEnd2 < 0.0) != isLumaCenterSmaller;
  float pixelOffset = -distanceFinal / edgeThickness + 0.5;
  float finalOffset = correctVariation ? pixelOffset : 0.0;
  float lumaAverage = (1.0 / 12.0) * (2.0 * (lumaDownUp + lumaLeftRight) + lumaLeftCorners + lumaRightCorners);
  float subPixelOffset1 = clamp(abs(lumaAverage - lumaCenter) / lumaRange, 0.0, 1.0);
  float subPixelOffset2 = (-2.0 * subPixelOffset1 + 3.0) * subPixelOffset1 * subPixelOffset1;
  finalOffset = max(finalOffset, subPixelOffset2 * subPixelOffset2 * SUBPIXEL_QUALITY);
  vec2 finalUv = vUv;
  if (isHorizontal) finalUv.y += finalOffset * stepLength;
  else finalUv.x += finalOffset * stepLength;
  gl_FragColor = texture2D(inputBuffer, finalUv);
#ifdef ENCODE_OUTPUT
  #include <colorspace_fragment>
#endif
}
`

export interface SMAAHandle {
  readonly edgeDetectionMaterial: { edgeDetectionThreshold: number }
  applyPreset(preset: SMAAPreset): void
}

export interface FXAAHandle {
  readonly kind: 'fxaa'
}

interface PresetConfig {
  readonly threshold: number
  readonly searchSteps: number
  readonly diagSteps: number
  readonly cornerRounding: number
  readonly diag: boolean
  readonly corner: boolean
}

const PRESETS: Record<SMAAPreset, PresetConfig> = {
  [SMAAPreset.LOW]: { threshold: 0.15, searchSteps: 4, diagSteps: 0, cornerRounding: 0, diag: false, corner: false },
  [SMAAPreset.MEDIUM]: { threshold: 0.1, searchSteps: 8, diagSteps: 0, cornerRounding: 0, diag: false, corner: false },
  [SMAAPreset.HIGH]: { threshold: 0.1, searchSteps: 16, diagSteps: 8, cornerRounding: 25, diag: true, corner: true },
  [SMAAPreset.ULTRA]: { threshold: 0.05, searchSteps: 32, diagSteps: 16, cornerRounding: 25, diag: true, corner: true },
}

function makeLookupTexture(data: Uint8Array, width: number, height: number, linear: boolean, flipY: boolean): DataTexture {
  const tex = new DataTexture(data, width, height, RGBAFormat)
  tex.colorSpace = NoColorSpace
  tex.magFilter = linear ? LinearFilter : NearestFilter
  tex.minFilter = linear ? LinearFilter : NearestFilter
  tex.generateMipmaps = false
  tex.flipY = flipY
  tex.needsUpdate = true
  return tex
}

function buildWeightsDefines(cfg: PresetConfig): Record<string, string> {
  const defines: Record<string, string> = {
    MAX_SEARCH_STEPS_INT: String(cfg.searchSteps),
    MAX_SEARCH_STEPS_FLOAT: `${cfg.searchSteps}.0`,
    MAX_SEARCH_STEPS_DIAG_INT: String(cfg.diagSteps),
    MAX_SEARCH_STEPS_DIAG_FLOAT: `${cfg.diagSteps}.0`,
    CORNER_ROUNDING: String(cfg.cornerRounding),
    CORNER_ROUNDING_NORM: String(cfg.cornerRounding / 100),
    AREATEX_MAX_DISTANCE: '16.0',
    AREATEX_MAX_DISTANCE_DIAG: '20.0',
    AREATEX_PIXEL_SIZE: '(1.0 / vec2(160.0, 560.0))',
    AREATEX_SUBTEX_SIZE: '(1.0 / 7.0)',
    SEARCHTEX_SIZE: 'vec2(66.0, 33.0)',
    SEARCHTEX_PACKED_SIZE: 'vec2(64.0, 16.0)',
  }
  if (!cfg.diag) defines['DISABLE_DIAG_DETECTION'] = '1'
  if (!cfg.corner) defines['DISABLE_CORNER_DETECTION'] = '1'
  return defines
}

function makeAARenderTarget(): WebGLRenderTarget {
  return new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  })
}

/**
 * Lean SMAA 1x pass using procedurally generated lookup tables, with a
 * fail-safe shader probe that falls back to FXAA if SMAA fails to compile.
 */
export class AntialiasPass implements PipelinePass {
  public enabled = true
  public readonly isSmaa: boolean
  public readonly smaaHandle: SMAAHandle | null
  public readonly handle: SMAAHandle | FXAAHandle

  private readonly resolution = new Vector2(1, 1)
  private readonly texelSize = new Vector2(1, 1)
  private readonly savedClear = new Color()
  private edgeThreshold: number
  private currentPreset: SMAAPreset

  private edgeTarget: WebGLRenderTarget | null = null
  private weightsTarget: WebGLRenderTarget | null = null
  private areaTexture: DataTexture | null = null
  private searchTexture: DataTexture | null = null
  private edgeMat: ShaderMaterial | null = null
  private weightsMat: ShaderMaterial | null = null
  private blendMat: ShaderMaterial | null = null
  private fxaaMat: ShaderMaterial | null = null

  public constructor(
    renderer: WebGLRenderer,
    private readonly blit: FullscreenBlit,
    preset: SMAAPreset,
    edgeThreshold: number,
  ) {
    this.currentPreset = preset
    this.edgeThreshold = edgeThreshold

    const areaTex = makeLookupTexture(buildSmaaAreaData(), 160, 560, true, false)
    const searchTex = makeLookupTexture(buildSmaaSearchData(), 64, 16, false, true)
    const edgeMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        texelSize: { value: this.texelSize },
        edgeThreshold: { value: edgeThreshold },
      },
      vertexShader: EDGE_VERT,
      fragmentShader: EDGE_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })
    const weightsMat = new ShaderMaterial({
      defines: buildWeightsDefines(PRESETS[preset]),
      uniforms: {
        inputBuffer: { value: null },
        searchTexture: { value: searchTex },
        areaTexture: { value: areaTex },
        texelSize: { value: this.texelSize },
        resolution: { value: this.resolution },
      },
      vertexShader: WEIGHTS_VERT,
      fragmentShader: WEIGHTS_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })
    const blendMat = new ShaderMaterial({
      uniforms: {
        inputBuffer: { value: null },
        weightMap: { value: null },
        texelSize: { value: this.texelSize },
      },
      vertexShader: BLEND_VERT,
      fragmentShader: BLEND_FRAG,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })

    if (this.probe(renderer, edgeMat, weightsMat, blendMat)) {
      this.isSmaa = true
      this.areaTexture = areaTex
      this.searchTexture = searchTex
      this.edgeTarget = makeAARenderTarget()
      this.weightsTarget = makeAARenderTarget()
      this.edgeMat = edgeMat
      this.weightsMat = weightsMat
      this.blendMat = blendMat

      const self = this
      const smaaHandle: SMAAHandle = {
        edgeDetectionMaterial: {
          get edgeDetectionThreshold(): number {
            return self.edgeThreshold
          },
          set edgeDetectionThreshold(value: number) {
            self.edgeThreshold = value
            if (self.edgeMat !== null) self.edgeMat.uniforms['edgeThreshold']!.value = value
          },
        },
        applyPreset(next: SMAAPreset): void {
          self.applyPreset(next)
        },
      }
      this.smaaHandle = smaaHandle
      this.handle = smaaHandle
    } else {
      console.warn('[PostFX] SMAA incompatível com este renderer; usando FXAA.')
      areaTex.dispose()
      searchTex.dispose()
      edgeMat.dispose()
      weightsMat.dispose()
      blendMat.dispose()

      this.isSmaa = false
      this.smaaHandle = null
      this.fxaaMat = new ShaderMaterial({
        uniforms: {
          inputBuffer: { value: null },
          texelSize: { value: this.texelSize },
        },
        vertexShader: FXAA_VERT,
        fragmentShader: FXAA_FRAG,
        blending: NoBlending,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      })
      this.handle = { kind: 'fxaa' }
    }
  }

  private probe(
    renderer: WebGLRenderer,
    edgeMat: ShaderMaterial,
    weightsMat: ShaderMaterial,
    blendMat: ShaderMaterial,
  ): boolean {
    let shaderFailed = false
    const prevCheck = renderer.debug.checkShaderErrors
    const prevHandler = renderer.debug.onShaderError
    const prevTarget = renderer.getRenderTarget()
    const prevFace = renderer.getActiveCubeFace()
    const prevMip = renderer.getActiveMipmapLevel()
    const probeA = new WebGLRenderTarget(16, 16, { depthBuffer: false, stencilBuffer: false })
    const probeB = new WebGLRenderTarget(16, 16, { depthBuffer: false, stencilBuffer: false })
    const probeC = new WebGLRenderTarget(16, 16, { depthBuffer: false, stencilBuffer: false })
    try {
      renderer.debug.checkShaderErrors = true
      renderer.debug.onShaderError = (gl, program, vs, fs) => {
        shaderFailed = true
        prevHandler?.(gl, program, vs, fs)
      }
      this.resolution.set(16, 16)
      this.texelSize.set(1 / 16, 1 / 16)
      edgeMat.uniforms['inputBuffer']!.value = probeA.texture
      this.blit.render(renderer, edgeMat, probeB)
      weightsMat.uniforms['inputBuffer']!.value = probeB.texture
      this.blit.render(renderer, weightsMat, probeA)
      blendMat.uniforms['inputBuffer']!.value = probeB.texture
      blendMat.uniforms['weightMap']!.value = probeA.texture
      this.blit.render(renderer, blendMat, probeC)
      return !shaderFailed
    } catch {
      return false
    } finally {
      renderer.debug.checkShaderErrors = prevCheck
      renderer.debug.onShaderError = prevHandler
      renderer.setRenderTarget(prevTarget, prevFace, prevMip)
      probeA.dispose()
      probeB.dispose()
      probeC.dispose()
    }
  }

  public applyPreset(preset: SMAAPreset): void {
    if (!this.isSmaa || this.weightsMat === null) return
    const cfg = PRESETS[preset]
    this.edgeThreshold = cfg.threshold
    if (this.edgeMat !== null) this.edgeMat.uniforms['edgeThreshold']!.value = cfg.threshold
    if (preset === this.currentPreset) return
    this.currentPreset = preset
    this.weightsMat.defines = buildWeightsDefines(cfg)
    this.weightsMat.needsUpdate = true
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    this.resolution.set(w, h)
    this.texelSize.set(1 / w, 1 / h)
    this.edgeTarget?.setSize(w, h)
    this.weightsTarget?.setSize(w, h)
  }

  public render(
    renderer: WebGLRenderer,
    inputBuffer: WebGLRenderTarget,
    outputBuffer: WebGLRenderTarget | null,
  ): void {
    const encodeOutput = outputBuffer === null
    const setEncode = (mat: ShaderMaterial): void => {
      const has = mat.defines['ENCODE_OUTPUT'] !== undefined
      if (encodeOutput !== has) {
        if (encodeOutput) mat.defines['ENCODE_OUTPUT'] = '1'
        else delete mat.defines['ENCODE_OUTPUT']
        mat.needsUpdate = true
      }
    }
    if (!this.isSmaa) {
      const fxaa = this.fxaaMat!
      setEncode(fxaa)
      fxaa.uniforms['inputBuffer']!.value = inputBuffer.texture
      this.blit.render(renderer, fxaa, outputBuffer)
      return
    }
    const edgeTarget = this.edgeTarget!
    const weightsTarget = this.weightsTarget!
    const edgeMat = this.edgeMat!
    const weightsMat = this.weightsMat!
    const blendMat = this.blendMat!
    setEncode(blendMat)

    const prevTarget = renderer.getRenderTarget()
    renderer.getClearColor(this.savedClear)
    const savedAlpha = renderer.getClearAlpha()
    renderer.setClearColor(0x000000, 0)
    try {
      renderer.setRenderTarget(edgeTarget)
      renderer.clearColor()
      edgeMat.uniforms['inputBuffer']!.value = inputBuffer.texture
      this.blit.render(renderer, edgeMat, edgeTarget)

      renderer.setRenderTarget(weightsTarget)
      renderer.clearColor()
      weightsMat.uniforms['inputBuffer']!.value = edgeTarget.texture
      this.blit.render(renderer, weightsMat, weightsTarget)
    } finally {
      renderer.setClearColor(this.savedClear, savedAlpha)
      renderer.setRenderTarget(prevTarget)
    }

    blendMat.uniforms['inputBuffer']!.value = inputBuffer.texture
    blendMat.uniforms['weightMap']!.value = weightsTarget.texture
    this.blit.render(renderer, blendMat, outputBuffer)
  }

  public dispose(): void {
    this.edgeTarget?.dispose()
    this.weightsTarget?.dispose()
    this.areaTexture?.dispose()
    this.searchTexture?.dispose()
    this.edgeMat?.dispose()
    this.weightsMat?.dispose()
    this.blendMat?.dispose()
    this.fxaaMat?.dispose()
  }
}
