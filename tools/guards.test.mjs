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
import { pickNearest } from '../src/interaction/raycastBvh.ts'
import * as THREE from 'three'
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

test('BVH raycast matches Three Raycaster across sides, instances, flat planes, and dynamic updates', () => {
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.45, 32, 24), new THREE.MeshBasicMaterial({ side: THREE.FrontSide }))
  sphere.position.set(0.1, 0.2, -0.3)
  sphere.scale.set(1.4, 0.7, 1.1)
  sphere.rotation.set(0.3, 0.7, -0.2)

  const torus = new THREE.Mesh(new THREE.TorusKnotGeometry(0.28, 0.07, 64, 16), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  torus.position.set(-0.2, 0.1, 0.2)

  const backBox = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial({ side: THREE.BackSide }))
  backBox.position.set(0.4, -0.1, 0.3)

  const nonIdx = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.6, 32).toNonIndexed(), new THREE.MeshBasicMaterial({ side: THREE.FrontSide }))
  nonIdx.position.set(-0.35, -0.2, -0.1)

  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.08, 0.08), new THREE.MeshBasicMaterial(), 40)
  const mat = new THREE.Matrix4()
  for (let i = 0; i < 40; i++) {
    mat.makeTranslation(((i % 8) - 3.5) * 0.11, -0.35, (Math.floor(i / 8) - 2) * 0.11)
    inst.setMatrixAt(i, mat)
  }
  inst.position.set(0, 0.05, 0.2)
  inst.rotation.x = 0.05

  const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshBasicMaterial({ side: THREE.FrontSide }))
  plane.position.set(0, 0, 0.45)

  const objects = [sphere, torus, backBox, nonIdx, inst, plane]
  for (const o of objects) o.updateMatrixWorld(true)

  let seed = 1337
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    return ((seed >>> 8) & 0xffffff) / 0x1000000
  }
  const raycaster = new THREE.Raycaster()
  let hits = 0
  for (let i = 0; i < 600; i++) {
    const origin = new THREE.Vector3((rand() - 0.5) * 3, (rand() - 0.5) * 3, (rand() - 0.5) * 3)
    const target = new THREE.Vector3((rand() - 0.5) * 1.2, (rand() - 0.5) * 1.2, (rand() - 0.5) * 1.2)
    raycaster.set(origin, target.sub(origin).normalize())
    const [ref] = raycaster.intersectObjects(objects, false)
    const got = pickNearest(raycaster, objects)
    if (ref) hits++
    assert.equal(got?.object ?? null, ref?.object ?? null)
    assert.equal(got?.instanceId, ref?.instanceId)
    if (ref && got) assert.ok(Math.abs(ref.distance - got.distance) < 1e-6)
  }
  assert.ok(hits > 200)

  // Dynamic vertex update (e.g. joystick gaiter / cables) without manual computeBoundingBox()
  // must invalidate both cached bounds and the cached BVH.
  const pos = sphere.geometry.getAttribute('position')
  for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) + 2)
  pos.needsUpdate = true
  const movedCenter = sphere.localToWorld(new THREE.Vector3(2, 0, 0))
  raycaster.set(new THREE.Vector3(movedCenter.x, movedCenter.y, movedCenter.z + 2), new THREE.Vector3(0, 0, -1))
  const movedGot = pickNearest(raycaster, [sphere])
  sphere.geometry.computeBoundingSphere()
  const [movedRef] = raycaster.intersectObjects([sphere], false)
  assert.equal(movedGot?.object, sphere)
  assert.ok(movedRef && movedGot && Math.abs(movedRef.distance - movedGot.distance) < 1e-6)

  // Dynamic instanceMatrix update, count increase, and shared geometry change must invalidate bounds.
  inst.count = 40
  inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(3, 0, 0))
  inst.instanceMatrix.needsUpdate = true
  raycaster.set(new THREE.Vector3(3, 0.05, 2), new THREE.Vector3(0, 0, -1))
  const instGot = pickNearest(raycaster, [inst])
  assert.equal(instGot?.object, inst)
  assert.equal(instGot?.instanceId, 0)

  const growInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial(), 4)
  growInst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 0))
  growInst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0))
  growInst.count = 1
  growInst.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(2, 0, 2), new THREE.Vector3(0, 0, -1))
  assert.equal(pickNearest(raycaster, [growInst]), null)
  growInst.count = 2
  assert.equal(pickNearest(raycaster, [growInst])?.instanceId, 1)

  // Empty drawRange and drawRange / index swaps must never hang or return stale hits.
  const emptyPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 6, 6), new THREE.MeshBasicMaterial())
  emptyPlane.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(0, 0, 2), new THREE.Vector3(0, 0, -1))
  assert.equal(pickNearest(raycaster, [emptyPlane])?.object, emptyPlane)
  emptyPlane.geometry.setDrawRange(0, 0)
  assert.equal(pickNearest(raycaster, [emptyPlane]), null)
  emptyPlane.geometry.setDrawRange(0, Infinity)
  assert.equal(pickNearest(raycaster, [emptyPlane])?.object, emptyPlane)

  // Pathological exponentially shrinking overlapping triangles must not overflow stack or hang.
  const skewedPos = new Float32Array(90 * 9)
  for (let i = 0; i < 90; i++) {
    const w = Math.pow(0.5, i)
    const o = i * 9
    skewedPos[o] = 0
    skewedPos[o + 1] = 0
    skewedPos[o + 2] = -i * 1e-4
    skewedPos[o + 3] = w
    skewedPos[o + 4] = 0
    skewedPos[o + 5] = -i * 1e-4
    skewedPos[o + 6] = 0
    skewedPos[o + 7] = w
    skewedPos[o + 8] = -i * 1e-4
  }
  const skewedGeo = new THREE.BufferGeometry()
  skewedGeo.setAttribute('position', new THREE.BufferAttribute(skewedPos, 3))
  const skewedMesh = new THREE.Mesh(skewedGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  skewedMesh.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(0.01, 0.01, 1), new THREE.Vector3(0, 0, -1))
  const [skewRef] = raycaster.intersectObjects([skewedMesh], false)
  const skewGot = pickNearest(raycaster, [skewedMesh])
  assert.equal(skewGot?.object, skewRef?.object)
  assert.ok(skewRef && skewGot && Math.abs(skewRef.distance - skewGot.distance) < 1e-6)

  // Parallel ray on maximum slab boundary, inclusive `far`, and raycaster layers.
  const edgePlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  edgePlane.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(0.5, 0, 1), new THREE.Vector3(0, 0, -1))
  raycaster.near = 0
  raycaster.far = 1
  const [edgeRef] = raycaster.intersectObjects([edgePlane], false)
  const edgeGot = pickNearest(raycaster, [edgePlane])
  assert.equal(edgeGot?.object, edgeRef?.object)
  edgePlane.layers.set(2)
  assert.equal(pickNearest(raycaster, [edgePlane]), null)

  // Normalized integer attributes and multi-material meshes (both contiguous uniform-side
  // groups on the BVH fast path and uncovered/mixed-side groups on the fallback) match Three.
  const normGeo = new THREE.BufferGeometry()
  normGeo.setAttribute('position', new THREE.Int16BufferAttribute([0, 0, 0, 32767, 0, 0, 0, 32767, 0], 3, true))
  const normMesh = new THREE.Mesh(normGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  normMesh.updateMatrixWorld(true)
  raycaster.far = Infinity
  raycaster.set(new THREE.Vector3(0.2, 0.2, 1), new THREE.Vector3(0, 0, -1))
  const [normRef] = raycaster.intersectObjects([normMesh], false)
  const normGot = pickNearest(raycaster, [normMesh])
  assert.equal(normGot?.object, normRef?.object)

  const multiGeo = new THREE.PlaneGeometry(1, 1, 6, 6)
  const idxCount = multiGeo.index.count
  const halfIdx = Math.floor(idxCount / 6) * 3
  multiGeo.clearGroups()
  multiGeo.addGroup(0, halfIdx, 0)
  multiGeo.addGroup(halfIdx, idxCount - halfIdx, 1)
  const multiMesh = new THREE.Mesh(multiGeo, [
    new THREE.MeshBasicMaterial({ side: THREE.FrontSide }),
    new THREE.MeshBasicMaterial({ side: THREE.FrontSide }),
  ])
  multiMesh.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(0.1, 0.1, 2), new THREE.Vector3(0, 0, -1))
  const [multiRef] = raycaster.intersectObjects([multiMesh], false)
  const multiGot = pickNearest(raycaster, [multiMesh])
  assert.equal(multiGot?.object, multiRef?.object)
  assert.ok(multiRef && multiGot && Math.abs(multiRef.distance - multiGot.distance) < 1e-6)

  // Uncovered group drops hits on the uncovered half just like Three.
  const gapGeo = new THREE.PlaneGeometry(1, 1, 1, 1)
  gapGeo.clearGroups()
  gapGeo.addGroup(0, 3, 0)
  const gapMesh = new THREE.Mesh(gapGeo, [new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })])
  gapMesh.updateMatrixWorld(true)
  raycaster.set(new THREE.Vector3(0.3, -0.3, 2), new THREE.Vector3(0, 0, -1))
  const [gapRef] = raycaster.intersectObjects([gapMesh], false)
  const gapGot = pickNearest(raycaster, [gapMesh])
  assert.equal(gapGot?.object ?? null, gapRef?.object ?? null)

  // Equidistant intersections preserve original object order even when the second mesh has a
  // closer AABB entry, and oblique hits at exact `far` plus Float64 attributes match Three.
  const coplanarA = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  const coplanarB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  coplanarB.position.set(0, 0, -0.1)
  coplanarA.updateMatrixWorld(true)
  coplanarB.updateMatrixWorld(true)
  raycaster.near = 0
  raycaster.far = Infinity
  raycaster.set(new THREE.Vector3(0, 0, 2), new THREE.Vector3(0, 0, -1))
  const [tieRef] = raycaster.intersectObjects([coplanarA, coplanarB], false)
  const tieGot = pickNearest(raycaster, [coplanarA, coplanarB])
  assert.equal(tieGot?.object, tieRef?.object)

  const obliqueDir = new THREE.Vector3(0.13, -0.14, -1).normalize()
  raycaster.set(new THREE.Vector3(0, 0, 1), obliqueDir)
  const [oblRef] = raycaster.intersectObjects([coplanarA], false)
  assert.ok(oblRef)
  raycaster.far = oblRef.distance
  const oblGot = pickNearest(raycaster, [coplanarA])
  assert.equal(oblGot?.object, coplanarA)

  const f64Geo = new THREE.BufferGeometry()
  f64Geo.setAttribute('position', new THREE.BufferAttribute(new Float64Array([1e7, 0, 0, 1e7 + 1, 0, 0, 1e7, 1, 0]), 3))
  const f64Mesh = new THREE.Mesh(f64Geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  f64Mesh.updateMatrixWorld(true)
  raycaster.far = Infinity
  raycaster.set(new THREE.Vector3(1e7 + 0.2, 0.2, 2), new THREE.Vector3(0, 0, -1))
  const [f64Ref] = raycaster.intersectObjects([f64Mesh], false)
  const f64Got = pickNearest(raycaster, [f64Mesh])
  assert.equal(f64Got?.object, f64Ref?.object)

  // Respects near / far clipping bounds.
  raycaster.near = 2.5
  raycaster.far = 3
  assert.equal(pickNearest(raycaster, [inst]), null)
})
