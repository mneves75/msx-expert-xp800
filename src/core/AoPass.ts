import {
  Color,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  NearestFilter,
  NoColorSpace,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three'
// n8ao@2.1.2 ships CC0 GLSL shaders as ESM objects without TypeScript declarations.
// @ts-expect-error Typed boundary for EffectShader.
import { EffectShader as UntypedEffectShader } from 'n8ao/src/EffectShader.js'
// @ts-expect-error Typed boundary for PoissionBlur.
import { PoissionBlur as UntypedPoissionBlur } from 'n8ao/src/PoissionBlur.js'
// @ts-expect-error Typed boundary for EffectCompositer.
import { EffectCompositer as UntypedEffectCompositer } from 'n8ao/src/EffectCompositer.js'
// @ts-expect-error Typed boundary for DepthDownSample.
import { DepthDownSample as UntypedDepthDownSample } from 'n8ao/src/DepthDownSample.js'
import blueNoiseBits from '../textures/aoNoise'
import type { FullscreenBlit, PipelinePass } from './fullscreen'

interface RawShaderDef {
  readonly uniforms: Record<string, { value: unknown }>
  readonly vertexShader: string
  readonly fragmentShader: string
  readonly depthWrite?: boolean
  readonly depthTest?: boolean
}

const EffectShaderDef = UntypedEffectShader as RawShaderDef
const PoissonBlurDef = UntypedPoissionBlur as RawShaderDef
const EffectCompositerDef = UntypedEffectCompositer as RawShaderDef
const DepthDownSampleDef = UntypedDepthDownSample as RawShaderDef

export interface AoConfiguration {
  aoSamples: number
  aoRadius: number
  denoiseSamples: number
  denoiseRadius: number
  denoiseIterations: number
  distanceFalloff: number
  intensity: number
  gammaCorrection: boolean
  screenSpaceRadius: boolean
  halfRes: boolean
  depthAwareUpsampling: boolean
  transparencyAware: boolean
}

function generateHemisphereSamples(count: number): Vector3[] {
  const points: Vector3[] = []
  const invRoot = 1 / Math.sqrt(count)
  for (let k = 0; k < count; k++) {
    const theta = 2.399963 * k
    const r = Math.sqrt(k + 0.5) * invRoot
    const x = r * Math.cos(theta)
    const y = r * Math.sin(theta)
    const z = Math.sqrt(Math.max(0, 1 - (x * x + y * y)))
    points.push(new Vector3(x, y, z))
  }
  return points
}

function generateDenoiseSamples(count: number, rings: number): Vector2[] {
  const angleStep = (2 * Math.PI * rings) / count
  const step = 1 / count
  const samples: Vector2[] = []
  let radius = step
  let angle = 0
  for (let i = 0; i < count; i++) {
    samples.push(
      new Vector2(Math.cos(angle), Math.sin(angle)).multiplyScalar(Math.pow(radius, 0.75)),
    )
    radius += step
    angle += angleStep
  }
  return samples
}

function cloneUniforms(source: Record<string, { value: unknown }>): Record<string, { value: unknown }> {
  const out: Record<string, { value: unknown }> = {}
  for (const [key, entry] of Object.entries(source)) {
    const val = entry.value
    if (val instanceof Vector2 || val instanceof Vector3 || val instanceof Color) {
      out[key] = { value: val.clone() }
    } else if (Array.isArray(val)) {
      out[key] = { value: [] }
    } else {
      out[key] = { value: val }
    }
  }
  return out
}

/**
 * Lean depth-only N8AO pass driving the four CC0 GLSL shaders directly without
 * pulling in N8AOPass, neural denoise/upsample JSON models, or debug scaffolding.
 * Supports full-res and half-res depth-aware modes with `depthMips` disabled so
 * no 6-level float atlas is allocated per resize.
 */
export class AoPass implements PipelinePass {
  public enabled = true
  public readonly configuration: AoConfiguration

  private width = 1
  private height = 1
  private depthTexture: Texture | null = null
  private builtAoSamples = -1
  private builtDenoiseSamples = -1
  private builtHalfRes = false

  private aoSamplesVec: Vector3[] = []
  private denoiseSamplesVec: Vector2[] = []
  private readonly resolution = new Vector2(1, 1)
  private readonly halfResolution = new Vector2(1, 1)
  private readonly projViewMat = new Matrix4()
  private readonly aoColor = new Color(0, 0, 0)

  private readonly blueNoise: DataTexture
  private readTarget: WebGLRenderTarget
  private writeTarget: WebGLRenderTarget
  private depthDownsampleTarget: WebGLRenderTarget | null = null
  private depthDownsampleMat: ShaderMaterial | null = null

  private aoMat: ShaderMaterial | null = null
  private blurMat: ShaderMaterial | null = null
  private compositeMat: ShaderMaterial | null = null

  public constructor(
    _scene: Scene,
    private camera: PerspectiveCamera,
    private readonly blit: FullscreenBlit,
  ) {
    this.configuration = {
      aoSamples: 12,
      aoRadius: 0.005,
      denoiseSamples: 7,
      denoiseRadius: 12,
      denoiseIterations: 2,
      distanceFalloff: 1,
      intensity: 1.9,
      gammaCorrection: false,
      screenSpaceRadius: false,
      halfRes: false,
      depthAwareUpsampling: true,
      transparencyAware: false,
    }

    const noise = new DataTexture(blueNoiseBits, 128, 128)
    noise.colorSpace = NoColorSpace
    noise.wrapS = RepeatWrapping
    noise.wrapT = RepeatWrapping
    noise.minFilter = NearestFilter
    noise.magFilter = NearestFilter
    noise.needsUpdate = true
    this.blueNoise = noise

    this.readTarget = new WebGLRenderTarget(1, 1, {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      format: RGBAFormat,
    })
    this.writeTarget = new WebGLRenderTarget(1, 1, {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      format: RGBAFormat,
    })
  }

  public setCamera(camera: PerspectiveCamera): void {
    this.camera = camera
  }

  public setDepthTexture(depthTexture: Texture): void {
    this.depthTexture = depthTexture
  }

  public setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width))
    this.height = Math.max(1, Math.floor(height))
    this.resizeInternalTargets()
  }

  private resizeInternalTargets(): void {
    const iw = this.configuration.halfRes ? Math.max(1, Math.floor(this.width / 2)) : this.width
    const ih = this.configuration.halfRes ? Math.max(1, Math.floor(this.height / 2)) : this.height
    this.readTarget.setSize(iw, ih)
    this.writeTarget.setSize(iw, ih)
    if (this.depthDownsampleTarget !== null) {
      this.depthDownsampleTarget.setSize(iw, ih)
    }
  }

  private ensureMaterials(): void {
    const { aoSamples, denoiseSamples, halfRes } = this.configuration
    const halfChanged = halfRes !== this.builtHalfRes

    if (aoSamples !== this.builtAoSamples || halfChanged || this.aoMat === null) {
      this.builtAoSamples = aoSamples
      this.aoSamplesVec = generateHemisphereSamples(aoSamples)
      const fragmentShader = (halfRes ? '#define HALFRES\n' : '') +
        EffectShaderDef.fragmentShader
          .replace('16', String(aoSamples))
          .replace('16.0', `${aoSamples}.0`)
      this.aoMat?.dispose()
      this.aoMat = new ShaderMaterial({
        uniforms: cloneUniforms(EffectShaderDef.uniforms),
        vertexShader: EffectShaderDef.vertexShader,
        fragmentShader,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      })
    }

    if (denoiseSamples !== this.builtDenoiseSamples || this.blurMat === null) {
      this.builtDenoiseSamples = denoiseSamples
      this.denoiseSamplesVec = generateDenoiseSamples(denoiseSamples, 11)
      const fragmentShader = PoissonBlurDef.fragmentShader
        .replace('__N8AO_DENOISE_SAMPLES__', String(denoiseSamples))
        .replace('__N8AO_NEURAL_DENOISE__', '')
      this.blurMat?.dispose()
      this.blurMat = new ShaderMaterial({
        uniforms: cloneUniforms(PoissonBlurDef.uniforms),
        vertexShader: PoissonBlurDef.vertexShader,
        fragmentShader,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      })
    }

    if (halfChanged || this.compositeMat === null) {
      this.builtHalfRes = halfRes
      const fragmentShader = (halfRes ? '#define HALFRES\n' : '') +
        EffectCompositerDef.fragmentShader.replace('__N8AO_NEURAL_UPSAMPLE__', '')
      this.compositeMat?.dispose()
      this.compositeMat = new ShaderMaterial({
        uniforms: cloneUniforms(EffectCompositerDef.uniforms),
        vertexShader: EffectCompositerDef.vertexShader,
        fragmentShader,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      })

      if (halfRes) {
        const iw = Math.max(1, Math.floor(this.width / 2))
        const ih = Math.max(1, Math.floor(this.height / 2))
        this.depthDownsampleTarget?.dispose()
        const mrt = new WebGLRenderTarget(iw, ih, {
          count: 2,
          depthBuffer: false,
          stencilBuffer: false,
        })
        const t0 = mrt.textures[0]
        const t1 = mrt.textures[1]
        if (t0 !== undefined) {
          t0.format = RedFormat
          t0.type = FloatType
          t0.minFilter = NearestFilter
          t0.magFilter = NearestFilter
        }
        if (t1 !== undefined) {
          t1.format = RGBAFormat
          t1.type = HalfFloatType
          t1.minFilter = NearestFilter
          t1.magFilter = NearestFilter
        }
        this.depthDownsampleTarget = mrt

        this.depthDownsampleMat?.dispose()
        this.depthDownsampleMat = new ShaderMaterial({
          uniforms: cloneUniforms(DepthDownSampleDef.uniforms),
          vertexShader: DepthDownSampleDef.vertexShader,
          fragmentShader: DepthDownSampleDef.fragmentShader,
          depthWrite: false,
          depthTest: false,
          toneMapped: false,
        })
      } else {
        this.depthDownsampleTarget?.dispose()
        this.depthDownsampleTarget = null
        this.depthDownsampleMat?.dispose()
        this.depthDownsampleMat = null
      }
      this.resizeInternalTargets()
    }
  }

  public render(
    renderer: WebGLRenderer,
    inputBuffer: WebGLRenderTarget,
    outputBuffer: WebGLRenderTarget | null,
  ): void {
    if (this.depthTexture === null) return
    this.ensureMaterials()
    const aoMat = this.aoMat!
    const blurMat = this.blurMat!
    const compositeMat = this.compositeMat!

    const { halfRes, aoRadius, denoiseRadius, denoiseIterations, distanceFalloff, intensity, gammaCorrection, screenSpaceRadius } = this.configuration
    this.camera.updateMatrixWorld()
    this.resolution.set(this.width, this.height)
    const trueRadius = halfRes && screenSpaceRadius ? aoRadius * 0.5 : aoRadius
    const nowSec = performance.now() / 1000

    let downsampledDepth: Texture = this.depthTexture
    let downsampledNormal: Texture | null = null
    if (halfRes && this.depthDownsampleTarget !== null && this.depthDownsampleMat !== null) {
      const u = this.depthDownsampleMat.uniforms
      u['sceneDepth']!.value = this.depthTexture
      u['resolution']!.value = this.resolution
      u['near']!.value = this.camera.near
      u['far']!.value = this.camera.far
      u['projectionMatrixInv']!.value = this.camera.projectionMatrixInverse
      u['projMat']!.value = this.camera.projectionMatrix
      u['viewMatrixInv']!.value = this.camera.matrixWorld
      u['logDepth']!.value = false
      u['ortho']!.value = false
      this.blit.render(renderer, this.depthDownsampleMat, this.depthDownsampleTarget)
      downsampledDepth = this.depthDownsampleTarget.textures[0] ?? this.depthTexture
      downsampledNormal = this.depthDownsampleTarget.textures[1] ?? null
    }

    const au = aoMat.uniforms
    this.halfResolution.set(Math.max(1, Math.floor(this.width / 2)), Math.max(1, Math.floor(this.height / 2)))
    const activeRes = halfRes ? this.halfResolution : this.resolution
    au['sceneDiffuse']!.value = inputBuffer.texture
    au['sceneDepth']!.value = halfRes ? downsampledDepth : this.depthTexture
    au['sceneNormal']!.value = downsampledNormal
    au['projMat']!.value = this.camera.projectionMatrix
    au['viewMat']!.value = this.camera.matrixWorldInverse
    this.projViewMat.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    au['projViewMat']!.value = this.projViewMat
    au['projectionMatrixInv']!.value = this.camera.projectionMatrixInverse
    au['viewMatrixInv']!.value = this.camera.matrixWorld
    au['cameraPos']!.value = this.camera.position
    au['resolution']!.value = this.resolution
    au['time']!.value = nowSec
    au['samples']!.value = this.aoSamplesVec
    au['bluenoise']!.value = this.blueNoise
    au['radius']!.value = trueRadius
    au['distanceFalloff']!.value = distanceFalloff
    au['near']!.value = this.camera.near
    au['far']!.value = this.camera.far
    au['ortho']!.value = false
    au['screenSpaceRadius']!.value = screenSpaceRadius
    au['frame']!.value = 0
    this.blit.render(renderer, aoMat, this.writeTarget)

    const iters = Math.max(1, Math.floor(denoiseIterations))
    const bu = blurMat.uniforms
    const blurRadius = denoiseRadius * (halfRes ? 0.5 : 1)
    for (let i = 0; i < iters; i++) {
      const prevWrite = this.writeTarget
      this.writeTarget = this.readTarget
      this.readTarget = prevWrite
      bu['sceneDiffuse']!.value = inputBuffer.texture
      bu['sceneDepth']!.value = halfRes ? downsampledDepth : this.depthTexture
      bu['tDiffuse']!.value = this.readTarget.texture
      bu['projMat']!.value = this.camera.projectionMatrix
      bu['viewMat']!.value = this.camera.matrixWorldInverse
      bu['projectionMatrixInv']!.value = this.camera.projectionMatrixInverse
      bu['viewMatrixInv']!.value = this.camera.matrixWorld
      bu['cameraPos']!.value = this.camera.position
      bu['resolution']!.value = activeRes
      bu['time']!.value = nowSec
      bu['blueNoise']!.value = this.blueNoise
      bu['radius']!.value = blurRadius
      bu['worldRadius']!.value = trueRadius
      bu['index']!.value = i
      bu['poissonDisk']!.value = this.denoiseSamplesVec
      bu['distanceFalloff']!.value = distanceFalloff
      bu['near']!.value = this.camera.near
      bu['far']!.value = this.camera.far
      bu['screenSpaceRadius']!.value = screenSpaceRadius
      this.blit.render(renderer, blurMat, this.writeTarget)
    }

    const cu = compositeMat.uniforms
    cu['sceneDiffuse']!.value = inputBuffer.texture
    cu['sceneDepth']!.value = this.depthTexture
    cu['downsampledDepth']!.value = downsampledDepth
    cu['tDiffuse']!.value = this.writeTarget.texture
    cu['blueNoise']!.value = this.blueNoise
    cu['resolution']!.value = this.resolution
    cu['color']!.value = this.aoColor
    cu['projectionMatrixInv']!.value = this.camera.projectionMatrixInverse
    cu['intensity']!.value = intensity
    cu['renderMode']!.value = 0
    cu['gammaCorrection']!.value = gammaCorrection
    cu['ortho']!.value = false
    cu['near']!.value = this.camera.near
    cu['far']!.value = this.camera.far
    cu['screenSpaceRadius']!.value = screenSpaceRadius
    cu['radius']!.value = trueRadius
    cu['distanceFalloff']!.value = distanceFalloff
    cu['fog']!.value = false
    cu['transparencyAware']!.value = false
    cu['colorMultiply']!.value = true
    cu['aoTones']!.value = 0
    this.blit.render(renderer, compositeMat, outputBuffer)
  }

  public dispose(): void {
    this.blueNoise.dispose()
    this.readTarget.dispose()
    this.writeTarget.dispose()
    this.depthDownsampleTarget?.dispose()
    this.depthDownsampleMat?.dispose()
    this.aoMat?.dispose()
    this.blurMat?.dispose()
    this.compositeMat?.dispose()
  }
}
