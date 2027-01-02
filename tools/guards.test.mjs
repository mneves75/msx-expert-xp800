import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'
import { experimental_readRawConfig } from 'wrangler'
import { parseAst } from 'vite'
import { checkDeploymentHeaders } from './deployment-headers.mjs'
import { assertScreenEvidence, CaptureAbort } from './capture-guard.mjs'
import { targetUrl, WEBMSX_INTEGRITY, WEBMSX_URL } from './browser.mjs'
import { buildSmaaAreaData, buildSmaaSearchData } from '../src/core/smaaTables.ts'
import { packLights } from './pack-lights.mjs'
import { dropUnusedBranches, findUnusedMembers, UNUSED_SHADER_FEATURES } from './shrink.mjs'

test('procedural SMAA tables and packed area-light tables preserve expected digests and shrink', () => {
  const areaHash = createHash('sha256').update(buildSmaaAreaData().subarray(0, 96 * 160 * 4)).digest('hex')
  assert.equal(areaHash, 'c5da4337731ccdd5155c20ba3946c11e622b82d878883f38a949c02f16d88a7c')

  const search = buildSmaaSearchData()
  const searchR = Uint8Array.from({ length: 64 * 16 }, (_, i) => search[i * 4] ?? 0)
  const searchHash = createHash('sha256').update(searchR).digest('hex')
  assert.equal(searchHash, '43c2810243f966be80604d86b284a08ef765b26ff10a9af9d0d4d8dc2c3b6cd6')

  const lights = readFileSync(new URL(import.meta.resolve('three/addons/lights/RectAreaLightTexturesLib.js')), 'utf8')
  assert.ok(packLights(lights).length < lights.length / 6)
  assert.throws(() => packLights(lights.replace('const LTC_MAT_1', 'const UNKNOWN')), /area light/i)
})

test('removing unused shader branches never changes what a used combination of switches compiles', () => {
  // What a shader compiler keeps when only `on` is defined.
  const preprocess = (source, on) => {
    const levels = []
    return source.split('\n').filter((line) => {
      const [, word, condition = ''] = /^#(if|ifdef|ifndef|elif|else|endif)\b ?(.*)$/.exec(line) ?? []
      const holds = () => {
        const test = word === 'ifdef' ? `defined(${condition})` : word === 'ifndef' ? `!defined(${condition})` : condition
        return Function(`return ${test.replace(/defined\((\w+)\)/g, (_, name) => on.has(name)).replace(/\bN\b/g, '3')}`)()
      }
      if (word === undefined) return levels.every(({ active }) => active)
      if (word === 'endif') levels.pop()
      else if (word === 'else' || word === 'elif') {
        const level = levels.at(-1)
        assert.ok(!level.closed, 'a branch follows #else')
        level.closed = word === 'else'
        level.active = !level.done && (level.closed || holds())
        level.done ||= level.active
      } else {
        const active = holds()
        levels.push({ active, done: active })
      }
      return false
    }).join('\n')
  }
  let seed = 1
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n
  const unused = [...UNUSED_SHADER_FEATURES]
  const name = () => (random(2) ? 'ABC'[random(3)] : unused[random(unused.length)])
  const condition = (depth = 0) => {
    if (depth > 2 || random(3) === 0) return random(5) === 0 ? `N > ${random(6)}` : `${random(2) ? '!' : ''}defined(${name()})`
    return `${random(2) ? '!' : ''}(${condition(depth + 1)} ${random(2) ? '&&' : '||'} ${condition(depth + 1)})`
  }
  let line = 0
  const shader = (depth = 0) => Array.from({ length: 1 + random(3) }, () => {
    if (depth > 3 || random(2)) return `line${line++};`
    const open = [`#ifdef ${name()}`, `#ifndef ${name()}`, `#if ${condition()}`][random(3)]
    const middle = Array.from({ length: random(3) }, () => `#elif ${condition()}\n${shader(depth + 1)}`)
    return [open, shader(depth + 1), ...middle, ...(random(2) ? ['#else', shader(depth + 1)] : []), '#endif'].join('\n')
  }).join('\n')
  let removed = 0
  for (let round = 0; round < 150; round++) {
    const source = shader()
    const reduced = dropUnusedBranches(source)
    removed += source.length - reduced.length
    for (let mask = 0; mask < 8; mask++) {
      const on = new Set([...'ABC'].filter((_, bit) => mask & (1 << bit)))
      assert.equal(preprocess(reduced, on), preprocess(source, on), source)
    }
  }
  assert.ok(removed > 3_000)
  assert.throws(() => dropUnusedBranches('#ifdef A\nx;'), /#endif/)
  assert.throws(() => dropUnusedBranches('x;\n#endif'), /#if/)
})

test('unused members are found by reachability, and anything mentioned in text stays', () => {
  const source = `
    class Part {
      used() { this.chained() }
      chained() {}
      orphan() { this.onlyFromOrphan() }
      onlyFromOrphan() {}
      ['computed']() {}
      toJSON() {}
      byText() {}
      byTool() {}
    }
    function Renderer() {
      this.draw = function () {}
      this.unusedDraw = function () { this.onlyFromUnused() }
      this.onlyFromUnused = () => {}
      this.state = createState()
    }
    new Part().used(); new Renderer().draw(); globalThis['x'] = 'part.byText()'`
  const unused = findUnusedMembers(parseAst(source), ['byTool'])
  assert.deepEqual(unused.map(({ name }) => name), ['orphan', 'onlyFromOrphan', 'unusedDraw', 'onlyFromUnused'])
  assert.match(source.slice(unused[0].start, unused[0].end), /^orphan\(\) \{.*\}$/)
  assert.match(source.slice(unused[2].start, unused[2].end), /^this\.unusedDraw = .*\}$/)
  for (const hidden of ["part['on' + name]()", 'part[`on${name}`]()']) {
    assert.throws(() => findUnusedMembers(parseAst(hidden), []), /run time/)
  }
})

// The deployed file: the build rewrites public/_headers.
const headerText = readFileSync(new URL('../dist/_headers', import.meta.url), 'utf8')
const headers = Object.fromEntries([...headerText.matchAll(/^  ([\w-]+): (.+)$/gm)]
  .map(([, name, value]) => [name.toLowerCase(), value]))
const valid = (candidate) => checkDeploymentHeaders(candidate).every((check) => check.pass)

test('deployment headers accept current policy and reject missing/broadened grants', () => {
  assert.equal(valid(headers), true)
  assert.equal(valid({ ...headers, 'content-security-policy': headers['content-security-policy']
    .replace('script-src ', 'ScRiPt-SrC ') }), true)
  for (const csp of [
    '',
    "default-src * 'unsafe-eval'; object-src 'none'; frame-ancestors 'none'",
    headers['content-security-policy'].replace("connect-src 'self'", "connect-src *"),
    headers['content-security-policy'].replace(/script-src [^;]+;/, ''),
    headers['content-security-policy'] + '; script-src-elem *',
    "SCRIPT-SRC * 'unsafe-inline' 'unsafe-eval'; " + headers['content-security-policy'],
    headers['content-security-policy'] + '; ScRiPt-SrC-ElEm *',
    headers['content-security-policy'].replace(/(default-src|script-src)([^;]*);/g, '$1$2\u00a0;'),
    headers['content-security-policy'].replace(/(default-src|script-src)/g, '\v$1'),
    headers['content-security-policy'].replace(/https:\/\/cdn\.jsdelivr\.net\/[^;]+/, 'https://cdn.jsdelivr.net'),
    headers['content-security-policy'] + '; frame-src *',
    headers['content-security-policy'] + '; Child-Src *',
    headers['content-security-policy'] + '; media-src https:',
    headers['content-security-policy'] + '; constructor *',
    headers['content-security-policy'] + '; __proto__ *',
    headers['content-security-policy'] + '; toString *',
  ]) assert.equal(valid({ ...headers, 'content-security-policy': csp }), false, csp)
  for (const broken of [
    { 'strict-transport-security': 'max-age=0' },
    { 'strict-transport-security': 'max-age=63072000' },
    { 'referrer-policy': 'unsafe-url' },
    { 'cross-origin-opener-policy': undefined },
    { 'cross-origin-resource-policy': 'cross-origin' },
    { 'permissions-policy': 'geolocation=(), microphone=(), payment=()' },
    { 'permissions-policy': 'geolocation=(), microphone=(), camera=(), payment=(), geolocation=(self)' },
    { 'permissions-policy': 'geolocation=(), microphone=(), camera=(), payment=(), fullscreen=(*)' },
    { 'permissions-policy': 'geolocation=(), microphone=(), camera=(), payment=(), usb=(*)' },
  ]) assert.equal(valid({ ...headers, ...broken }), false, JSON.stringify(broken))
})

test('screen evidence requires a real visible subject, not just a healthy page', () => {
  const options = { enabled: true, required: true, minCoverage: 0.04, minMean: 60, minP99: 100 }
  const lit = { coverage: 0.2, mean: 80, p99: 140 }
  assert.equal(assertScreenEvidence(lit, options), true)
  const front = { coverage: 0.0299, mean: 112.09, p99: 199 }
  assert.equal(assertScreenEvidence(front, { ...options, minCoverage: 0.02 }), true)
  assert.throws(() => assertScreenEvidence({ ...front, mean: 9, p99: 12 }, { ...options, minCoverage: 0.02 }), CaptureAbort)
  assert.throws(() => assertScreenEvidence(null, options), CaptureAbort)
  assert.throws(() => assertScreenEvidence({ ...lit, coverage: 0 }, options), CaptureAbort)
  assert.throws(() => assertScreenEvidence({ ...lit, mean: 9, p99: 12 }, options), CaptureAbort)
  assert.throws(() => assertScreenEvidence({ ...lit, mean: NaN }, options), CaptureAbort)
  assert.equal(assertScreenEvidence(null, { ...options, enabled: false }), false)
  assert.equal(assertScreenEvidence({ ...lit, coverage: 0.01 }, { ...options, required: false }), false)
})

test('an explicit target URL beats an exported MSX_URL', () => {
  const previous = process.env.MSX_URL
  process.env.MSX_URL = 'http://127.0.0.1:5174/'
  try {
    // Release checks run `probe-game.mjs <staging>`; testing the local server instead
    // would approve the wrong deployment.
    assert.equal(targetUrl(undefined, 'https://staging.example/'), 'https://staging.example/')
    assert.equal(targetUrl(), 'http://127.0.0.1:5174/')
    assert.throws(() => targetUrl(undefined, 'file:///etc/hosts'))
  } finally {
    if (previous === undefined) delete process.env.MSX_URL
    else process.env.MSX_URL = previous
  }
})

test('the built page names the commit it was built from', () => {
  // A static page has no /health endpoint, so the served commit travels in the HTML.
  // Run after `pnpm build`; scripts/release.sh exports RELEASE_COMMIT for the same build.
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
  const meta = (name) => html.match(new RegExp(`<meta[^>]*name="${name}"[^>]*content="([^"]*)"`))?.[1]
  const commit = meta('app-commit')
  assert.match(commit ?? '', /^[0-9a-f]{40}(-dirty)?$/)
  const expected = process.env.RELEASE_COMMIT?.trim()
  if (expected) assert.equal(commit, expected)
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(meta('application-version'), version)
})

test('the emulator can load: its address and hash agree with the policy and the checks', () => {
  // A mismatch leaves the visitor on BASIC without an error, and every offline check still passes.
  const bridge = readFileSync(new URL('../src/emulator/WebMsxBridge.ts', import.meta.url), 'utf8')
  assert.ok(bridge.includes(`'${WEBMSX_URL}'`) && bridge.includes(`'${WEBMSX_INTEGRITY}'`))
})

test('only files the build emitted are cached for a year', () => {
  const cached = [...headerText.matchAll(/^(\/\S*)\n {2}Cache-Control: .*immutable$/gm)].map(([, path]) => path)
  const emitted = readdirSync(new URL('../dist/assets/', import.meta.url)).map((name) => `/assets/${name}`)
  assert.deepEqual(cached.sort(), emitted.sort())
})

test('production owns the custom domain and staging stays closed outside a release', () => {
  const { rawConfig: production } = experimental_readRawConfig({ config: 'wrangler.jsonc' })
  const stage = production.env.staging
  const { name, homepage } = JSON.parse(readFileSync('package.json'))
  assert.equal(production.name, name)
  assert.deepEqual(production.routes, [{ pattern: new URL(homepage).hostname, custom_domain: true }])
  assert.equal(production.workers_dev, true)
  assert.equal(production.preview_urls, false)
  assert.equal(production.assets.not_found_handling, 'single-page-application')
  assert.equal(stage.name, `${name}-staging`)
  assert.deepEqual(stage.routes, [])
  assert.equal(stage.workers_dev, false)
  assert.equal(stage.preview_urls, false)
  assert.deepEqual(stage.triggers.crons, [])
})

test('the entire distribution fits the compressed budget', () => {
  const files = readdirSync('dist', { recursive: true, withFileTypes: true }).filter(file => file.isFile())
  const bytes = files.reduce((sum, file) => sum + gzipSync(readFileSync(`${file.parentPath}/${file.name}`)).length, 0)
  assert.ok(bytes > 0 && bytes < 3_000_000, `${bytes} gzip bytes`)
})

test('the verification ledger and current instructions follow the package and tools', () => {
  const pkg = JSON.parse(readFileSync('package.json'))
  assert.equal(JSON.parse(readFileSync('tests.json')).version, pkg.version)
  const root = new URL('../', import.meta.url)
  for (const file of globSync(['*.md', 'docs/*.md', 'reference/raw/*.md', '.github/**/*.md'])) {
    const doc = readFileSync(file, 'utf8')
    const url = new URL(file, root)
    for (const [, path] of doc.matchAll(/\]\(([^)\s#]+)(?:#[^)]+)?\)/g)) {
      const link = new URL(path, url)
      if (link.protocol === 'file:') assert.ok(existsSync(link), `${file} links to missing ${path}`)
    }
    if (['CHANGELOG.md', 'progress.md', 'docs/PERF-SPEC.md', 'docs/performance.md'].includes(file)) continue
    for (const [, command] of doc.matchAll(/(?:^`?|`)pnpm ([\w:-]+)/gm)) {
      if (['add', 'install', 'audit', 'exec', '--filter'].includes(command)) continue
      assert.ok(Object.hasOwn(pkg.scripts, command), `${file}: unknown pnpm command ${command}`)
    }
    for (const [, path] of doc.matchAll(/\bnode ((?:tools|scripts)\/[\w-]+\.mjs)\b/g)) {
      assert.ok(existsSync(path), `${file}: missing ${path}`)
    }
  }
  for (const file of ['AGENTS.md', 'docs/SPEC.md']) {
    const doc = readFileSync(file, 'utf8')
    assert.ok(doc.includes(WEBMSX_URL) && doc.includes(WEBMSX_INTEGRITY), `${file}: obsolete WebMSX pin`)
  }
})

test('cookieless analytics stays inert off production and sanitizes events on production', async () => {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
  assert.match(html, /<script defer src="\/glass-boot\.js"[^>]*data-project="msx-expert-xp800"[^>]*data-persistence="cookieless"[^>]*data-host="\/_glass"[^>]*referrerpolicy="no-referrer"/)
  assert.ok(!html.includes('src="/_glass/s.js"'))

  const source = readFileSync(new URL('../public/glass-boot.js', import.meta.url), 'utf8')
  const runBoot = (href) => {
    const location = new URL(href)
    const appended = []
    const fetchCalls = []
    const beaconCalls = []
    const origFetch = async (input, init) => { fetchCalls.push([input, init]); return { status: 204 } }
    const origBeacon = (url, data) => { beaconCalls.push([url, data]); return true }
    const attrs = { 'data-project': 'msx-expert-xp800', 'data-host': '/_glass', 'data-persistence': 'cookieless' }
    const windowObj = { fetch: origFetch }
    const navigatorObj = { sendBeacon: origBeacon }
    const documentObj = {
      currentScript: { getAttribute: (name) => attrs[name] ?? null },
      createElement: () => {
        let onLoad = null
        return {
          src: '', defer: false, referrerPolicy: '', fetchPriority: '',
          addEventListener(event, fn) { if (event === 'load') onLoad = fn },
          triggerLoad() { onLoad?.() },
        }
      },
      head: { appendChild(el) { appended.push(el); return el } },
      documentElement: { appendChild(el) { appended.push(el); return el } },
    }
    vm.runInNewContext(source, { URL, location, window: windowObj, navigator: navigatorObj, document: documentObj })
    return { appended, fetchCalls, beaconCalls, origFetch, origBeacon, windowObj, navigatorObj }
  }

  for (const url of [
    'https://msx-expert-xp800-staging.mvneves.workers.dev/',
    'https://msx-expert-xp800.mvneves.workers.dev/',
    'http://127.0.0.1:4173/',
    'https://msx.mvneves.dev.evil.example/',
  ]) {
    const env = runBoot(url)
    assert.equal(env.appended.length, 0, url)
    assert.equal(env.windowObj.fetch, env.origFetch, url)
    assert.equal(env.navigatorObj.sendBeacon, env.origBeacon, url)
  }

  const prod = runBoot('https://msx.mvneves.dev/?MACHINE=MSX2P#frag')
  assert.equal(prod.appended.length, 1)
  const loader = prod.appended[0]
  assert.equal(loader.src, '/_glass/s.js')
  assert.equal(loader.defer, true)
  assert.equal(loader.referrerPolicy, 'no-referrer')
  assert.equal(loader.fetchPriority, 'low')

  let config = null
  prod.windowObj.glass = { init: (cfg) => { config = cfg } }
  loader.triggerLoad()
  assert.equal(config.host, '/_glass')
  assert.equal(config.project, 'msx-expert-xp800')
  assert.equal(config.persistence, 'cookieless')
  assert.equal(config.replay, false)
  assert.equal(config.flags, false)
  assert.deepEqual({ ...config.autocapture }, { pageviews: true, clicks: false, errors: false, webVitals: true })

  assert.deepEqual(
    JSON.parse(JSON.stringify(config.beforeSend({
      distinct_id: 'd1', user_id: 'u1', session_id: 's1',
      url: 'https://msx.mvneves.dev/?MACHINE=MSX2P#frag',
      referrer: 'https://example.org/path?secret=1#hash',
      props: { source: 'https://msx.mvneves.dev/?q=1#top' },
    }))),
    {
      distinct_id: null, user_id: null, session_id: null,
      url: 'https://msx.mvneves.dev/',
      referrer: 'https://example.org',
      props: { source: 'https://msx.mvneves.dev/' },
    },
  )
  assert.equal(
    config.beforeSend({ url: 'https://msx.mvneves.dev/', referrer: 'https://msx.mvneves.dev/page?x=1#y' }).referrer,
    'https://msx.mvneves.dev/page',
  )

  const plainCall = (call) => [call[0], { ...call[1] }]
  await prod.windowObj.fetch('/_glass/e', { method: 'POST', body: '{}' })
  assert.deepEqual(plainCall(prod.fetchCalls.at(-1)), ['/_glass/e', { method: 'POST', body: '{}', referrerPolicy: 'no-referrer' }])
  await prod.windowObj.fetch('/favicon.svg', { method: 'GET' })
  assert.deepEqual(plainCall(prod.fetchCalls.at(-1)), ['/favicon.svg', { method: 'GET' }])

  assert.equal(prod.navigatorObj.sendBeacon('/_glass/e', '{}'), true)
  assert.deepEqual(plainCall(prod.fetchCalls.at(-1)), ['/_glass/e', { method: 'POST', body: '{}', keepalive: true, referrerPolicy: 'no-referrer' }])
  assert.equal(prod.navigatorObj.sendBeacon('/other', 'x'), true)
  assert.deepEqual(prod.beaconCalls.at(-1), ['/other', 'x'])
})

test('privacy notice page and security contact satisfy CSP and disclosure contract', () => {
  const html = readFileSync(new URL('../dist/privacidade.html', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../dist/privacidade.css', import.meta.url), 'utf8')
  const securityTxt = readFileSync(new URL('../public/.well-known/security.txt', import.meta.url), 'utf8')
  assert.ok(css.length > 100)
  assert.match(html, /<link rel="stylesheet" href="\/privacidade\.css"/)
  assert.ok(!/<style\b/i.test(html), 'inline <style> violates style-src self')
  assert.ok(!/\bstyle\s*=/i.test(html), 'inline style= violates style-src self')
  assert.ok(!/<script\b/i.test(html), 'unexpected <script> on static privacy page')
  assert.ok(html.includes('contato@mvneves.dev'))
  assert.ok(html.includes('90 dias'))
  assert.ok(html.includes('GLASS_SALT_SECRET'))
  assert.match(securityTxt, /^Contact:\s*mailto:contato@mvneves\.dev$/m)
})
