import { LinearMipmapLinearFilter, Vector3, type WebGLRenderer } from 'three'
import { Compositor, FULLSCREEN_VERT } from '../core/Compositor'
import { clamp } from '../core/util'
import type { ScreenSource } from './ScreenSource'

/**
 * The tube's electronics (SPEC §5): turns the emulator's picture into the light its phosphor
 * gives off. Two passes, because persistence belongs to the phosphor and must not blur what the
 * glass adds later:
 *
 *  1. **Phosphor**, at the signal's own size: the last picture fades under the new one.
 *  2. **Tube**, at up to 1536×1152: deflection, composite video, glow, vignette and warm-up.
 *
 * The scanlines and the phosphor's stripes are not here. `CrtMonitor` draws them in screen space,
 * where they keep their physical pitch at any distance. The result goes above 1, so that the
 * scene's bloom can pick it up.
 */

/** The strips of phosphor the beam excites fade at their own rates: green lasts, blue goes first. */
const PERSISTENCE = [0.62, 1, 0.45].map((share) => share * 0.024)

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

const TUBE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D inputBuffer;
/** One pixel of the signal, and how many there are. */
uniform vec2 texelSize;
uniform vec2 resolution;
uniform float time;
uniform float frame;
uniform float warmth;

const float TAU = 6.28318530718;
const float ASPECT = 1.3333333;

// NTSC sends luma with a wide band and colour with a narrow one, which is why colour bleeds
// sideways on an MSX connected by composite video (SMPTE 170M).
vec3 rgbToYiq( vec3 c ) {
  return vec3(
    dot( c, vec3( 0.299, 0.587, 0.114 ) ),
    dot( c, vec3( 0.5959, -0.2746, -0.3213 ) ),
    dot( c, vec3( 0.2115, -0.5227, 0.3112 ) )
  );
}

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

/**
 * Reads the centre of a signal pixel. Each line of the video chip is one sweep of the beam, and
 * only the filters below, set in MHz, may soften it.
 */
vec3 signal( vec2 uv, float dx ) {
  return texture2D( inputBuffer, ( floor( vec2( uv.x + dx, uv.y ) * resolution ) + 0.5 ) / resolution ).rgb;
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

  // Composite video. The colour filter leans 1.4 pixels to the right, like the delay of a real
  // decoder: a centred one would read as a tinted blur, not as composite.
  float texel = texelSize.x;
  vec3 yiq = rgbToYiq( signal( uv, 0.0 ) );
  vec3 chroma = vec3( 0.0 );
  float total = 0.0;
  for ( int i = -6; i <= 3; i ++ ) {
    float offset = float( i ) + 1.4;
    float weight = exp( -offset * offset / 9.0 );
    chroma += rgbToYiq( signal( uv, float( i ) * texel ) ) * weight;
    total += weight;
  }
  yiq.yz = mix( yiq.yz, chroma.yz / total, 0.55 );
  // 3.58 MHz cannot carry a perfect step.
  float soft = ( rgbToYiq( signal( uv, -texel * 0.5 ) ).x + rgbToYiq( signal( uv, texel * 0.5 ) ).x ) * 0.5;
  yiq.x = mix( yiq.x, soft, 0.28 );
  // Dot crawl: what the decoder leaves of the colour carrier, where the brightness jumps.
  float jump = abs( signal( uv, texel ).g - signal( uv, -texel ).g );
  float phase = TAU * ( uv.x * resolution.x * 0.5 + floor( uv.y * resolution.y ) * 0.5 + frame * 0.5 );
  yiq.yz += sin( phase + vec2( 0.0, 1.5707963 ) ) * jump * 0.35 * 0.16;
  vec3 colour = max( yiqToRgb( yiq ), 0.0 );

  // Light that spreads inside the glass, at two scales. The short one fattens a bright character,
  // and more to the sides, as the beam runs that way. The long, faint one gives a black box in a
  // blue field its blue cast; any stronger and a full blue screen turns milky.
  vec3 near = vec3( 0.0 );
  vec3 wide = vec3( 0.0 );
  for ( int i = 0; i < 8; i ++ ) {
    float a = TAU * ( float( i ) + 0.5 ) / 8.0;
    vec2 ray = vec2( cos( a ), sin( a ) ) * texelSize;
    near += texture2D( inputBuffer, uv + ray * vec2( 1.55, 0.85 ) * 2.0 ).rgb * 0.62;
    near += texture2D( inputBuffer, uv + ray * vec2( 1.55, 0.85 ) * 5.0 ).rgb * 0.38;
    // Half a step round, so that the two rings do not show as an octagon.
    wide += texture2D( inputBuffer, uv + vec2( cos( a + 0.3927 ), sin( a + 0.3927 ) ) * texelSize * 13.0 ).rgb;
    wide += texture2D( inputBuffer, uv + ray * 30.0 ).rgb;
  }
  near /= 8.0;
  wide /= 16.0;
  colour += near * vec3( 1.0, 0.95, 0.88 ) * dot( near, vec3( 0.299, 0.587, 0.114 ) ) * 0.62 * 0.95;
  colour += wide * vec3( 0.86, 0.92, 1.0 ) * 0.62 * 0.04;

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
    decay: { value: new Vector3() },
    time: { value: 0 },
    frame: { value: 0 },
    warmth: { value: 0 },
  }
  private readonly phosphorPass
  private readonly tubePass
  private front
  private back
  private readonly tube

  constructor(renderer: WebGLRenderer) {
    const compositor = new Compositor(renderer)
    this.compositor = compositor
    this.phosphorPass = compositor.material(FULLSCREEN_VERT, PHOSPHOR_FRAG, this.uniforms)
    this.tubePass = compositor.material(FULLSCREEN_VERT, TUBE_FRAG, this.uniforms)
    this.front = compositor.target()
    this.back = compositor.target()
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
    const { uniforms, front, back, tube } = this
    front.setSize(source.width, source.height)
    back.setSize(source.width, source.height)
    // For the monitor, which draws one scanline a line and casts the picture's light on the desk.
    Object.assign(tube.texture.userData, { crtSourceHeight: source.height, crtFrameAverage: source.frameAverage })

    uniforms.source.value = source.texture
    uniforms.decay.value.fromArray(PERSISTENCE.map((seconds) => Math.exp(-dt / seconds)))
    uniforms.time.value += dt
    uniforms.frame.value = 1 - uniforms.frame.value
    uniforms.warmth.value = warmth
    this.compositor.draw(this.phosphorPass, back, front)
    this.compositor.draw(this.tubePass, front, tube)
    this.front = back
    this.back = front
  }
}
