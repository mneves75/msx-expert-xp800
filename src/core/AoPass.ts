import {
  DataTexture,
  FloatType,
  NearestFilter,
  RedFormat,
  RepeatWrapping,
  UnsignedByteType,
  type IUniform,
  type PerspectiveCamera,
  type ShaderMaterial,
  type Texture,
  type WebGLRenderTarget,
} from 'three'
import { EffectShader } from 'n8ao/src/EffectShader.js'
import { PoissionBlur } from 'n8ao/src/PoissionBlur.js'
import { EffectCompositer } from 'n8ao/src/EffectCompositer.js'
import { DepthDownSample } from 'n8ao/src/DepthDownSample.js'
import blueNoiseBits from '../textures/aoNoise'
import type { Compositor, Pass } from './Compositor'

export interface AoSettings {
  readonly samples: number
  readonly denoiseSamples: number
  readonly halfResolution: boolean
  /** Metres. */
  readonly radius: number
  readonly intensity: number
}

/** Unit vectors over the hemisphere, three numbers each. */
function hemisphere(count: number): number[] {
  const points: number[] = []
  const invRoot = 1 / Math.sqrt(count)
  for (let k = 0; k < count; k++) {
    const theta = 2.399963 * k
    const r = Math.sqrt(k + 0.5) * invRoot
    const x = r * Math.cos(theta)
    const y = r * Math.sin(theta)
    points.push(x, y, Math.sqrt(Math.max(0, 1 - (x * x + y * y))))
  }
  return points
}

/** Points along an 11-turn spiral over the unit disk, two numbers each. */
function spiral(count: number): number[] {
  const angleStep = (2 * Math.PI * 11) / count
  const step = 1 / count
  const points: number[] = []
  let radius = step
  let angle = 0
  for (let i = 0; i < count; i++) {
    const r = Math.pow(radius, 0.75)
    points.push(Math.cos(angle) * r, Math.sin(angle) * r)
    radius += step
    angle += angleStep
  }
  return points
}

/** Half-size depth and normals for the half-resolution mode. */
function downsampledTarget(compositor: Compositor): WebGLRenderTarget {
  const target = compositor.target(1, { count: 2, minFilter: NearestFilter, magFilter: NearestFilter })
  const depth = target.textures[0]!
  depth.format = RedFormat
  depth.type = FloatType
  return target
}

/**
 * Ambient occlusion from depth alone: N8AO's four CC0 shaders without N8AOPass, its neural
 * models or its six-level depth atlas. The shaders' own uniforms supply every value not set here.
 */
export function createAoPass(
  compositor: Compositor,
  camera: PerspectiveCamera,
  depth: Texture | null,
  { samples, denoiseSamples, halfResolution, radius, intensity }: AoSettings,
): Pass {
  const noise = new DataTexture(blueNoiseBits, 128, 128)
  noise.wrapS = noise.wrapT = RepeatWrapping
  noise.needsUpdate = true

  const half = halfResolution ? downsampledTarget(compositor) : null
  const first = compositor.target(half ? 1 : 0, { type: UnsignedByteType })
  const second = compositor.target(half ? 1 : 0, { type: UnsignedByteType })
  const [workDepth, workNormal] = half?.textures ?? [depth]
  const define = half ? '#define HALFRES\n' : ''

  const material = (shader: typeof EffectShader, fragment: string, uniforms: Record<string, IUniform>): ShaderMaterial =>
    compositor.material(shader.vertexShader, fragment, {
      ...shader.uniforms,
      ...compositor.uniforms,
      sceneDepth: { value: workDepth },
      projMat: { value: camera.projectionMatrix },
      projectionMatrixInv: { value: camera.projectionMatrixInverse },
      near: { value: camera.near },
      far: { value: camera.far },
      ...uniforms,
    })

  const downsample = material(DepthDownSample, DepthDownSample.fragmentShader, { sceneDepth: { value: depth } })
  const occlusion = material(
    EffectShader,
    define + EffectShader.fragmentShader.replace('16', `${samples}`).replace('16.0', `${samples}.0`),
    {
      sceneDiffuse: compositor.uniforms.inputBuffer,
      sceneNormal: { value: workNormal ?? null },
      samples: { value: hemisphere(samples) },
      bluenoise: { value: noise },
      radius: { value: radius },
    },
  )
  const index = { value: 0 }
  const blur = material(
    PoissionBlur,
    PoissionBlur.fragmentShader
      .replace('__N8AO_DENOISE_SAMPLES__', `${denoiseSamples}`)
      .replace('__N8AO_NEURAL_DENOISE__', ''),
    {
      tDiffuse: compositor.uniforms.inputBuffer,
      blueNoise: { value: noise },
      radius: { value: half ? 6 : 12 },
      worldRadius: { value: radius },
      index,
      poissonDisk: { value: spiral(denoiseSamples) },
    },
  )
  const composite = material(
    EffectCompositer,
    define + EffectCompositer.fragmentShader.replace('__N8AO_NEURAL_UPSAMPLE__', ''),
    {
      sceneDiffuse: compositor.uniforms.inputBuffer,
      sceneDepth: { value: depth },
      downsampledDepth: { value: workDepth },
      tDiffuse: { value: first.texture },
      blueNoise: { value: noise },
      radius: { value: radius },
      intensity: { value: intensity },
    },
  )

  let cachedDepth: number | undefined
  return {
    enabled: true,
    render(input, output, depthRevision) {
      if (depthRevision === undefined || depthRevision !== cachedDepth) {
        if (half) compositor.draw(downsample, input, half)
        compositor.draw(occlusion, input, first)
        index.value = 0
        compositor.draw(blur, first, second)
        index.value = 1
        compositor.draw(blur, second, first)
        cachedDepth = depthRevision
      }
      compositor.draw(composite, input, output)
    },
  }
}
