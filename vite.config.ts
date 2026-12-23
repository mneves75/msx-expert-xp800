import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { packLights } from './tools/pack-lights.mjs'
import { dropUnusedBranches, findUnusedCode, wordsOf } from './tools/shrink.mjs'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}
const threeEntry = fileURLToPath(import.meta.resolve('three/src/Three.js'))
const aoNoisePath = fileURLToPath(new URL('./src/textures/aoNoise.ts', import.meta.url))

const UNUSED_SHADER_LIBS = new Set([
  'meshlambert.glsl.js',
  'meshphong.glsl.js',
  'meshtoon.glsl.js',
  'meshmatcap.glsl.js',
  'meshnormal.glsl.js',
  'points.glsl.js',
  'linedashed.glsl.js',
  'sprite.glsl.js',
  'equirect.glsl.js',
  'distanceRGBA.glsl.js',
  'shadow.glsl.js',
  'background.glsl.js',
  'backgroundCube.glsl.js',
])

// Never stub aomap_* or sheen_* — models actively use both features.
const UNUSED_SHADER_CHUNKS = new Set([
  'transmission_fragment.glsl.js',
  'transmission_pars_fragment.glsl.js',
  'iridescence_fragment.glsl.js',
  'iridescence_pars_fragment.glsl.js',
  'anisotropy_fragment.glsl.js',
  'anisotropy_pars_fragment.glsl.js',
  'skinbase_vertex.glsl.js',
  'skinning_vertex.glsl.js',
  'skinning_pars_vertex.glsl.js',
  'skinnormal_vertex.glsl.js',
  'morphtarget_vertex.glsl.js',
  'morphtarget_pars_vertex.glsl.js',
  'morphnormal_vertex.glsl.js',
  'morphcolor_vertex.glsl.js',
  'morphinstance_vertex.glsl.js',
  'fog_fragment.glsl.js',
  'fog_pars_fragment.glsl.js',
  'fog_vertex.glsl.js',
  'fog_pars_vertex.glsl.js',
  'clipping_planes_fragment.glsl.js',
  'clipping_planes_pars_fragment.glsl.js',
  'clipping_planes_vertex.glsl.js',
  'clipping_planes_pars_vertex.glsl.js',
  'logdepthbuf_fragment.glsl.js',
  'logdepthbuf_pars_fragment.glsl.js',
  'logdepthbuf_vertex.glsl.js',
  'logdepthbuf_pars_vertex.glsl.js',
  'bumpmap_pars_fragment.glsl.js',
  'displacementmap_vertex.glsl.js',
  'displacementmap_pars_vertex.glsl.js',
  'lightmap_pars_fragment.glsl.js',
  'alphamap_fragment.glsl.js',
  'alphamap_pars_fragment.glsl.js',
  'gradientmap_pars_fragment.glsl.js',
  'lights_lambert_fragment.glsl.js',
  'lights_lambert_pars_fragment.glsl.js',
  'lights_phong_fragment.glsl.js',
  'lights_phong_pars_fragment.glsl.js',
  'lights_toon_fragment.glsl.js',
  'lights_toon_pars_fragment.glsl.js',
  'specularmap_fragment.glsl.js',
  'specularmap_pars_fragment.glsl.js',
  'envmap_fragment.glsl.js',
  'envmap_pars_fragment.glsl.js',
  'envmap_vertex.glsl.js',
  'envmap_pars_vertex.glsl.js',
  'lightprobes_pars_fragment.glsl.js',
])

const THREE_MODULE_STUBS = new Map<string, string>([
  [
    'WebXRManager.js',
    'export class WebXRManager { enabled=false; isPresenting=false; cameraAutoUpdate=true; addEventListener(){} removeEventListener(){} setAnimationLoop(){} updateCamera(){} getCamera(){return null} getEnvironmentBlendMode(){} hasDepthSensing(){return false} getDepthSensingMesh(){return null} dispose(){} }',
  ],
  [
    'WebGLClipping.js',
    'export function WebGLClipping(){ return { uniform:{value:null,needsUpdate:false}, numPlanes:0, numIntersection:0, init(){return false}, beginShadows(){}, endShadows(){}, setGlobalState(){}, setState(){} } }',
  ],
  ['WebGLMorphtargets.js', 'export function WebGLMorphtargets(){ return { update(){} } }'],
  ['WebGLCubeMaps.js', 'export function WebGLCubeMaps(){ return { get(t){return t}, dispose(){} } }'],
  [
    'WebGLUniformsGroups.js',
    'export function WebGLUniformsGroups(){ return { bind(){}, update(){}, onFrameStart(){}, dispose(){} } }',
  ],
  ['MeshDistanceMaterial.js', 'export class MeshDistanceMaterial {}'],
  ['ArrayCamera.js', 'export class ArrayCamera {}'],
  [
    'FrustumArray.js',
    'export class FrustumArray { setFromArrayCamera(){} intersectsObject(){return true} intersectsSprite(){return true} }',
  ],
  ['ImageUtils.js', 'export class ImageUtils { static getDataURL(){ return "" } }'],
  ['Loader.js', 'export class Loader {}'],
  ['LoadingManager.js', 'export class LoadingManager {} export const DefaultLoadingManager = {}'],
])

// The browser checks reach into `window.__msx`, so what they call is in use too.
const toolsDir = new URL('./tools/', import.meta.url)
const toolSources = readdirSync(toolsDir)
  .filter((name) => name.endsWith('.mjs'))
  .map((name) => readFileSync(new URL(name, toolsDir), 'utf8'))

const VIRTUAL_PREFIX = '\0msx-stub:'

/**
 * Minifies a GLSL body while preserving preprocessor lines and JS `${...}`
 * template interpolations verbatim.
 */
function minifyGlslBody(body: string): string {
  const placeholders: string[] = []
  const masked = body.replace(/\$\{[^}]*\}/g, (expr) => {
    const id = `__MSX_EXPR_${placeholders.length}__`
    placeholders.push(expr)
    return id
  })
  const compacted = masked
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/[ \t]+/g, ' ').trim()
      if (!trimmed) return ''
      if (trimmed.startsWith('#')) return trimmed
      return trimmed.replace(/\s*([{}();,=+\-*/<>!&|?:])\s*/g, '$1')
    })
    .filter(Boolean)
    .join('\n')
  return compacted.replace(/__MSX_EXPR_(\d+)__/g, (_, idx) => placeholders[Number(idx)] ?? '')
}

function appCommit(): string {
  const fromRelease = process.env['RELEASE_COMMIT']?.trim()
  if (fromRelease) return fromRelease
  const git = (...args: string[]): string =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const head = git('rev-parse', 'HEAD')
    return git('status', '--porcelain', '--untracked-files=no') === '' ? head : `${head}-dirty`
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  optimizeDeps: { exclude: ['n8ao'] },
  plugins: [
    {
      name: 'procedural-ao-noise',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id === './BlueNoise.js' && importer?.includes('/n8ao/src/')) {
          return aoNoisePath
        }
        if (id === './DepthMipAtlas.js' && importer?.includes('/n8ao/src/EffectShader.js')) {
          return `${VIRTUAL_PREFIX}n8ao-depth-mip`
        }
        return null
      },
      load(id) {
        if (id === `${VIRTUAL_PREFIX}n8ao-depth-mip`) {
          return 'export const DEPTH_MIP_LEVELS = 6; export const DEPTH_MIP_BIAS = 4;'
        }
        return null
      },
    },
    {
      name: 'trim-three-and-shaders',
      apply: 'build',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id === 'three') return threeEntry
        if (importer?.includes('/three/src/')) {
          const base = id.split('/').pop() ?? ''
          if (THREE_MODULE_STUBS.has(base)) return `${VIRTUAL_PREFIX}three:${base}`
        }
        if (importer?.includes('/three/src/renderers/shaders/')) {
          const base = id.split('/').pop() ?? ''
          if (UNUSED_SHADER_LIBS.has(base)) return `${VIRTUAL_PREFIX}empty-shader-lib`
          if (UNUSED_SHADER_CHUNKS.has(base)) return `${VIRTUAL_PREFIX}empty-chunk`
        }
        return null
      },
      load(id) {
        if (!id.startsWith(VIRTUAL_PREFIX)) return null
        const key = id.slice(VIRTUAL_PREFIX.length)
        if (key === 'empty-shader-lib') {
          return 'export const vertex = ""; export const fragment = "";'
        }
        if (key === 'empty-chunk') {
          return 'export default "";'
        }
        if (key.startsWith('three:')) {
          return THREE_MODULE_STUBS.get(key.slice('three:'.length)) ?? null
        }
        return null
      },
      transform(source, id) {
        if (id.endsWith('/three/src/extras/core/CurvePath.js')) {
          return source.replace(
            "import * as Curves from '../curves/Curves.js';",
            "import { LineCurve } from '../curves/LineCurve.js'; const Curves = { LineCurve };",
          )
        }
        if (id.endsWith('/three/src/math/Color.js')) {
          return source.replace(/const _colorKeywords = \{[\s\S]*?\};/, 'const _colorKeywords = {};')
        }
        if (id.endsWith('/lights/RectAreaLightTexturesLib.js')) {
          return packLights(source)
        }
        if (
          (id.endsWith('.ts') && source.includes('/* glsl */')) ||
          (id.includes('/three/src/renderers/shaders/') && id.endsWith('.glsl.js')) ||
          (id.includes('/n8ao/src/') && id.endsWith('.js'))
        ) {
          return source.replace(/\/\* glsl \*\/\s*`([\s\S]*?)`/g, (_, body: string) => {
            return '`\n' + dropUnusedBranches(minifyGlslBody(body)) + '\n`'
          })
        }
        return null
      },
    },
    {
      name: 'drop-unused-code',
      apply: 'build',
      renderChunk(code, chunk, _options, { chunks }) {
        const others = Object.values(chunks).filter(({ fileName }) => fileName !== chunk.fileName)
        const elsewhere = others.flatMap(({ modules }) => Object.values(modules).map((module) => module.code ?? ''))
        let kept = ''
        let at = 0
        for (const { start, end } of findUnusedCode(this.parse(code), wordsOf([...elsewhere, ...toolSources].join('\n')))) {
          kept += code.slice(at, start)
          at = end
        }
        return { code: kept + code.slice(at), map: null }
      },
    },
    {
      name: 'build-version',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          return {
            html: html.replace(/<!--[\s\S]*?-->/g, '').replace(/\n\s*\n+/g, '\n'),
            tags: [
              { tag: 'meta', attrs: { name: 'application-version', content: version }, injectTo: 'head' },
              { tag: 'meta', attrs: { name: 'app-commit', content: appCommit() }, injectTo: 'head' },
            ],
          }
        },
      },
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          const entry = bundle['licenses.md']
          if (!entry || entry.type !== 'asset') return
          const notice = [
            '',
            '## SMAA — Subpixel Morphological Antialiasing (MIT)',
            '',
            'Copyright (C) 2013 Jorge Jimenez (jorge@iryoku.com)',
            'Copyright (C) 2013 Jose I. Echevarria (joseignacioechevarria@gmail.com)',
            'Copyright (C) 2013 Belen Masia (bmasia@unizar.es)',
            'Copyright (C) 2013 Fernando Navarro (fernandn@microsoft.com)',
            'Copyright (C) 2013 Diego Gutierrez (diegog@unizar.es)',
            '',
            'Permission is hereby granted, free of charge, to any person obtaining a copy of',
            'this software and associated documentation files (the "Software"), to deal in',
            'the Software without restriction, including without limitation the rights to',
            'use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies',
            'of the Software, and to permit persons to whom the Software is furnished to',
            'do so, subject to the following conditions:',
            '',
            'The above copyright notice and this permission notice shall be included in',
            'all copies or substantial portions of the Software.',
            '',
            'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
            'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
            'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
            'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
            'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
            'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
            'SOFTWARE.',
            '',
          ].join('\n')
          entry.source = `${typeof entry.source === 'string' ? entry.source : new TextDecoder().decode(entry.source)}${notice}`
        },
      },
    },
  ],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    license: { fileName: 'licenses.md' },
  },
  server: {
    port: 5173,
    hmr: { overlay: process.env['MSX_CAPTURE'] !== '1' },
  },
})
