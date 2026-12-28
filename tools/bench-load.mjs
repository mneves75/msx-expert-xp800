#!/usr/bin/env node
/**
 * Page-load benchmark — repeatable, cold-cache, tiered.
 *
 * "How fast does the page load" is four different questions, and answering them with
 * one number is how a project convinces itself it is fast. This tool separates them:
 *
 *  1. **shell**   — TTFB and `responseEnd` of the HTML document. Read this as a
 *                   **cold-connection first visit**: every iteration runs in a fresh
 *                   context, and Chromium scopes its socket pool to the context, so the
 *                   TCP and TLS handshakes are inside TTFB rather than amortised away.
 *                   That is the honest number for a first-time visitor, but it is NOT
 *                   server processing time — against a remote edge the handshakes are
 *                   usually the majority of it. To separate the two, decompose one
 *                   request with curl:
 *                     curl -o /dev/null -w 'tcp %{time_connect} tls %{time_appconnect} ttfb %{time_starttransfer}\n' <url>
 *  2. **document** — DOMContentLoaded and the `load` event: the shell plus every
 *                   render-blocking resource. DOMContentLoaded also waits for deferred
 *                   module evaluation; neither event proves the asynchronous 3D boot.
 *  3. **replica** — when Chromium paints the opening view, measured by Element Timing.
 *  4. **scene**   — `window.__msxReady`: the 3D scene actually built and
 *                   presented. This one is bounded by GPU work and cannot be compared to
 *                   an HTML page's load time.
 *
 * Conditions are held fixed across runs so two labels are comparable: same viewport, same
 * Chromium flags, a fresh incognito-equivalent context per iteration (cold HTTP cache and
 * cold module cache), sequential runs. The default benchmark discards a warm-up per
 * target for DNS and lazy initialization. --check-page includes the first run.
 *
 * A fresh context does not empty the shader cache: Chrome and the operating system keep
 * compiled shaders, so by default the scene tier is a **repeat visit**. `--cold-shaders`
 * measures a first one, where the driver has compiled nothing yet.
 *
 * Usage:
 *   node tools/bench-load.mjs                                   # local preview :4173
 *   node tools/bench-load.mjs --base https://example.workers.dev # the edge (authoritative)
 *   node tools/bench-load.mjs --runs 15 --label after-split
 *   node tools/bench-load.mjs --paths /,/nao-existe             # SPA fallback too
 *   node tools/bench-load.mjs --paths / --runs 5 --cold-shaders # first visit
 *   node tools/bench-load.mjs --check-page --no-scene --runs 2  # CI, every sample < 1 s
 *
 * Output: a table on stdout and `.scratch/bench/<label>.json` for A/B against a later run.
 */
import { launchBrowser, targetUrl } from './browser.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadavg, cpus } from 'node:os'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  if (i === -1) return fallback
  if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`--${name} requires a value`)
  return args[i + 1]
}
const has = (name) => args.includes(`--${name}`)
const positiveInteger = (name, fallback) => {
  const value = Number(flag(name, fallback))
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a positive integer`)
  return value
}

const BASE = flag('base', targetUrl('http://127.0.0.1:4173/')).replace(/\/+$/, '')
if (!['http:', 'https:'].includes(new URL(BASE).protocol)) throw new Error('--base must be HTTP(S)')
const PATHS = flag('paths', '/,/nao-existe-spa-fallback')
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean)
if (!PATHS.length || PATHS.some((path) => !path.startsWith('/') || path.startsWith('//'))) {
  throw new Error('--paths must contain same-origin absolute paths')
}
const RUNS = positiveInteger('runs', '10')
const LABEL = flag('label', 'bench')
if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(LABEL)) throw new Error('--label must be a filename component')
const OUT_DIR = resolve(flag('out', '.scratch/bench'))
const WIDTH = positiveInteger('width', '1440')
const HEIGHT = positiveInteger('height', '900')
const SCENE = !has('no-scene')
const CHECK_PAGE = has('check-page')
const GAME = has('game')
if (GAME && (!SCENE || WIDTH > 600)) throw new Error('--game needs the mobile HUD and a scene')
const SCENE_TIMEOUT = positiveInteger('scene-timeout', '30000')
const COLD_SHADERS = has('cold-shaders')
const HOST_LOAD_AT_START = loadavg()

const pct = (sorted, p) => {
  if (!sorted.length) return null
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]
}
const stats = (values) => {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  return {
    n: v.length,
    min: +v[0].toFixed(2),
    median: +pct(v, 50).toFixed(2),
    p95: +pct(v, 95).toFixed(2),
    max: +v[v.length - 1].toFixed(2),
  }
}

const browser = await launchBrowser([
    '--ignore-gpu-blocklist',
    '--hide-scrollbars',
    '--mute-audio',
])

/**
 * Runs in the page. Adds a constant that changes on every run to each shader's output, too small
 * to see but not removable by the compiler, so that no cache has the machine code for it.
 */
function makeShadersNew(salt) {
  const gl = WebGL2RenderingContext.prototype
  const { createShader, shaderSource } = gl
  const fragments = new WeakSet()
  let count = 0
  gl.createShader = function (type) {
    const shader = createShader.call(this, type)
    if (shader !== null && type === this.FRAGMENT_SHADER) fragments.add(shader)
    return shader
  }
  gl.shaderSource = function (shader, source) {
    const output = fragments.has(shader) ? /#define gl_FragColor (\w+)/.exec(source)?.[1] : 'gl_Position'
    if (output !== undefined) {
      const end = source.lastIndexOf('}')
      const tiny = `${(1 + salt + ++count / 1000).toFixed(7)}e-20`
      source = `${source.slice(0, end)} ${output}.x += ${output}.y * ${tiny};\n${source.slice(end)}`
    }
    return shaderSource.call(this, shader, source)
  }
}

/**
 * One cold-cache navigation. Returns the timing tiers in milliseconds relative to the
 * navigation start, plus the transferred byte counts that explain them.
 */
async function measure(url) {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
    bypassCSP: false,
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.identifier !== 'replica' || !entry.renderTime || !(entry.element instanceof HTMLImageElement)) continue
        if (entry.naturalWidth < innerWidth / 2 || entry.naturalHeight < innerHeight / 2) continue
        if ((entry.naturalHeight > entry.naturalWidth) !== (innerHeight > innerWidth)) continue
        const { width, height } = entry.intersectionRect
        if (width * height < innerWidth * innerHeight / 2) continue
        window.__replicaPaint = entry.renderTime
        observer.disconnect()
      }
    })
    observer.observe({ type: 'element', buffered: true })
  })
  if (COLD_SHADERS) await page.addInitScript(makeShadersNew, Math.random() * 8)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  // Await every size query before closing the context. Playwright reports
  // HTTP message sizes, excluding transport overhead and TLS negotiation.
  const origin = new URL(url).origin
  const sizes = []
  page.on('response', (response) => {
    const request = response.request()
    const type = request.resourceType()
    const sameOrigin = new URL(request.url()).origin === origin
    sizes.push(request.sizes().then(size => ({ type, size, sameOrigin }), error => ({ error })))
  })
  page.on('requestfailed', request => errors.push(request.failure()?.errorText))

  let sceneReadyMs = null
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 })
    const status = response?.status() ?? 0
    if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`)
    if (CHECK_PAGE) {
      await page.waitForFunction(() => window.__replicaPaint > 0, null, { timeout: 2000 })
        .catch(() => { throw new Error('opening view did not paint') })
      if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`)
    }

    if (SCENE) {
      sceneReadyMs = await page
        .evaluate(async (timeout) => {
          const deadline = performance.now() + timeout
          while (performance.now() < deadline) {
            if (window.__msxReady === true) {
              return performance.now()
            }
            await new Promise((r) => setTimeout(r, 16))
          }
          return null
        }, SCENE_TIMEOUT)
        .catch(() => null)
      if (sceneReadyMs === null) throw new Error(`scene did not become ready within ${SCENE_TIMEOUT} ms`)
      if (errors.length) throw new Error(`scene errors: ${errors.join(' | ')}`)
      if (!await page.evaluate(() => window.__msx?.engine?.isHealthy === true)) {
        throw new Error('render pipeline is not healthy')
      }
    }

    const nav = await page.evaluate(() => {
      const [entry] = performance.getEntriesByType('navigation')
      const paints = performance.getEntriesByType('paint')
      const fp = paints.find((p) => p.name === 'first-paint')
      const fcp = paints.find((p) => p.name === 'first-contentful-paint')
      if (!entry) return null
      return {
        ttfb: entry.responseStart - entry.startTime,
        responseEnd: entry.responseEnd - entry.startTime,
        domContentLoaded: entry.domContentLoadedEventEnd - entry.startTime,
        load: entry.loadEventEnd - entry.startTime,
        firstPaint: fp ? fp.startTime : null,
        firstContentfulPaint: fcp ? fcp.startTime : null,
        replicaPaint: window.__replicaPaint ?? null,
        transferSizeDocument: entry.transferSize,
        encodedDocument: entry.encodedBodySize,
      }
    })
    if (nav === null) throw new Error('navigation timing is unavailable')
    if (CHECK_PAGE && ![nav.load, nav.replicaPaint].every(ms => ms > 0 && ms < 1000)) {
      throw new Error(`expected < 1000 ms, load ${nav.load}, replica ${nav.replicaPaint}`)
    }

    let gameReady = null
    if (GAME) {
      const start = Date.now()
      await page.getByRole('button', { name: 'Jogar Super Cósmico' }).click()
      await page.waitForFunction(() => window.__msx.interactions.getState().emulator === 'webmsx')
      gameReady = Date.now() - start
    }
    const transfer = { document: 0, script: 0, stylesheet: 0, other: 0, total: 0, sent: 0, firstParty: 0, external: 0, requests: 0 }
    for (const { type, size, sameOrigin, error } of await Promise.all(sizes)) {
      if (error) throw error
      const bucket = ['document', 'script', 'stylesheet'].includes(type) ? type : 'other'
      const received = size.responseBodySize + size.responseHeadersSize
      const sent = size.requestBodySize + size.requestHeadersSize
      transfer[bucket] += received
      transfer.total += received
      transfer.sent += sent
      if (sameOrigin) transfer.firstParty += received + sent
      else transfer.external += received + sent
      transfer.requests++
    }
    if (!transfer.document || errors.length) throw new Error(errors.join(' | ') || 'Missing document transfer')
    transfer.combined = transfer.total + transfer.sent
    return { ok: true, status, ...nav, sceneReady: sceneReadyMs, gameReady, transfer }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  } finally {
    await context.close()
  }
}

const results = {}
/** Invalid samples are reported and fail the run instead of improving the median. */
let failedTargets = 0
for (const path of PATHS) {
  const url = `${BASE}${path}`
  // Warm-up: pays OS-level DNS and this process's lazy init, then is discarded.
  if (!CHECK_PAGE) await measure(url)

  const samples = []
  const rejected = []
  for (let i = 0; i < RUNS; i += 1) {
    const sample = await measure(url)
    if (!sample.ok) {
      console.error(`  ! ${url} run ${i + 1}: ${sample.error}`)
      rejected.push({ run: i + 1, error: sample.error })
      continue
    }
    samples.push(sample)
  }

  if (!samples.length) {
    // Sem isto, um servidor fora do ar sai com status 0 e um wrapper de CI lê a
    // medição como bem-sucedida — o modo de falha mais caro de uma ferramenta de
    // benchmark, porque some justamente quando algo já está quebrado.
    results[path] = { url, error: 'every run failed', rejected }
    failedTargets += 1
    continue
  }

  const first = samples[0]
  if (rejected.length) failedTargets += 1
  results[path] = {
    url,
    status: first.status,
    runs: samples.length,
    rejected,
    shell: {
      ttfb: stats(samples.map((s) => s.ttfb)),
      responseEnd: stats(samples.map((s) => s.responseEnd)),
    },
    document: {
      domContentLoaded: stats(samples.map((s) => s.domContentLoaded)),
      load: stats(samples.map((s) => s.load)),
    },
    scene: {
      firstPaint: stats(samples.map((s) => s.firstPaint)),
      firstContentfulPaint: stats(samples.map((s) => s.firstContentfulPaint)),
      replicaPaint: stats(samples.map((s) => s.replicaPaint)),
      msxReady: stats(samples.map((s) => s.sceneReady)),
    },
    gamePromotion: stats(samples.map(s => s.gameReady)),
    bytes: Object.fromEntries(Object.keys(first.transfer).map(key => [
      key, stats(samples.map(sample => sample.transfer[key])).median,
    ])),
  }
}

await browser.close()

const report = {
  label: LABEL,
  base: BASE,
  runs: RUNS,
  viewport: `${WIDTH}x${HEIGHT}`,
  measuredAt: new Date().toISOString(),
  sceneRequired: SCENE,
  coldShaders: COLD_SHADERS,
  game: GAME,
  host: { platform: process.platform, logicalCpus: cpus().length, loadAverageAtStart: HOST_LOAD_AT_START, loadAverageAtEnd: loadavg() },
  results,
}

await mkdir(OUT_DIR, { recursive: true })
const outPath = resolve(OUT_DIR, `${LABEL}.json`)
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`)

const row = (name, s) => (s ? `${name.padEnd(22)} med ${String(s.median).padStart(8)} ms   p95 ${String(s.p95).padStart(8)} ms   min ${String(s.min).padStart(8)} ms` : `${name.padEnd(22)} —`)

console.log(`\nbench-load · ${LABEL} · ${BASE} · ${RUNS} runs each, cold HTTP cache, ${COLD_SHADERS ? 'cold' : 'warm'} shader cache\n`)
for (const [path, r] of Object.entries(results)) {
  if (r.error) {
    console.log(`${path}  ✗ ${r.error}`)
    continue
  }
  console.log(`${path}  (HTTP ${r.status})`)
  console.log(`  ${row('shell TTFB', r.shell.ttfb)}`)
  console.log(`  ${row('shell responseEnd', r.shell.responseEnd)}`)
  console.log(`  ${row('DOMContentLoaded', r.document.domContentLoaded)}`)
  console.log(`  ${row('load event', r.document.load)}`)
  console.log(`  ${row('first paint', r.scene.firstPaint)}`)
  console.log(`  ${row('first contentful', r.scene.firstContentfulPaint)}`)
  console.log(`  ${row('replica paint', r.scene.replicaPaint)}`)
  console.log(`  ${row('__msxReady (scene)', r.scene.msxReady)}`)
  console.log(
    `  bytes  doc ${r.bytes.document}  js ${r.bytes.script}  css ${r.bytes.stylesheet}  other ${r.bytes.other}  received ${r.bytes.total} sent ${r.bytes.sent} combined ${r.bytes.combined} firstParty ${r.bytes.firstParty} external ${r.bytes.external} over ${r.bytes.requests} requests`
  )
  if (GAME) console.log(`  ${row('WebMSX promotion', r.gamePromotion)}`)
  console.log('')
}
console.log(`  shell = conexão fria: TTFB inclui os apertos de mão TCP/TLS, não é tempo de servidor.`)
console.log(`→ ${outPath}\n`)

if (failedTargets > 0) {
  console.error(`✗ ${failedTargets} de ${PATHS.length} alvos tiveram amostras inválidas.`)
  process.exitCode = 1
}
