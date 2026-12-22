import {
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  NoBlending,
  NoToneMapping,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type ToneMapping,
  type WebGLRenderer,
} from 'three'
import { yieldToMain } from './cooperative'
import { FullscreenBlit, type PipelinePass } from './fullscreen'
import { readPrograms, requestPrograms } from './programs'
import { AoPass } from './AoPass'
import { BloomPass, type BloomHandle } from './BloomPass'
import { DepthOfFieldPass, type DepthOfFieldHandle } from './DepthOfFieldPass'
import { AntialiasPass, SMAAPreset, type FXAAHandle, type SMAAHandle } from './SmaaPass'

/**
 * Post-processing chain for the XP-800 scene (SPEC §7), running directly on
 * Three.js WebGL2 shaders without the `postprocessing` package wrapper.
 *
 * Chain, in render order:
 *   RenderPass                              HDR scene, half-float, MSAA on `high`
 *   AoPass (N8AO depth-only)                still HDR
 *   BloomPass (13-tap mipmap blur)          still HDR
 *   DepthOfFieldPass (CoC + bokeh)          still HDR
 *   LensAndTonePass (CA, Grain, Vignette,
 *                    AgX tone mapping)      linear-light tone-mapped
 *   AntialiasPass (SMAA 1x / FXAA fallback) sRGB output
 *
 * `renderer.toneMapping` stays `NoToneMapping` while this pipeline is active;
 * `toneMappingExposure` feeds Three's `AgXToneMapping` uniform directly.
 */

export type PostFXQuality = 'low' | 'high'

export class RadialChromaticAberrationEffect {
  public scale: number
  public constructor(scale: number) {
    this.scale = scale
  }
}

export interface NoiseHandle {
  readonly blendMode: { readonly opacity: { value: number } }
}

export interface VignetteHandle {
  offset: number
  darkness: number
}

export interface ToneMappingHandle {
  readonly mode: 'AGX'
}

export interface PostFXEffects {
  readonly smaa: SMAAHandle | null
  readonly antialias: SMAAHandle | FXAAHandle
  readonly bloom: BloomHandle
  readonly depthOfField: DepthOfFieldHandle
  readonly chromaticAberration: RadialChromaticAberrationEffect
  readonly filmGrain: NoiseHandle
  readonly vignette: VignetteHandle
  readonly toneMapping: ToneMappingHandle
}

export interface PostFXPasses {
  readonly render: PipelinePass
  readonly ao: AoPass
  readonly bloom: BloomPass
  readonly depthOfField: DepthOfFieldPass
  readonly lensAndTone: PipelinePass
  readonly antialias: AntialiasPass
}

export interface LeanComposer {
  readonly passes: readonly PipelinePass[]
  render(deltaTime?: number): void
  setSize(width: number, height: number): void
  dispose(): void
}

export interface PostFX {
  readonly composer: LeanComposer
  readonly effects: PostFXEffects
  readonly passes: PostFXPasses
  readonly quality: PostFXQuality
  render(deltaTime?: number): void
  /** Links the programs of the enabled effects while the main thread does something else. */
  linkEffects(): Promise<void>
  /**
   * The same for the materials under `root`. Three links a different program for each set of
   * lights and kind of target, so call this only once every light is in the scene. Any earlier
   * request links programs that no frame uses.
   */
  linkScene(root: Object3D): Promise<void>
  /** Draws each enabled effect once, and swaps SMAA for FXAA if this renderer rejects it. */
  primeEffects(): void
  /** Draws the scene into a corner of its real target, so the driver does all but the filling. */
  primeScene(): void
  setSize(width: number, height: number): void
  setQuality(quality: PostFXQuality): void
  setAOEnabled(on: boolean): void
  setFocusTarget(target: Vector3 | null): void
  setExposure(exposure: number): void
  syncCamera(): void
  dispose(): void
}

interface QualityProfile {
  readonly multisampling: number
  readonly ao: boolean
  readonly aoSamples: number
  readonly aoRadius: number
  readonly aoDenoiseSamples: number
  readonly aoDenoiseRadius: number
  readonly aoHalfResolution: boolean
  readonly aoIntensity: number
  readonly bloomLevels: number
  readonly depthOfField: boolean
  readonly bokehScale: number
  readonly dofResolutionScale: number
  readonly smaaPreset: SMAAPreset
  readonly smaaEdgeThreshold: number
  readonly chromaticAberration: number
  readonly grainOpacity: number
}

const MACHINE_CENTRE = new Vector3(0, 0.05, 0.12)
const DOF_FOCUS_RANGE = 0.9
const DOF_SEED_FOCUS_DISTANCE = 0.75

const QUALITY_PROFILES: Record<PostFXQuality, QualityProfile> = {
  high: {
    multisampling: 4,
    ao: true,
    aoSamples: 12,
    aoDenoiseSamples: 7,
    aoDenoiseRadius: 12,
    aoHalfResolution: false,
    aoRadius: 0.005,
    aoIntensity: 1.9,
    bloomLevels: 8,
    depthOfField: true,
    bokehScale: 0.3,
    dofResolutionScale: 1,
    smaaPreset: SMAAPreset.ULTRA,
    smaaEdgeThreshold: 0.03,
    chromaticAberration: 0.00016,
    grainOpacity: 0.038,
  },
  low: {
    multisampling: 0,
    ao: true,
    aoSamples: 6,
    aoDenoiseSamples: 5,
    aoDenoiseRadius: 12,
    aoHalfResolution: true,
    aoRadius: 0.007,
    aoIntensity: 1.7,
    bloomLevels: 5,
    depthOfField: false,
    bokehScale: 0.4,
    dofResolutionScale: 0.35,
    smaaPreset: SMAAPreset.LOW,
    smaaEdgeThreshold: 0.06,
    chromaticAberration: 0.00012,
    grainOpacity: 0.03,
  },
}

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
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
#ifdef ENCODE_OUTPUT
  #include <colorspace_fragment>
#endif
}
`

function clampMultisampling(renderer: WebGLRenderer, requested: number): number {
  if (requested <= 0) return 0
  return Math.max(0, Math.min(requested, renderer.capabilities.maxSamples))
}

function makeHdrTarget(samples: number, withDepth: boolean): WebGLRenderTarget {
  const target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: withDepth,
    stencilBuffer: false,
    samples,
  })
  if (withDepth) {
    target.depthTexture = new DepthTexture(1, 1)
  }
  return target
}

export async function createPostFX(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
): Promise<PostFX> {
  const directToneMapping: ToneMapping = renderer.toneMapping
  const cleanupState: { fn: (() => void) | null } = { fn: null }

  try {
    return await assemblePostFX(renderer, scene, camera, directToneMapping, (disposeFn) => {
      cleanupState.fn = disposeFn
    })
  } catch (error) {
    try {
      cleanupState.fn?.()
    } catch (cleanupError) {
      console.error('[PostFX] falha ao limpar a inicialização incompleta:', cleanupError)
    }
    renderer.toneMapping = directToneMapping
    renderer.setRenderTarget(null)
    throw error
  }
}

async function assemblePostFX(
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  directToneMapping: ToneMapping,
  onDisposeReady: (fn: () => void) => void,
): Promise<PostFX> {
  let quality: PostFXQuality = 'high'
  let profile = QUALITY_PROFILES[quality]

  let sceneBuffer = makeHdrTarget(clampMultisampling(renderer, profile.multisampling), true)
  const pingBuffer = makeHdrTarget(0, false)
  const pongBuffer = makeHdrTarget(0, false)
  const copyMat = new ShaderMaterial({
    uniforms: { inputBuffer: { value: null } },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: COPY_FRAG,
    blending: NoBlending,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  })
  const blit = new FullscreenBlit(copyMat)

  const lensToneMat = new ShaderMaterial({
    uniforms: {
      inputBuffer: { value: null },
      caScale: { value: profile.chromaticAberration },
      grainOpacity: { value: profile.grainOpacity },
      grainTime: { value: 0 },
      vigOffset: { value: 0.195 },
      vigDarkness: { value: 0.271 },
      toneMappingExposure: { value: renderer.toneMappingExposure },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: LENS_TONE_FRAG,
    blending: NoBlending,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  })

  let disposed = false
  let aoPassRef: AoPass | null = null
  let bloomPassRef: BloomPass | null = null
  let dofPassRef: DepthOfFieldPass | null = null
  let antialiasPassRef: AntialiasPass | null = null

  const disposeAll = (): void => {
    if (disposed) return
    disposed = true
    try {
      sceneBuffer.depthTexture?.dispose()
      sceneBuffer.dispose()
      pingBuffer.dispose()
      pongBuffer.dispose()
      aoPassRef?.dispose()
      bloomPassRef?.dispose()
      dofPassRef?.dispose()
      antialiasPassRef?.dispose()
      lensToneMat.dispose()
      copyMat.dispose()
      blit.dispose()
    } finally {
      renderer.toneMapping = directToneMapping
      renderer.setRenderTarget(null)
    }
  }
  onDisposeReady(disposeAll)

  let sliceStart = performance.now()
  const maybeYield = async (): Promise<void> => {
    if (performance.now() - sliceStart >= 8) {
      await yieldToMain()
      sliceStart = performance.now()
    }
  }

  await maybeYield()
  const renderPass: PipelinePass = { enabled: true }
  const aoPass = new AoPass(scene, camera, blit)
  aoPassRef = aoPass

  function configureAO(next: QualityProfile): void {
    aoPass.configuration.aoSamples = next.aoSamples
    aoPass.configuration.aoRadius = next.aoRadius
    aoPass.configuration.denoiseSamples = next.aoDenoiseSamples
    aoPass.configuration.denoiseRadius = next.aoDenoiseRadius
    aoPass.configuration.halfRes = next.aoHalfResolution
    aoPass.configuration.intensity = next.aoIntensity
  }
  configureAO(profile)

  await maybeYield()
  const bloomPass = new BloomPass(blit, {
    luminanceThreshold: 1.45,
    luminanceSmoothing: 0.22,
    intensity: 0.6,
    radius: 0.72,
    levels: profile.bloomLevels,
  })
  bloomPassRef = bloomPass

  await maybeYield()
  const dofPass = new DepthOfFieldPass(camera, blit, {
    focusDistance: DOF_SEED_FOCUS_DISTANCE,
    focusRange: DOF_FOCUS_RANGE,
    bokehScale: profile.bokehScale,
    resolutionScale: profile.dofResolutionScale,
  })
  dofPassRef = dofPass
  dofPass.target = MACHINE_CENTRE.clone()

  const chromaticAberration = new RadialChromaticAberrationEffect(profile.chromaticAberration)
  const grainOpacityBox = { value: profile.grainOpacity }
  const filmGrain: NoiseHandle = { blendMode: { opacity: grainOpacityBox } }
  const vignette: VignetteHandle = { offset: 0.195, darkness: 0.271 }
  const toneMapping: ToneMappingHandle = { mode: 'AGX' }
  const lensAndTonePass: PipelinePass = { enabled: true }

  await maybeYield()
  const antialiasPass = new AntialiasPass(blit, profile.smaaPreset, profile.smaaEdgeThreshold)
  antialiasPassRef = antialiasPass

  aoPass.enabled = profile.ao
  dofPass.enabled = profile.depthOfField

  const passesList: PipelinePass[] = [
    renderPass,
    aoPass,
    bloomPass,
    dofPass,
    lensAndTonePass,
    antialiasPass,
  ]

  let width = 1
  let height = 1
  let elapsedTime = 0
  const drawSize = new Vector2()

  const syncTargetSizes = (cssWidth: number, cssHeight: number): void => {
    renderer.setSize(cssWidth, cssHeight, false)
    renderer.getDrawingBufferSize(drawSize)
    width = Math.max(1, Math.floor(drawSize.x))
    height = Math.max(1, Math.floor(drawSize.y))
    sceneBuffer.setSize(width, height)
    pingBuffer.setSize(width, height)
    pongBuffer.setSize(width, height)
    aoPass.setSize(width, height)
    bloomPass.setSize(width, height)
    dofPass.setSize(width, height)
    antialiasPass.setSize(width, height)
  }

  // Match initial drawing-buffer size from renderer immediately.
  renderer.getDrawingBufferSize(drawSize)
  if (drawSize.x > 0 && drawSize.y > 0) {
    width = Math.max(1, Math.floor(drawSize.x))
    height = Math.max(1, Math.floor(drawSize.y))
    sceneBuffer.setSize(width, height)
    pingBuffer.setSize(width, height)
    pongBuffer.setSize(width, height)
    aoPass.setSize(width, height)
    bloomPass.setSize(width, height)
    dofPass.setSize(width, height)
    antialiasPass.setSize(width, height)
  }

  const renderPipeline = (deltaTime = 0): void => {
    elapsedTime += deltaTime
    const prevAutoClear = renderer.autoClear

    if (renderPass.enabled) {
      renderer.setRenderTarget(sceneBuffer)
      renderer.clear(true, true, false)
      renderer.render(scene, camera)
    }

    // Never ping-pong fullscreen passes back into the MSAA+depth sceneBuffer.
    let read = sceneBuffer
    let write = pingBuffer
    const advance = (): void => {
      if (read === sceneBuffer) {
        read = pingBuffer
        write = pongBuffer
      } else {
        const tmp = read
        read = write
        write = tmp
      }
    }

    const depthTex = sceneBuffer.depthTexture
    const activePost: Array<'ao' | 'bloom' | 'dof' | 'lens' | 'aa'> = []
    if (aoPass.enabled && depthTex !== null) activePost.push('ao')
    if (bloomPass.enabled) activePost.push('bloom')
    if (dofPass.enabled && depthTex !== null) activePost.push('dof')
    if (lensAndTonePass.enabled) activePost.push('lens')
    if (antialiasPass.enabled) activePost.push('aa')

    if (activePost.length === 0) {
      copyMat.uniforms['inputBuffer']!.value = read.texture
      blit.render(renderer, copyMat, null)
      renderer.autoClear = prevAutoClear
      return
    }

    for (let i = 0; i < activePost.length; i++) {
      const stage = activePost[i]!
      const isLast = i === activePost.length - 1
      const target = isLast ? null : write
      if (stage === 'ao' && depthTex !== null) {
        aoPass.setDepthTexture(depthTex)
        aoPass.render(renderer, read, target)
      } else if (stage === 'bloom') {
        bloomPass.render(renderer, read, target)
      } else if (stage === 'dof' && depthTex !== null) {
        dofPass.setDepthTexture(depthTex)
        dofPass.render(renderer, read, target)
      } else if (stage === 'lens') {
        const hasEncode = lensToneMat.defines['ENCODE_OUTPUT'] !== undefined
        if (isLast !== hasEncode) {
          if (isLast) lensToneMat.defines['ENCODE_OUTPUT'] = '1'
          else delete lensToneMat.defines['ENCODE_OUTPUT']
          lensToneMat.needsUpdate = true
        }
        const lu = lensToneMat.uniforms
        lu['inputBuffer']!.value = read.texture
        lu['caScale']!.value = chromaticAberration.scale
        lu['grainOpacity']!.value = grainOpacityBox.value
        lu['grainTime']!.value = elapsedTime
        lu['vigOffset']!.value = vignette.offset
        lu['vigDarkness']!.value = vignette.darkness
        lu['toneMappingExposure']!.value = renderer.toneMappingExposure
        blit.render(renderer, lensToneMat, target)
      } else if (stage === 'aa') {
        antialiasPass.render(renderer, read, target)
      }
      if (!isLast) advance()
    }
    renderer.autoClear = prevAutoClear
  }

  /** The chain without the scene, so it depends on nothing a module builds. */
  function renderEffects(): void {
    const { enabled } = renderPass
    renderPass.enabled = false
    try {
      renderPipeline()
    } finally {
      renderPass.enabled = enabled
    }
  }

  function applyCameraDependentSettings(): void {
    aoPass.setCamera(camera)
    dofPass.handle.mainCamera = camera
  }

  function setAOEnabled(on: boolean): void {
    aoPass.enabled = on
  }

  function applyProfile(next: QualityProfile): void {
    const samples = clampMultisampling(renderer, next.multisampling)
    if (sceneBuffer.samples !== samples) {
      sceneBuffer.depthTexture?.dispose()
      sceneBuffer.dispose()
      sceneBuffer = makeHdrTarget(samples, true)
      sceneBuffer.setSize(width, height)
    }

    configureAO(next)
    bloomPass.setLevels(next.bloomLevels)
    setAOEnabled(next.ao)
    dofPass.enabled = next.depthOfField
    dofPass.bokehScale = next.bokehScale
    dofPass.setResolutionScale(next.dofResolutionScale)
    chromaticAberration.scale = next.chromaticAberration
    grainOpacityBox.value = next.grainOpacity

    if (antialiasPass.isSmaa) {
      antialiasPass.applyPreset(next.smaaPreset)
      antialiasPass.smaaHandle!.edgeDetectionMaterial.edgeDetectionThreshold = next.smaaEdgeThreshold
    }

    applyCameraDependentSettings()
  }

  applyCameraDependentSettings()

  const composer: LeanComposer = {
    passes: passesList,
    render: renderPipeline,
    setSize: syncTargetSizes,
    dispose: disposeAll,
  }

  const effects: PostFXEffects = {
    get smaa(): SMAAHandle | null {
      return antialiasPass.smaaHandle
    },
    get antialias(): SMAAHandle | FXAAHandle {
      return antialiasPass.handle
    },
    bloom: bloomPass.handle,
    depthOfField: dofPass.handle,
    chromaticAberration,
    filmGrain,
    vignette,
    toneMapping,
  }

  const passes: PostFXPasses = {
    render: renderPass,
    ao: aoPass,
    bloom: bloomPass,
    depthOfField: dofPass,
    lensAndTone: lensAndTonePass,
    antialias: antialiasPass,
  }

  // Delay disabling renderer tone mapping until the entire pipeline succeeds.
  renderer.toneMapping = NoToneMapping

  return {
    composer,
    effects,
    passes,
    get quality(): PostFXQuality {
      return quality
    },
    render(deltaTime?: number): void {
      renderPipeline(deltaTime)
    },
    linkEffects: () => requestPrograms(renderer, renderEffects),
    async linkScene(root: Object3D): Promise<void> {
      renderer.setRenderTarget(sceneBuffer)
      // With a target scene, Three adds the lights of both: a light under `root` counts twice.
      const linked = renderer.compileAsync(root, camera, root === scene ? null : scene)
      renderer.setRenderTarget(null)
      await linked
    },
    primeEffects(): void {
      antialiasPass.probe(renderer)
      readPrograms(renderer)
      renderEffects()
    },
    primeScene(): void {
      sceneBuffer.viewport.set(0, 0, 32, 18)
      try {
        renderer.setRenderTarget(sceneBuffer)
        renderer.render(scene, camera)
      } finally {
        sceneBuffer.viewport.set(0, 0, width, height)
        renderer.setRenderTarget(null)
      }
    },
    setSize: syncTargetSizes,
    setQuality(next: PostFXQuality): void {
      if (next === quality) return
      quality = next
      profile = QUALITY_PROFILES[next]
      applyProfile(profile)
    },
    setAOEnabled,
    setFocusTarget(target: Vector3 | null): void {
      dofPass.target = target === null ? null : target.clone()
    },
    setExposure(exposure: number): void {
      renderer.toneMappingExposure = exposure
    },
    syncCamera(): void {
      applyCameraDependentSettings()
    },
    dispose: disposeAll,
  }
}
