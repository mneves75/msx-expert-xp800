import { fileURLToPath } from 'node:url'
import { packSmaa } from './tools/pack-smaa.mjs'
import { packLights } from './tools/pack-lights.mjs'
import { minifyGlslTemplates, packThreeShaders } from './tools/pack-shaders.mjs'
import { defineConfig } from 'vite'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

/**
 * The commit this build came from. scripts/release.sh exports RELEASE_COMMIT; any other
 * build asks Git, and a tree with tracked edits gets `-dirty` so scripts/verify-live.sh
 * can never mistake it for a pushed commit.
 */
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
  plugins: [{
    name: 'procedural-ao-noise',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === './BlueNoise.js' && importer?.includes('/n8ao/src/')) {
        return fileURLToPath(new URL('./src/textures/aoNoise.ts', import.meta.url))
      }
      if (importer?.includes('/n8ao/src/')) {
        if (id === './NeuralDenoise.js') return '\0n8ao-neural-denoise'
        if (id === './NeuralUpsample.js') return '\0n8ao-neural-upsample'
      }
    },
    load(id) {
      if (id === '\0n8ao-neural-denoise') {
        return [
          'export const neuralDenoiseModels = []',
          'export const neuralModelFor = () => null',
          'export const neuralDenoiseShaderFor = () => null',
          'export const neuralParameterCount = () => 0',
          'export const neuralSupportedAOSamples = [0, 0]',
          'export const neuralSupportedDenoiseSamples = [0, 0]',
        ].join('\n')
      }
      if (id === '\0n8ao-neural-upsample') {
        return 'export const neuralUpsampleModel = null\nexport const neuralUpsampleShader = ""'
      }
    },
  }, {
    name: 'pack-renderer-tables',
    apply: 'build',
    enforce: 'pre',
    transform(source, id) {
      // Keep line breaks around directives and interpolated shader chunks.
      if (id.endsWith('.ts') && source.includes('/* glsl */')) {
        return source.replace(/\/\* glsl \*\/\s*`[^`]*`/g, shader => minifyGlslTemplates(shader))
      }
      if (id.endsWith('/postprocessing/build/index.js')) {
        // Validate SMAA lookup shader SHA-256 before minifying template literals.
        return minifyGlslTemplates(packSmaa(source))
      }
      if (id.includes('/n8ao/src/') && id.endsWith('.js')) {
        return minifyGlslTemplates(source)
      }
      if (id.endsWith('/three/build/three.module.js')) {
        return packThreeShaders(source)
      }
      if (id.endsWith('/lights/RectAreaLightTexturesLib.js')) return packLights(source)
    },
  }, {
    name: 'build-version',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { name: 'application-version', content: version }, injectTo: 'head' },
      { tag: 'meta', attrs: { name: 'app-commit', content: appCommit() }, injectTo: 'head' },
    ],
  }],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    license: { fileName: 'licenses.md' },
    rollupOptions: {
      output: {
        // Measured A/B (tools/bench-load.mjs, 5 cold runs): 1 initial bundle + lazy
        // emulator chunk beats 2- and 3-chunk splits on combined wire bytes (286.8 kB /
        // 4 reqs vs 288.3 kB / 5 reqs and 289.0 kB / 6 reqs) and matches ready time.
      },
    },
  },
  server: {
    port: 5173,
    // Loopback by default: the dev server serves the whole project root, including
    // untracked scratch folders. Use `pnpm dev --host` to test on a phone over the LAN.
    /**
     * Under `MSX_CAPTURE=1` the HMR error dialog is suppressed. It exists so a
     * stale overlay can never composite itself into a captured frame — which is
     * exactly how half of a review round's shots ended up being a screenshot of
     * a parse error. The capture harness still aborts on console errors and on
     * a scene that never signals ready, so suppressing the dialog hides nothing.
     */
    hmr: { overlay: process.env['MSX_CAPTURE'] !== '1' },
  },
})
