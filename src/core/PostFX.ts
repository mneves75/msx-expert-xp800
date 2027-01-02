import {
  DepthTexture,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type ShaderMaterial,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three'
import { createAoPass, type AoSettings } from './AoPass'
import { createBloomPass } from './BloomPass'
import { Compositor, FULLSCREEN_VERT, type Pass } from './Compositor'
import { createDepthOfFieldPass } from './DepthOfFieldPass'
import { DepthState } from './DepthState'
import { readPrograms, requestPrograms } from './programs'
import { createFxaaPass, createSmaaPass, createSmaaTables, type SmaaSettings } from './SmaaPass'

export type PostFXQuality = 'low' | 'high'

interface QualityProfile {
  readonly multisampling: number
  readonly ao: AoSettings
  readonly bloomLevels: number
  readonly depthOfField: boolean
  readonly chromaticAberration: number
  readonly grainOpacity: number
  readonly smaa: SmaaSettings
}

const QUALITY_PROFILES: Record<PostFXQuality, QualityProfile> = {
  high: {
    multisampling: 4,
    ao: { samples: 12, denoiseSamples: 7, halfResolution: false, radius: 0.005, intensity: 1.9 },
    bloomLevels: 8,
    depthOfField: true,
    chromaticAberration: 0.00016,
    grainOpacity: 0.038,
    smaa: { edgeThreshold: 0.03, searchSteps: 32, diagonalSteps: 16, cornerRounding: 25 },
  },
  low: {
    multisampling: 0,
    ao: { samples: 6, denoiseSamples: 5, halfResolution: true, radius: 0.007, intensity: 1.7 },
    bloomLevels: 5,
    depthOfField: false,
    chromaticAberration: 0.00012,
    grainOpacity: 0.03,
    smaa: { edgeThreshold: 0.06, searchSteps: 4, diagonalSteps: 0, cornerRounding: 0 },
  },
}

// Combines radial CA, premultiplied film grain (Screen blend), vignette, and AgX.
const LENS_TONE_FRAG = /* glsl */ `
#include <common>
#include <tonemapping_pars_fragment>
uniform mediump sampler2D inputBuffer;
uniform float caScale;
uniform float grainOpacity;
uniform float grainTime;
uniform float vigOffset;
uniform float vigDarkness;
varying vec2 vUv;
void main() {
  vec4 inputColor = texture2D(inputBuffer, vUv);
  vec2 fromCentre = vUv - vec2(0.5);
  float r2 = dot(fromCentre, fromCentre) * 4.0;
  vec2 shift = fromCentre * (r2 * caScale);
  float r = texture2D(inputBuffer, vUv + shift).r;
  float b = texture2D(inputBuffer, vUv - shift).b;
  vec3 color = vec3(r, inputColor.g, b);

  float n = rand(vUv * (1.0 + grainTime));
  vec3 noise = min(color * vec3(n), vec3(1.0));
  vec3 screened = color + noise - min(color * noise, vec3(1.0));
  color = mix(color, screened, grainOpacity);

  float d = distance(vUv, vec2(0.5));
  color *= smoothstep(0.8, vigOffset * 0.799, d * (vigDarkness + vigOffset));

  color = AgXToneMapping(color);
  gl_FragColor = vec4(color, inputColor.a);
}
`

const COPY_FRAG = /* glsl */ `
uniform mediump sampler2D inputBuffer;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(inputBuffer, vUv);
  #include <colorspace_fragment>
}
`

/** The scene's own target and what happens to it, in render order. */
interface Chain {
  readonly source: WebGLRenderTarget
  readonly passes: {
    readonly ao: Pass
    readonly bloom: Pass
    readonly depthOfField?: Pass
    readonly lensAndTone: Pass
    /** Draws to the canvas. */
    antialias: Pass
  }
  /** Flat render-order view of `passes`, updated if `antialias` falls back to FXAA. */
  passList: Pass[]
}

/**
 * Post-processing for the XP-800 scene (SPEC §7), in render order:
 *
 *   scene          HDR, half-float, MSAA on `high`
 *   ao             N8AO from depth alone, still HDR
 *   bloom          13-tap mipmap blur, still HDR
 *   depthOfField   circle of confusion and bokeh, still HDR, on `high` only
 *   lensAndTone    chromatic aberration, grain, vignette and AgX: tone-mapped linear light
 *   antialias      SMAA 1x, or FXAA where that fails: sRGB output
 *
 * AgX runs here, so `renderer.toneMapping` stays off. Its exposure is still the renderer's.
 */
export class PostFX {
  private readonly compositor: Compositor
  private readonly ping: WebGLRenderTarget
  private readonly pong: WebGLRenderTarget
  private readonly copy: ShaderMaterial
  private readonly depth = new DepthState()
  private readonly grainTime = { value: 0 }
  private readonly chains: Record<PostFXQuality, Chain>
  private chain: Chain

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly scene: Scene,
    private readonly camera: PerspectiveCamera,
  ) {
    this.compositor = new Compositor(renderer)
    this.ping = this.compositor.target()
    this.pong = this.compositor.target()
    this.copy = this.compositor.material(FULLSCREEN_VERT, COPY_FRAG, {})
    const smaaTables = createSmaaTables()
    this.chains = { high: this.build('high', smaaTables), low: this.build('low', smaaTables) }
    this.chain = this.chains.high
  }

  private build(quality: PostFXQuality, smaaTables: ReturnType<typeof createSmaaTables>): Chain {
    const { compositor, camera } = this
    const profile = QUALITY_PROFILES[quality]
    const depthTexture = new DepthTexture(1, 1)
    const source = compositor.target(0, { depthBuffer: true, depthTexture, samples: profile.multisampling })
    const lensAndTone = compositor.material(FULLSCREEN_VERT, LENS_TONE_FRAG, {
      caScale: { value: profile.chromaticAberration },
      grainOpacity: { value: profile.grainOpacity },
      grainTime: this.grainTime,
      vigOffset: { value: 0.195 },
      vigDarkness: { value: 0.271 },
    })
    const passes: Chain['passes'] = {
      ao: createAoPass(compositor, camera, depthTexture, profile.ao),
      bloom: createBloomPass(compositor, profile.bloomLevels),
      ...(profile.depthOfField && { depthOfField: createDepthOfFieldPass(compositor, camera, depthTexture) }),
      lensAndTone: {
        enabled: true,
        render: (input, output) => compositor.draw(lensAndTone, input, output),
      },
      antialias: createSmaaPass(compositor, smaaTables, profile.smaa),
    }
    return {
      source,
      passes,
      passList: Object.values(passes),
    }
  }

  /** Switch one off to see, or time, the picture without it. */
  get passes(): Chain['passes'] {
    return this.chain.passes
  }

  /** A target was lost or an external change can affect depth without moving a mesh. */
  invalidateDepth(): void {
    this.depth.invalidate()
  }

  setQuality(quality: PostFXQuality): void {
    const next = this.chains[quality]
    if (next === this.chain) return
    // Each chain has its own AO pass: whoever switched it off meant the picture, not the chain.
    next.passes.ao.enabled = this.chain.passes.ao.enabled
    this.chain = next
    this.invalidateDepth()
    this.compositor.releaseTargets()
  }

  /** In drawing-buffer pixels. */
  setSize(width: number, height: number): void {
    this.invalidateDepth()
    this.compositor.setSize(width, height)
  }

  render(deltaTime: number): void {
    this.grainTime.value += deltaTime
    this.renderer.setRenderTarget(this.chain.source)
    this.renderer.render(this.scene, this.camera)
    this.renderEffects(this.depth.capture(this.scene, this.camera))
  }

  /** The chain without the scene, so it depends on nothing a module builds. */
  private readonly renderEffects = (depthRevision?: number): void => {
    const { source, passes, passList } = this.chain
    let input = source
    for (let i = 0; i < passList.length; i++) {
      const pass = passList[i]!
      if (!pass.enabled) continue
      const output = input === this.ping ? this.pong : this.ping
      pass.render(input, output, depthRevision)
      input = output
    }
    if (!passes.antialias.enabled) this.compositor.draw(this.copy, input, null)
  }

  /** Links the programs of the enabled effects while the main thread does something else. */
  linkEffects(): Promise<void> {
    return requestPrograms(this.renderer, this.renderEffects)
  }

  /**
   * The same for the materials under `root`. Three links a different program for each set of
   * lights and kind of target, so call this only once every light is in the scene. Any earlier
   * request links programs that no frame uses.
   */
  async linkScene(root: Object3D): Promise<void> {
    this.renderer.setRenderTarget(this.chain.source)
    // With a target scene, Three adds the lights of both: a light under `root` counts twice.
    const linked = this.renderer.compileAsync(root, this.camera, root === this.scene ? null : this.scene)
    this.renderer.setRenderTarget(null)
    await linked
  }

  /** Draws each enabled effect once, and swaps SMAA for FXAA if this renderer rejects it. */
  primeEffects(): void {
    if (!this.smaaWorks()) {
      console.warn('[PostFX] SMAA incompatível com este renderer; usando FXAA.')
      const fxaa = createFxaaPass(this.compositor)
      for (const chain of Object.values(this.chains)) {
        chain.passes.antialias = fxaa
        chain.passList = Object.values(chain.passes)
      }
      this.compositor.releaseTargets()
    }
    readPrograms(this.renderer)
    this.renderEffects()
  }

  /** Some Safari and Metal paths reject a SMAA program, which would leave the canvas empty. */
  private smaaWorks(): boolean {
    const { debug } = this.renderer
    const { onShaderError } = debug
    let works = true
    debug.onShaderError = () => {
      works = false
    }
    try {
      this.passes.antialias.render(this.ping, this.pong)
    } catch {
      works = false
    } finally {
      debug.onShaderError = onShaderError
    }
    return works
  }

  /** Draws the scene into a corner of its real target, so the driver does all but the filling. */
  primeScene(): void {
    const { source } = this.chain
    source.viewport.set(0, 0, 32, 18)
    try {
      this.renderer.setRenderTarget(source)
      this.renderer.render(this.scene, this.camera)
    } finally {
      source.viewport.set(0, 0, source.width, source.height)
      this.renderer.setRenderTarget(null)
    }
  }
}
