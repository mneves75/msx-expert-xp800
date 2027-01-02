import { LinearFilter, LinearMipmapLinearFilter, NearestFilter, Vector3, type Texture, type WebGLRenderer } from 'three'
import { Compositor, FULLSCREEN_VERT } from '../core/Compositor'
import { clamp } from '../core/util'
import type { ScreenSource } from './ScreenSource'

/**
 * The tube's electronics (SPEC §5): turns the emulator's picture into the light its phosphor
 * gives off. Three passes, separating signal-resolution work from display-resolution output:
 *
 *  1. **Phosphor**, at the signal's own size (272×240): the last picture fades under the new one.
 *  2. **Signal prepass** (MRT at 272×240): exact 10-tap composite chroma + dot-crawl jump + luma
 *     and 32-tap internal glass halation, computed on 27× fewer pixels with compile-time kernels.
 *  3. **Tube**, at up to 1536×1152: deflection, sub-pixel luma softening, dot-crawl phase, vignette,
 *     signal noise and warm-up in 3 texture fetches.
 *
 * The scanlines and the phosphor's stripes are not here. `CrtMonitor` draws them in screen space,
 * where they keep their physical pitch at any distance. The result goes above 1, so that the
 * scene's bloom can pick it up.
 */

/** The strips of phosphor the beam excites fade at their own rates: green lasts, blue goes first. */
const PERSISTENCE: readonly [number, number, number] = [0.62 * 0.024, 1 * 0.024, 0.45 * 0.024]

const MAX_WIDTH = 1536
/** Twice an MSX1 signal, below which its pixels would start to merge. */
const MIN_WIDTH = 544

/** `max`, not `mix`: phosphor decays, it does not average. What stands still stays sharp. */
const PHOSPHOR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D inputBuffer;
uniform sampler2D source;
uniform vec3 decay;
void main() {
  gl_FragColor = vec4( max( texture2D( source, vUv ).rgb, texture2D( inputBuffer, vUv ).rgb * decay ), 1.0 );
}
`

/**
 * Signal-resolution MRT prepass (272×240):
 *  - location 0 (`LinearFilter`): near + wide internal glass halation glow.
 *  - location 1 (`NearestFilter`): `(yiq.y, yiq.z, jump * 0.056, yiq.x)`.
 */
const SIGNAL_PREPASS_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D inputBuffer;
uniform vec2 texelSize;
layout(location = 1) out vec4 outComposite;

// NTSC sends luma with a wide band and colour with a narrow one (SMPTE 170M).
vec2 rgbToIq( vec3 c ) {
  return vec2(
    dot( c, vec3( 0.5959, -0.2746, -0.3213 ) ),
    dot( c, vec3( 0.2115, -0.5227, 0.3112 ) )
  );
}

void main() {
  vec3 c0 = texture2D( inputBuffer, vUv ).rgb;
  float y0 = dot( c0, vec3( 0.299, 0.587, 0.114 ) );
  vec2 iq0 = rgbToIq( c0 );

  // Normalized composite chroma Gaussian weights for i = -6..3 (shifted +1.4 px, exp(-o^2/9)).
  float tx = texelSize.x;
  vec2 chroma =
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 6.0 * tx, vUv.y ) ).rgb ) * 0.0182343 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 5.0 * tx, vUv.y ) ).rgb ) * 0.0453503 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 4.0 * tx, vUv.y ) ).rgb ) * 0.0903152 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 3.0 * tx, vUv.y ) ).rgb ) * 0.1440230 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 2.0 * tx, vUv.y ) ).rgb ) * 0.1839046 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x - 1.0 * tx, vUv.y ) ).rgb ) * 0.1880371 +
    iq0 * 0.1539518 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x + 1.0 * tx, vUv.y ) ).rgb ) * 0.1009290 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x + 2.0 * tx, vUv.y ) ).rgb ) * 0.0529831 +
    rgbToIq( texture2D( inputBuffer, vec2( vUv.x + 3.0 * tx, vUv.y ) ).rgb ) * 0.0222715;
  vec2 iq = mix( iq0, chroma, 0.55 );

  // Dot crawl amplitude where brightness jumps horizontally.
  float gRight = texture2D( inputBuffer, vec2( vUv.x + tx, vUv.y ) ).g;
  float gLeft = texture2D( inputBuffer, vec2( vUv.x - tx, vUv.y ) ).g;
  float jump = abs( gRight - gLeft ) * ( 0.35 * 0.16 );

  // Light that spreads inside the glass, at two scales (8 rays at (i + 0.5) * pi/4).
  vec3 near = vec3( 0.0 );
  vec3 wide = vec3( 0.0 );
  const vec2 RAYS[8] = vec2[8](
    vec2( 0.9238795,  0.3826834),
    vec2( 0.3826834,  0.9238795),
    vec2(-0.3826834,  0.9238795),
    vec2(-0.9238795,  0.3826834),
    vec2(-0.9238795, -0.3826834),
    vec2(-0.3826834, -0.9238795),
    vec2( 0.3826834, -0.9238795),
    vec2( 0.9238795, -0.3826834)
  );
  const vec2 WIDE_RAYS[8] = vec2[8](
    vec2( 0.7071055,  0.7071080),
    vec2(-0.0000018,  1.0000000),
    vec2(-0.7071080,  0.7071055),
    vec2(-1.0000000, -0.0000018),
    vec2(-0.7071055, -0.7071080),
    vec2( 0.0000018, -1.0000000),
    vec2( 0.7071080, -0.7071055),
    vec2( 1.0000000,  0.0000018)
  );
  for ( int i = 0; i < 8; i ++ ) {
    vec2 ray = RAYS[ i ] * texelSize;
    near += texture2D( inputBuffer, vUv + ray * vec2( 3.1, 1.7 ) ).rgb * 0.62;
    near += texture2D( inputBuffer, vUv + ray * vec2( 7.75, 4.25 ) ).rgb * 0.38;
    wide += texture2D( inputBuffer, vUv + WIDE_RAYS[ i ] * texelSize * 13.0 ).rgb;
    wide += texture2D( inputBuffer, vUv + ray * 30.0 ).rgb;
  }
  near *= 0.125;
  wide *= 0.0625;
  vec3 glow = near * vec3( 1.0, 0.95, 0.88 ) * dot( near, vec3( 0.299, 0.587, 0.114 ) ) * ( 0.62 * 0.95 )
    + wide * vec3( 0.86, 0.92, 1.0 ) * ( 0.62 * 0.04 );

  gl_FragColor = vec4( glow, 1.0 );
  outComposite = vec4( iq, jump, y0 );
}
`

const TUBE_FRAG = /* glsl */ `
varying vec2 vUv;
/** Attachment 0 (LinearFilter): halation glow. */
uniform sampler2D inputBuffer;
/** Attachment 1 (NearestFilter): (yiq.y, yiq.z, dot-crawl jump, luma). */
uniform sampler2D compositeBuffer;
/** One pixel of the signal, and how many there are. */
uniform vec2 texelSize;
uniform vec2 resolution;
uniform float time;
uniform float frame;
uniform float warmth;

const float TAU = 6.28318530718;
const float ASPECT = 1.3333333;

vec3 yiqToRgb( vec3 c ) {
  return vec3(
    c.x + 0.956 * c.y + 0.619 * c.z,
    c.x - 0.272 * c.y - 0.647 * c.z,
    c.x - 1.106 * c.y + 1.703 * c.z
  );
}

/**
 * What the deflection yoke leaves uncorrected, not the curve of the glass: that is in the mesh.
 * Measured in units of the face, so that it bulges evenly, and level at the middle of the right
 * edge, so that it does not eat the first column of characters.
 */
vec2 deflect( vec2 uv ) {
  const float k = 0.046;
  vec2 p = ( uv - 0.5 ) * vec2( ASPECT, 1.0 );
  float r2 = dot( p, p );
  float ref = 0.25 * ASPECT * ASPECT;
  float f = ( 1.0 + k * ( r2 + 0.32 * r2 * r2 ) ) / ( 1.0 + k * ( ref + 0.32 * ref * ref ) );
  return 0.5 + p * f / vec2( ASPECT, 1.0 );
}

void main() {
  vec2 uv = deflect( vUv );

  // The picture opens from a band across the middle, trembling while the high voltage settles.
  float open = smoothstep( 0.0, 0.42, warmth );
  uv.y = 0.5 + ( uv.y - 0.5 ) / mix( 0.045, 1.0, open );
  uv.x += sin( time * 41.0 + uv.y * 27.0 ) * ( 1.0 - smoothstep( 0.25, 0.85, warmth ) ) * 0.0022;
  if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) {
    gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 );
    return;
  }

  vec4 comp = texture2D( compositeBuffer, uv );
  // 3.58 MHz cannot carry a perfect step: mix 28% with the half-texel average (= 14% neighbor).
  float side = fract( uv.x * resolution.x ) < 0.5 ? -texelSize.x : texelSize.x;
  float lumaNeighbor = texture2D( compositeBuffer, vec2( uv.x + side, uv.y ) ).a;
  vec3 yiq = vec3( mix( comp.a, lumaNeighbor, 0.14 ), comp.rg );
  float phase = TAU * ( uv.x * resolution.x * 0.5 + floor( uv.y * resolution.y ) * 0.5 + frame * 0.5 );
  yiq.yz += sin( phase + vec2( 0.0, 1.5707963 ) ) * comp.b;
  vec3 colour = max( yiqToRgb( yiq ), 0.0 ) + texture2D( inputBuffer, uv ).rgb;

  // The beam loses strength towards the corners.
  vec2 fromCentre = vUv - 0.5;
  float r2 = dot( fromCentre, fromCentre );
  colour *= 1.0 - 0.06 * r2 * ( 1.1 + 0.9 * r2 );

  // Noise of the signal. The phosphor's grain is in the screen's material.
  float noise = fract( sin( dot( gl_FragCoord.xy + time * 60.0, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  colour *= 1.0 + ( noise - 0.5 ) * 0.01;

  // The brightness rises fast, overshoots a little and starts out blue.
  float gain = pow( warmth, 0.75 );
  colour *= gain * ( 1.0 + 0.22 * exp( -pow( ( warmth - 0.55 ) * 4.5, 2.0 ) ) );
  colour *= mix( vec3( 0.72, 0.82, 1.15 ), vec3( 1.0 ), smoothstep( 0.1, 0.8, warmth ) );
  // The bright line of the moment the picture opens.
  colour += vec3( 0.35, 0.36, 0.42 ) * ( 1.0 - open ) * gain * exp( -pow( ( vUv.y - 0.5 ) * 46.0, 2.0 ) );

  gl_FragColor = vec4( colour, 1.0 );
}
`

export class CrtProcessor {
  private readonly compositor
  private readonly uniforms = {
    source: { value: null as ScreenSource['texture'] | null },
    compositeBuffer: { value: null as Texture | null },
    decay: { value: new Vector3() },
    time: { value: 0 },
    frame: { value: 0 },
    warmth: { value: 0 },
  }
  private readonly phosphorPass
  private readonly prepassPass
  private readonly tubePass
  private front
  private back
  private readonly prepass
  private readonly tube
  private lastSource: ScreenSource['texture'] | null = null
  private lastSourceVersion = -1
  private lastWarmth = -1
  private contentVersion = 0
  private phosphorTail = 0

  constructor(renderer: WebGLRenderer) {
    const compositor = new Compositor(renderer)
    this.compositor = compositor
    this.phosphorPass = compositor.material(FULLSCREEN_VERT, PHOSPHOR_FRAG, this.uniforms)
    this.prepassPass = compositor.material(FULLSCREEN_VERT, SIGNAL_PREPASS_FRAG, {})
    this.tubePass = compositor.material(FULLSCREEN_VERT, TUBE_FRAG, this.uniforms)
    this.front = compositor.target()
    this.back = compositor.target()
    this.prepass = compositor.target(0, { count: 2 })
    this.prepass.textures[0]!.minFilter = this.prepass.textures[0]!.magFilter = LinearFilter
    this.prepass.textures[1]!.minFilter = this.prepass.textures[1]!.magFilter = NearestFilter
    this.uniforms.compositeBuffer.value = this.prepass.textures[1]!
    // The scene shows the tube smaller than this. Without mipmaps its lines would beat against
    // the visitor's pixels.
    this.tube = compositor.target(0, { minFilter: LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8 })
    this.tube.texture.name = 'crt-tubo'
  }

  /** The light of the tube. The same texture for life, so the monitor takes it once. */
  get texture() {
    return this.tube.texture
  }

  /** Follows the width of the canvas. Whether the tube lost its picture, and needs {@link render}. */
  resize(canvasWidth: number): boolean {
    const width = clamp(canvasWidth, MIN_WIDTH, MAX_WIDTH)
    if (width === this.tube.width) return false
    this.tube.setSize(width, Math.round(width * 0.75))
    return true
  }

  /** @param warmth 0 with the tube cold, 1 once the picture is steady. */
  render(source: ScreenSource, dt: number, warmth: number): void {
    const { uniforms, front, back, prepass, tube } = this
    front.setSize(source.width, source.height)
    back.setSize(source.width, source.height)
    prepass.setSize(source.width, source.height)
    // For the monitor, which draws one scanline a line and casts the picture's light on the desk.
    // `crtContentVersion` tracks meaningful image/warmth changes (plus phosphor decay tail) so the
    // desk mirror does not re-render the full scene at 30 Hz while BASIC sits still between cursor blinks.
    if (
      source.texture !== this.lastSource ||
      source.texture.version !== this.lastSourceVersion ||
      Math.abs(warmth - this.lastWarmth) > 1e-4
    ) {
      this.lastSource = source.texture
      this.lastSourceVersion = source.texture.version
      this.lastWarmth = warmth
      this.phosphorTail = 12
    }
    if (this.phosphorTail > 0) {
      this.phosphorTail--
      this.contentVersion++
    }
    const meta = tube.texture.userData as {
      crtSourceHeight?: number
      crtFrameAverage?: ScreenSource['frameAverage']
      crtContentVersion?: number
    }
    meta.crtSourceHeight = source.height
    meta.crtFrameAverage = source.frameAverage
    meta.crtContentVersion = this.contentVersion

    uniforms.source.value = source.texture
    uniforms.decay.value.set(
      Math.exp(-dt / PERSISTENCE[0]),
      Math.exp(-dt / PERSISTENCE[1]),
      Math.exp(-dt / PERSISTENCE[2]),
    )
    uniforms.time.value += dt
    uniforms.frame.value = 1 - uniforms.frame.value
    uniforms.warmth.value = warmth
    this.compositor.draw(this.phosphorPass, back, front)
    this.compositor.draw(this.prepassPass, front, prepass)
    this.compositor.draw(this.tubePass, prepass, tube)
    this.front = back
    this.back = front
  }
}
