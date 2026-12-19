import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { checkDeploymentHeaders } from './deployment-headers.mjs'
import { assertScreenEvidence, CaptureAbort } from './capture-guard.mjs'
import { targetUrl } from './browser.mjs'
import { buildSmaaAreaData, buildSmaaSearchData } from '../src/core/smaaTables.ts'
import { packLights } from './pack-lights.mjs'

test('procedural SMAA tables and packed area-light tables preserve expected digests and shrink', () => {
  const area = buildSmaaAreaData()
  assert.equal(area.length, 160 * 560 * 4)
  assert.equal(area.subarray(96 * 160 * 4).every((byte) => byte === 0), true)
  const areaHash = createHash('sha256').update(area.subarray(0, 96 * 160 * 4)).digest('hex')
  assert.equal(areaHash, 'c5da4337731ccdd5155c20ba3946c11e622b82d878883f38a949c02f16d88a7c')

  const search = buildSmaaSearchData()
  assert.equal(search.length, 64 * 16 * 4)
  const searchR = Uint8Array.from({ length: 64 * 16 }, (_, i) => search[i * 4] ?? 0)
  const searchHash = createHash('sha256').update(searchR).digest('hex')
  assert.equal(searchHash, '43c2810243f966be80604d86b284a08ef765b26ff10a9af9d0d4d8dc2c3b6cd6')

  const smaaSource = readFileSync(new URL('../src/core/SmaaPass.ts', import.meta.url), 'utf8')
  assert.ok(smaaSource.includes('vec4 subsampleIndices = vec4(0.0);'))
  assert.ok(smaaSource.includes("AREATEX_PIXEL_SIZE: '(1.0 / vec2(160.0, 560.0))'"))

  const lights = readFileSync(new URL(import.meta.resolve('three/addons/lights/RectAreaLightTexturesLib.js')), 'utf8')
  assert.ok(packLights(lights).length < lights.length / 6)
  assert.throws(() => packLights(lights.replace('const LTC_MAT_1', 'const UNKNOWN')), /area light/i)
})

const headerText = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')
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

test('formal TLA+ state machine models pass everystate when installed', (t) => {
  const bin = ['/opt/homebrew/bin/everystate', 'everystate'].find((candidate) => {
    if (candidate.startsWith('/')) return existsSync(candidate)
    try { execFileSync(candidate, ['--version'], { stdio: 'ignore' }); return true } catch { return false }
  })
  if (!bin) {
    t.skip('everystate binary not installed on this host')
    return
  }
  const formalDir = new URL('../formal/', import.meta.url)
  const models = readdirSync(formalDir).filter((f) => f.endsWith('.tla')).sort()
  assert.ok(models.length >= 6, `expected >= 6 TLA+ models, found ${models.length}`)
  for (const model of models) {
    const out = execFileSync(bin, [new URL(model, formalDir).pathname], { encoding: 'utf8' })
    assert.match(out, /Model checking completed\. No error has been found\./, model)
  }
})
