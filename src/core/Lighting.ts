import * as THREE from 'three'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { requestPrograms } from './programs'
import type { ModuleContext, SceneModule } from './types.ts'

/**
 * Studio lighting rig — SPEC §6.
 *
 * A photographic set floating in a void, not a lit room. The rig is built the way a
 * stills photographer builds one, and every source has exactly one job:
 *
 *  1. **Key** — a 0.8 × 0.4 m RectAreaLight softbox, above the keyboard's front-left,
 *     4500 K. Its proximity keeps the keyboard legible while letting the console's
 *     graphite lid fall darker. SPEC §6 records the clean-surface capture measurements.
 *  2. **Key shadow** — a DirectionalLight co-directional with the key. RectAreaLight
 *     cannot cast, so this supplies the cast shadow at a subordinate intensity.
 *  3. **Fill** — a second RectAreaLight at ~1/10 the key, opposite side, 6000 K. Opens
 *     the right flank without touching the modelling.
 *  4. **Rim** and **Kicker** — two thin strips (0.032 m and 0.05 m tall). A strip is what
 *     draws a crisp specular line along the 5.5 mm case fillet; a broad soft source just lifts
 *     the whole plane and the silhouette dissolves. `rim` sits behind-left for the 3/4
 *     views, `kicker` low at front-left for the reverse views (and doubles as the
 *     bounce card that keeps the fascia off black).
 *  5. **Screen** — the CRT face as a real emitter, driven by the monitor.
 *
 * The IBL is deliberately *quiet*. An environment strong enough to be the base light is
 * also strong enough to lift every shadow, desaturate every accent colour and replace
 * the key's rectangle with a round blob — the three failure modes that read instantly as
 * CG. It is here for reflections (glass, metal, the sheen on the case), not for exposure.
 *
 * Nothing is downloaded: the environment map is rendered from a tiny procedural scene of
 * emissive softbox quads inside a gradient shell, then convolved by PMREMGenerator.
 */

/**
 * Linear-sRGB colour of a black body between 4000 and 25000 K, brightest channel 1. The
 * chromaticity is the analytic Planckian locus of Kim et al., "Design of Advanced Color
 * Temperature Control System for HDTV Applications" (2002).
 */
function blackBody(kelvin: number): [number, number, number] {
  const invT = 1 / kelvin
  const invT2 = invT * invT
  const invT3 = invT2 * invT
  const x = -3.0258469e9 * invT3 + 2.1070379e6 * invT2 + 0.2226347e3 * invT + 0.24039
  const x2 = x * x
  const x3 = x2 * x
  const y = 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483

  // xyY at Y = 1 to XYZ, then through the D65 primaries.
  const bigX = x / y
  const bigZ = (1 - x - y) / y
  const r = 3.2404542 * bigX - 1.5371385 - 0.4985314 * bigZ
  const g = -0.969266 * bigX + 1.8760108 + 0.041556 * bigZ
  const b = 0.0556434 * bigX - 0.2040259 + 1.0572252 * bigZ
  const peak = Math.max(r, g, b)
  return [r / peak, g / peak, b / peak]
}

/**
 * Scene white point. Above the key temperature so the 4500 K key reads warm while
 * the 6000 K fill reads cool, preserving the separation requested in SPEC §6.
 */
const WHITE = blackBody(5150)

/**
 * Colour of a light at `kelvin`, von Kries-adapted to {@link WHITE}. Normalised to Rec. 709
 * luminance 1, not to peak 1, so `intensity` means the same photometric level at every
 * temperature. Individual channels may exceed 1; three.js handles that.
 */
function lightColour(kelvin: number): THREE.Color {
  const [bodyR, bodyG, bodyB] = blackBody(kelvin)
  const r = bodyR / WHITE[0]
  const g = bodyG / WHITE[1]
  const b = bodyB / WHITE[2]
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return new THREE.Color(r / luma, g / luma, b / luma)
}

/** Colour temperatures, kelvin. SPEC §6. */
const KELVIN = {
  key: 4500,
  fill: 6000,
  /** Rim/kicker: near the white point, so the edge line reads as light, not as tint. */
  rim: 5400,
  kicker: 4800,
  /** The IBL is neutral daylight — it must not push the frame warm or cool on its own. */
  env: 5600,
  envFill: 6500,
} as const

/**
 * RectAreaLight is in nits and DirectionalLight in lux; their numeric intensities are not
 * an energy ratio. The directional contribution is deliberately small: unlike the nearby
 * area key, it has no distance falloff and otherwise lifts the console relative to the keyboard.
 */
const INTENSITY = {
  key: 10.6,
  keyShadow: 1.0,
  fill: 1.05,
  /**
   * Thin strip behind-left. Small solid angle limits diffuse spill; high radiance
   * keeps its specular reflection visible along the case fillet.
   */
  rim: 280,
  /** Thin strip low front-left. Rims the reverse views and lifts the fascia off black. */
  kicker: 5.3,
  /**
   * CRT spill at full brightness. Deliberately subordinate to the key: a 14" tube throws a
   * legible blue-green wash over the keyboard and desk, not a second key light.
   */
  screen: 4.5,
  /** For reflections, not exposure. Raising it flattens the key and desaturates the accents. */
  environment: 0.11,
} as const

/** CRT phosphor spill — blue-green, the MSX/composite monitor look. */
const SCREEN_PHOSPHOR = 0x6ad3e0
/** Colour of the spill at the very start of the warm-up, before the beam is up. */
const SCREEN_COLD = new THREE.Color(0x4a7f86)
/** Seconds. Time constant of the screen light's smoothing. */
const SCREEN_RESPONSE = 0.09

// ─── The void ────────────────────────────────────────────────────────────────────

/**
 * Radiance of the studio void, as a function of view direction.
 *
 * Shared verbatim between the backdrop shell and the desk's outer fade, so the two meet
 * with no seam whatever: for any screen pixel both evaluate the *same* view ray.
 *
 * The numbers are chosen against the tone curve, not by eye: AgX at exposure 1 maps
 * linear 0.0036 → ~3/255 and linear 0.0075 → ~7/255. That is the toe the image needs.
 * A flat clear colour instead lands every background pixel on the same clipped value,
 * which is what "23.9 % of the frame at ≤ 2/255" looks like.
 */
export const VOID_GRADIENT_GLSL = /* glsl */ `
uniform vec3 uVoidLow;
uniform vec3 uVoidHorizon;
uniform vec3 uVoidHigh;
uniform vec3 uVoidSpill;
uniform vec3 uVoidSpillDir;

vec3 msxVoidRadiance( vec3 rayDirection ) {
  vec3 d = normalize( rayDirection );
  float h = clamp( d.y, -1.0, 1.0 );
  vec3 base = ( h < 0.0 )
    ? mix( uVoidHorizon, uVoidLow, smoothstep( 0.0, -0.5, h ) )
    : mix( uVoidHorizon, uVoidHigh, smoothstep( 0.0, 0.55, h ) );

  // Broad, soft pool of key spill on the seamless — the only thing that keeps the
  // backdrop from being a uniform field.
  vec3 flat3 = vec3( d.x, 0.0, d.z );
  float len = max( length( flat3 ), 1e-4 );
  float lobe = max( 0.0, dot( flat3 / len, uVoidSpillDir ) );
  lobe = pow( lobe, 2.0 ) * exp( -abs( h ) * 2.6 );
  return base + uVoidSpill * lobe;
}
`

/** One object for the backdrop and the desk, so they can never drift apart. Linear radiances. */
export const voidUniforms = {
  uVoidLow: { value: new THREE.Color(0.0019, 0.0019, 0.0021) },
  uVoidHorizon: { value: new THREE.Color(0.0039, 0.0038, 0.004) },
  uVoidHigh: { value: new THREE.Color(0.0014, 0.0015, 0.0018) },
  uVoidSpill: { value: new THREE.Color(0.0046, 0.0042, 0.0035) },
  /** Horizontal direction the key throws towards. */
  uVoidSpillDir: { value: new THREE.Vector3() },
}

const BACKDROP_VERT = /* glsl */ `
  varying vec3 vRay;
  void main() {
    vRay = ( modelMatrix * vec4( position, 1.0 ) ).xyz - cameraPosition;
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  }
`

const BACKDROP_FRAG = /* glsl */ `
  ${VOID_GRADIENT_GLSL}
  varying vec3 vRay;
  void main() {
    gl_FragColor = vec4( msxVoidRadiance( vRay ), 1.0 );
  }
`

/**
 * The seamless the set floats against. It exists purely so the blacks have a *toe*:
 * a flat clear colour puts a quarter of a reverse-angle frame on one clipped value,
 * and clipped black is as unphotographic as clipped white.
 */
function createBackdrop(): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    name: 'studio-void',
    uniforms: voidUniforms,
    vertexShader: BACKDROP_VERT,
    fragmentShader: BACKDROP_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
  })
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(24, 32, 16), material)
  mesh.name = 'studio-void'
  mesh.renderOrder = -1000
  mesh.frustumCulled = false
  // Never a raycast target: it wraps the whole set and would swallow every click.
  mesh.raycast = (): void => {}
  return mesh
}

// ─── Procedural studio environment ───────────────────────────────────────────────

/**
 * Broad studio panels supply the glass and metal reflections. The local key has
 * finite-distance falloff that this distant environment cannot reproduce. `radiance` is
 * linear; `feather` is the fraction of the panel edge that fades out, like diffusion cloth.
 */
const ENV_SOFTBOXES = [
  // Key softbox, upper front-left. High radiance, modest solid angle: it is
  // here to be *seen* in glass and metal, not to light the scene.
  { size: [3.0, 2.0], position: [-3.02, 3.53, 3.6], kelvin: KELVIN.env, radiance: 5.4, feather: 0.2 },
  // Fill panel, front-right, cooler and much weaker.
  { size: [2.8, 2.0], position: [4.0, 1.6, 2.8], kelvin: KELVIN.envFill, radiance: 0.5, feather: 0.3 },
  // Overhead rim strip, behind-left. Narrow, so it stays a *line* after convolution.
  { size: [4.4, 0.36], position: [-2.6, 2.4, -2.4], kelvin: KELVIN.rim, radiance: 2.6, feather: 0.3 },
] as const

const SHELL_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize( position );
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  }
`

const SHELL_FRAG = /* glsl */ `
  uniform vec3 uFloor;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  varying vec3 vDir;
  void main() {
    float h = clamp( vDir.y, -1.0, 1.0 );
    // Two smooth ramps meeting at the horizon; a soft knee keeps it seamless.
    vec3 below = mix( uFloor, uHorizon, smoothstep( -0.85, 0.0, h ) );
    vec3 above = mix( uHorizon, uZenith, smoothstep( 0.0, 0.75, h ) );
    vec3 c = h < 0.0 ? below : above;
    gl_FragColor = vec4( c, 1.0 );
  }
`

const PANEL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  }
`

const PANEL_FRAG = /* glsl */ `
  uniform vec3 uColour;
  uniform float uRadiance;
  uniform float uFeather;
  varying vec2 vUv;
  void main() {
    // Feathered rectangle: real diffusion cloth does not have a razor edge, and a
    // razor edge is exactly what makes a CG reflection read as CG.
    float f = max( uFeather, 1e-4 );
    float m = smoothstep( 0.0, f, vUv.x ) * smoothstep( 0.0, f, 1.0 - vUv.x )
            * smoothstep( 0.0, f, vUv.y ) * smoothstep( 0.0, f, 1.0 - vUv.y );
    gl_FragColor = vec4( uColour * uRadiance * m, 1.0 );
  }
`

type StudioMesh = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>

function createStudio(): StudioMesh[] {
  const meshes: StudioMesh[] = []
  const add = (geometry: THREE.BufferGeometry, parameters: THREE.ShaderMaterialParameters): StudioMesh => {
    const material = new THREE.ShaderMaterial({
      ...parameters,
      // PMREMGenerator packs all six cube faces into one render target without clearing
      // depth between them, so order replaces depth: the shell first, the panels over it.
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    meshes.push(mesh)
    return mesh
  }

  // The void: an inverted box with a vertical gradient, brightest at the horizon as in a
  // seamless sweep. It is the IBL's *ambient*, and ambient is what lifts shadows, greys
  // accent colours and kills the key's modelling, so it stays an order of magnitude down.
  const shell = add(new THREE.BoxGeometry(24, 24, 24), {
    name: 'studio-env-shell',
    uniforms: {
      uFloor: { value: new THREE.Color(0.0026, 0.0025, 0.0025) },
      uHorizon: { value: new THREE.Color(0.0088, 0.0087, 0.0092) },
      uZenith: { value: new THREE.Color(0.0034, 0.0036, 0.0042) },
    },
    vertexShader: SHELL_VERT,
    fragmentShader: SHELL_FRAG,
    side: THREE.BackSide,
  })
  shell.renderOrder = -1

  for (const { size: [width, height], position, kelvin, radiance, feather } of ENV_SOFTBOXES) {
    const panel = add(new THREE.PlaneGeometry(width, height), {
      name: 'studio-env-softbox',
      uniforms: {
        uColour: { value: lightColour(kelvin) },
        uRadiance: { value: radiance },
        uFeather: { value: feather },
      },
      vertexShader: PANEL_VERT,
      fragmentShader: PANEL_FRAG,
      side: THREE.DoubleSide,
    })
    panel.position.fromArray(position)
    panel.lookAt(0, 0, 0)
  }

  return meshes
}

// ─── Rig ─────────────────────────────────────────────────────────────────────────

/** Everything aims a touch above the desk, at the machine's mass. */
const AIM = new THREE.Vector3(0, 0.05, 0.02)

/** Spherical placement helper: azimuth 0° = camera side (+Z), 90° = +X. */
function place(azimuthDeg: number, elevationDeg: number, distance: number): THREE.Vector3 {
  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  return new THREE.Vector3(
    AIM.x + distance * Math.cos(el) * Math.sin(az),
    AIM.y + distance * Math.sin(el),
    AIM.z + distance * Math.cos(el) * Math.cos(az),
  )
}

/**
 * The nearby key aims at the keyboard. Moving the old broad source forward restores
 * the photographed console/keyboard contrast without darkening either material.
 */
const KEY_AIM = new THREE.Vector3(0, 0.03, 0.265)
const KEY_POS = new THREE.Vector3(-0.15, 0.4, 0.55)
/** Direction the key arrives from, for the co-directional shadow caster. */
const KEY_DIR = KEY_POS.clone().sub(KEY_AIM).normalize()
/** Distance the shadow-casting directional sits at, so its ortho depth range stays tight. */
const KEY_SHADOW_DISTANCE = 2.0
/** Metres. Half-extent of the directional shadow camera around the origin. */
const SHADOW_EXTENT = 0.85

function areaLight(
  name: string,
  colour: THREE.Color,
  intensity: number,
  [width, height]: readonly [number, number],
  position: THREE.Vector3,
  target: THREE.Vector3,
): THREE.RectAreaLight {
  const light = new THREE.RectAreaLight(colour, intensity, width, height)
  light.name = name
  light.position.copy(position)
  light.lookAt(target)
  return light
}

/**
 * RectAreaLight cannot cast shadows, so a directional stands in from the same direction. It
 * carries a minority of the key energy — enough that the contact shadow reads as a real
 * occlusion, little enough that its hard terminator does not.
 */
function createKeyShadow(): THREE.DirectionalLight {
  const light = new THREE.DirectionalLight(lightColour(KELVIN.key), INTENSITY.keyShadow)
  light.name = 'key-shadow'
  light.position.copy(KEY_DIR).multiplyScalar(KEY_SHADOW_DISTANCE).add(AIM)
  light.target.position.copy(AIM)
  light.castShadow = true

  // A tight frustum keeps one texel well under a millimetre: the shell/fascia step is a 2 mm
  // feature, and a loose frustum turns it into mush or, worse, acne.
  const { shadow } = light
  shadow.mapSize.set(2048, 2048)
  const cam = shadow.camera
  cam.left = cam.bottom = -SHADOW_EXTENT
  cam.right = cam.top = SHADOW_EXTENT
  cam.near = KEY_SHADOW_DISTANCE - SHADOW_EXTENT
  cam.far = KEY_SHADOW_DISTANCE + SHADOW_EXTENT
  cam.updateProjectionMatrix()

  // Constant bias stays tiny (~0.25 mm of the 1.7 m depth range) so nothing detaches
  // from its contact point; the heavy lifting is done by the normal offset, which is
  // what actually cures acne on grazing surfaces without peter-panning.
  shadow.bias = -0.00012
  shadow.normalBias = 0.0005
  // Tighter than a "big soft key" would suggest: the penumbra of a contact shadow is set by
  // the gap, not by the source, and a uniformly blurred shadow with no dark core under the
  // object is the loudest "nothing is touching the table" cue. The desk's contact term and
  // AO supply that core.
  shadow.radius = 8
  return light
}

class StudioLighting implements SceneModule {
  readonly name = 'lighting'

  private readonly backdrop = createBackdrop()
  private readonly keyShadow = createKeyShadow()
  /** Off until the power-on sequence ramps it. The monitor puts it on the tube's face. */
  private readonly screen = areaLight(
    'screen',
    new THREE.Color(SCREEN_PHOSPHOR),
    0,
    [0.26, 0.196],
    new THREE.Vector3(0, 0.3, -0.24),
    new THREE.Vector3(0, 0.02, 0.34),
  )
  private readonly screenColour = new THREE.Color(SCREEN_PHOSPHOR)
  private screenTarget = 0
  private screenLevel = 0

  private ctx!: ModuleContext
  private studio: { readonly meshes: StudioMesh[]; readonly pmrem: THREE.PMREMGenerator } | null = null
  private environment: THREE.WebGLRenderTarget | null = null

  /** Links, ahead of `build`, the programs it draws the environment with. */
  linkEnvironment(renderer: THREE.WebGLRenderer): void {
    void requestPrograms(renderer, () => this.captureStudio(renderer).dispose())
  }

  build(ctx: ModuleContext): THREE.Group {
    // The linearly-transformed-cosine LUTs RectAreaLight needs. Idempotent.
    RectAreaLightUniformsLib.init()
    // The key throws roughly opposite to where it sits; that is where the seamless
    // catches its spill pool.
    voidUniforms.uVoidSpillDir.value.set(-KEY_DIR.x, 0, -KEY_DIR.z).normalize()

    this.ctx = ctx
    this.captureEnvironment()
    ctx.scene.environmentIntensity = INTENSITY.environment
    ctx.renderer.domElement.addEventListener('webglcontextrestored', this.captureEnvironment)

    const group = new THREE.Group()
    group.name = 'studio-lighting'
    group.add(
      this.backdrop,
      areaLight('key', lightColour(KELVIN.key), INTENSITY.key, [0.8, 0.4], KEY_POS, KEY_AIM),
      this.keyShadow,
      this.keyShadow.target,
      // Cooler and weaker, opening the opposite flank without flattening the key.
      areaLight('fill', lightColour(KELVIN.fill), INTENSITY.fill, [1.3, 0.9], place(58, 20, 1.2), AIM),
      // Keeps the rear edge legible without lifting the whole lid. Parked *far* back: a rim's
      // diffuse spill falls with the square of its distance, its specular reflection does not.
      areaLight('rim', lightColour(KELVIN.rim), INTENSITY.rim, [2.0, 0.032], place(-132, 20, 4.0), new THREE.Vector3(AIM.x, 0.045, AIM.z)),
      // Rim of the reverse views, and the bounce card that keeps the recessed fascia from
      // crushing under the shell overhang.
      areaLight('kicker', lightColour(KELVIN.kicker), INTENSITY.kicker, [0.85, 0.05], place(-62, 15, 0.9), new THREE.Vector3(AIM.x, 0.04, AIM.z)),
      this.screen,
    )
    return group
  }

  update(dt: number): boolean {
    // Exponential approach, framerate-independent. Even a hard step becomes a ramp,
    // which is what a CRT actually does — the cathode does not switch.
    this.screenLevel += (this.screenTarget - this.screenLevel) * (1 - Math.exp(-dt / SCREEN_RESPONSE))
    // Snap: the exponential never formally lands, and an eternally-approaching light
    // would keep the render-on-demand loop awake chasing sub-visible deltas.
    if (Math.abs(this.screenTarget - this.screenLevel) < 1e-4) this.screenLevel = this.screenTarget

    this.screen.intensity = INTENSITY.screen * this.screenLevel
    // A cold cathode reads slightly duller and greener than a settled raster, so the
    // spill drifts toward the phosphor colour as the tube comes up.
    this.screen.color.copy(SCREEN_COLD).lerp(this.screenColour, Math.min(1, this.screenLevel))
    return this.screenLevel !== this.screenTarget
  }

  /**
   * CRT spill as a fraction of full screen brightness, above 1 for a blown-out white frame.
   * Smoothed over {@link SCREEN_RESPONSE}.
   */
  setScreenLight(intensity: number, colour: THREE.Color): void {
    this.screenTarget = Math.max(0, intensity)
    this.screenColour.copy(colour)
  }

  /** Puts the screen emitter on the real tube: centre, a point it faces, size in metres. */
  placeScreenLight(position: THREE.Vector3, target: THREE.Vector3, width: number, height: number): void {
    this.screen.position.copy(position)
    this.screen.lookAt(target)
    this.screen.width = width
    this.screen.height = height
  }

  /** Runs again after a restored context, which brings every render target back empty. */
  private readonly captureEnvironment = (): void => {
    const { renderer, scene } = this.ctx
    this.environment?.dispose()
    this.environment = this.captureStudio(renderer)
    this.environment.texture.name = 'studio-env'
    scene.environment = this.environment.texture

    this.studio?.pmrem.dispose()
    for (const { geometry, material } of this.studio?.meshes ?? []) {
      geometry.dispose()
      material.dispose()
    }
    this.studio = null
  }

  private captureStudio(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    this.studio ??= { meshes: createStudio(), pmrem: new THREE.PMREMGenerator(renderer) }
    const { meshes, pmrem } = this.studio
    // A whisker of pre-blur kills the cube-face aliasing on the softbox edges before
    // the roughness convolution runs.
    return pmrem.fromScene(new THREE.Scene().add(...meshes), 0.02, 0.1, 60)
  }
}

export const lightingModule = new StudioLighting()
