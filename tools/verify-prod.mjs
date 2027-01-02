// Probes a deployed instance end to end: security headers, emulator boot under CSP,
// cartridge insertion, and console cleanliness.
//
// Point it at your deploy with the first argument or MSX_PROD_URL:
//   node tools/verify-prod.mjs https://my-deploy.example.workers.dev/
import { createHash } from 'node:crypto'
import { launchBrowser, WEBMSX_URL, WEBMSX_INTEGRITY } from './browser.mjs'
import { checkDeploymentHeaders } from './deployment-headers.mjs'
import { mkdir } from 'node:fs/promises'

const TARGET = process.argv[2] ?? process.env.MSX_PROD_URL
if (!TARGET) {
  console.error('Usage: node tools/verify-prod.mjs <deployed-url>  (or set MSX_PROD_URL)')
  process.exit(2)
}

/**
 * WebMSX injects two <style> elements of its own. `style-src 'self'` blocks them on
 * purpose: we only sample its canvas into a texture and never show its DOM, and an A/B
 * against a permissive policy measured no visible difference. These are expected, so
 * they must not be counted as failures — but anything else must.
 */
const EXPECTED_WEBMSX_STYLE_VIOLATION =
  /(?:Refused to apply inline style|Applying inline style violates).*(?:style-src-elem|style-src)/i

const browser = await launchBrowser()
try {
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })

const errs = []
const cspViolations = []
const glassRequests = []
const glassByRequest = new WeakMap()
let faviconAllHeadersPromise = null
const isGlassPath = (rawUrl) => {
  try {
    const pathname = new URL(rawUrl).pathname
    return pathname === '/_glass' || pathname.startsWith('/_glass/')
  } catch {
    return false
  }
}
const hasNonEmptyReferer = (headers) =>
  Object.entries(headers).some(([key, value]) => key.toLowerCase() === 'referer' && Boolean(value))
const classify = (text) => {
  if (/Content Security Policy|Refused to/i.test(text)) {
    cspViolations.push(text)
    return
  }
  errs.push(text)
}
page.on('pageerror', (e) => classify(String(e)))
page.on('console', (m) => { if (m.type() === 'error') classify(m.text()) })
page.on('request', (req) => {
  const pathname = (() => {
    try { return new URL(req.url()).pathname } catch { return '' }
  })()
  if (pathname === '/favicon.svg' && faviconAllHeadersPromise === null) {
    faviconAllHeadersPromise = req.allHeaders().catch(() => ({}))
  }
  if (!isGlassPath(req.url())) return
  const entry = {
    url: req.url(),
    method: req.method(),
    allHeadersPromise: req.allHeaders().catch(() => ({})),
    postData: req.postData() ?? null,
    status: null,
    contentType: null,
    xContentTypeOptions: null,
    sha256Promise: null,
  }
  glassRequests.push(entry)
  glassByRequest.set(req, entry)
})
page.on('response', (res) => {
  const entry = glassByRequest.get(res.request())
  if (!entry) return
  entry.status = res.status()
  entry.contentType = res.headers()['content-type'] ?? null
  entry.xContentTypeOptions = res.headers()['x-content-type-options'] ?? null
  if (new URL(entry.url).pathname === '/_glass/s.js' && res.status() === 200) {
    entry.sha256Promise = res.body().then((buf) => createHash('sha256').update(buf).digest('hex')).catch(() => null)
  }
})

const scenario = new URL(TARGET)
scenario.searchParams.set('MACHINE', 'MSX2P')
scenario.searchParams.set('SCREEN_ELEMENT_ID', 'app')
const response = await page.goto(scenario.href, { waitUntil: 'networkidle', timeout: 60_000 })
const headers = response?.headers() ?? {}

const failures = []
const expect = (name, ok, detail) => {
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
}

expect('HTTP 200', response?.status() === 200)
for (const check of checkDeploymentHeaders(headers)) expect(check.name, check.pass, check.detail)
if (process.env.MSX_EXPECTED_VERSION) {
  const version = await page.locator('meta[name="application-version"]').getAttribute('content')
  expect('versão publicada', version === process.env.MSX_EXPECTED_VERSION, version)
}

// Sem ícone declarado, navegadores pedem /favicon.ico e recebem o shell HTML (fallback
// de SPA) — ou um 404 no Vite, que vira erro de console no Chrome completo.
const icon = await page.evaluate(async () => {
  const href = document.querySelector('link[rel="icon"]')?.href
  if (!href) return { href: null }
  const res = await fetch(href, { cache: 'no-store' })
  return { href, status: res.status, type: res.headers.get('content-type') }
})
expect(
  'ícone declarado e servido como imagem',
  icon.status === 200 && /^image\/svg\+xml\b/.test(icon.type ?? ''),
  JSON.stringify(icon),
)

await page.waitForFunction(() => window.__msxReady === true, null, { timeout: 60_000 })

// Duas fases, porque a rota segue o cartucho (SPEC §9): slots vazios abrem o BASIC
// interno e só a inserção promove para o WebMSX real. Conferir as duas prova mais do
// que a checagem antiga, que só olhava o estado inicial.
const idle = await page.evaluate(async () => {
  const itx = window.__msx.interactions
  window.__msx.cameraRig.setAutoRotate?.(false)
  window.__msxHud?.setChromeVisible?.(false)
  itx.setPower(true)
  const deadline = performance.now() + 20_000
  while (performance.now() < deadline) {
    const s = itx.getState()
    if (s.emulator === 'procedural' && s.power.warmth > 0.5) {
      return { emulator: s.emulator, warmth: s.power.warmth }
    }
    await new Promise((r) => requestAnimationFrame(r))
  }
  const s = itx.getState()
  return { emulator: s.emulator, warmth: s.power.warmth }
})

expect('slots vazios abrem o BASIC interno', idle.emulator === 'procedural', `emulator = ${idle.emulator}`)
expect('tubo aqueceu', idle.warmth > 0.5, `warmth = ${idle.warmth}`)
expect(
  'sem violações CSP antes de carregar o WebMSX',
  cspViolations.length === 0,
  cspViolations.slice(0, 3).join(' | '),
)
const cspCountBeforeWebMsx = cspViolations.length

await page.evaluate(() => window.__msx.interactions.insertCartridge('A'))
await page
  .waitForFunction(() => {
    const s = window.__msx.interactions.getState()
    return s.emulator === 'webmsx' && s.slotA !== null
  }, null, { timeout: 60_000 })
  .catch(() => {})
const out = await page.evaluate(() => {
  const s = window.__msx.interactions.getState()
  return { emulator: s.emulator, warmth: s.power.warmth, slotA: s.slotA?.name ?? null }
})

expect('cartucho promove para o WebMSX real sob a CSP', out.emulator === 'webmsx', `emulator = ${out.emulator}`)
expect('cartucho inserido', out.slotA !== null, `slotA = ${out.slotA}`)
const boundary = await page.evaluate(({ url, integrity }) => {
  const script = [...document.scripts].find((item) => item.src === url)
  return {
    pinned: script?.integrity === integrity && script.crossOrigin === 'anonymous',
    queryIgnored: window.WMSX?.MACHINE === 'MSX1A' &&
      window.WMSX?.SCREEN_ELEMENT_ID === 'gradiente-wmsx-screen' &&
      window.WMSX?.ALLOW_URL_PARAMETERS === false,
  }
}, { url: WEBMSX_URL, integrity: WEBMSX_INTEGRITY })
expect('WebMSX usa URL e SRI fixados', boundary.pinned)
expect('parâmetros da URL não sobrescrevem a configuração do WebMSX', boundary.queryIgnored)
const webMsxViolations = cspViolations.slice(cspCountBeforeWebMsx)
expect(
  'WebMSX gera somente as duas violações inline-style conhecidas',
  webMsxViolations.length === 2 &&
    webMsxViolations.every((text) => EXPECTED_WEBMSX_STYLE_VIOLATION.test(text)),
  webMsxViolations.join(' | '),
)
expect('sem erros de console inesperados', errs.length === 0, errs.slice(0, 3).join(' | '))
expect(
  'pipeline de renderização íntegro',
  await page.evaluate(() => window.__msx?.engine?.isHealthy === true),
)

const storage = await page.evaluate(() => ({
  cookie: document.cookie,
  localLength: localStorage.length,
  sessionLength: sessionStorage.length,
  glassPatched: window.fetch?.__msxGlass === true,
}))
expect(
  'sem cookies nem armazenamento local ou de sessão',
  storage.cookie === '' && storage.localLength === 0 && storage.sessionLength === 0,
  JSON.stringify(storage),
)

const privacyRes = await fetch(`${scenario.origin}/privacidade.html`, { cache: 'no-store' })
const privacyText = await privacyRes.text()
const privacyHeaders = Object.fromEntries([...privacyRes.headers.entries()].map(([k, v]) => [k.toLowerCase(), v]))
expect(
  'página /privacidade.html publicada com política e contato sem GitHub',
  privacyRes.status === 200 &&
    /^text\/html\b/i.test(privacyHeaders['content-type'] ?? '') &&
    Boolean(privacyHeaders['content-security-policy']) &&
    Boolean(privacyHeaders['strict-transport-security']) &&
    privacyHeaders['x-content-type-options'] === 'nosniff' &&
    privacyText.includes('contato@mvneves.dev') &&
    privacyText.includes('90 dias'),
  JSON.stringify({ status: privacyRes.status, type: privacyHeaders['content-type'] }),
)

if (scenario.origin === 'https://msx.mvneves.dev') {
  const deadline = Date.now() + 6_000
  let flushed = false
  while (Date.now() < deadline) {
    const hasScript = glassRequests.some((r) => new URL(r.url).pathname === '/_glass/s.js' && r.status !== null)
    const hasEvent = glassRequests.some((r) => new URL(r.url).pathname === '/_glass/e' && r.status !== null)
    if (hasScript && hasEvent) break
    if (!flushed && Date.now() > deadline - 4_000) {
      flushed = true
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  const sdk = glassRequests.find((r) => new URL(r.url).pathname === '/_glass/s.js')
  const sdkSha256 = sdk?.sha256Promise ? await sdk.sha256Promise : null
  const events = glassRequests.filter((r) => new URL(r.url).pathname === '/_glass/e')
  expect(
    'SDK Dataflare servido como JavaScript em produção',
    sdk?.status === 200 && /javascript/i.test(sdk?.contentType ?? '') && /^[0-9a-f]{64}$/.test(sdkSha256 ?? ''),
    JSON.stringify({
      status: sdk?.status,
      contentType: sdk?.contentType,
      sha256: sdkSha256,
      xContentTypeOptions: sdk?.xContentTypeOptions,
    }),
  )
  const faviconHeaders = faviconAllHeadersPromise ? await faviconAllHeadersPromise : {}
  expect(
    'controle positivo: /favicon.svg envia Referer no wire',
    hasNonEmptyReferer(faviconHeaders),
    JSON.stringify({ hasReferer: hasNonEmptyReferer(faviconHeaders) }),
  )
  const glassHeaders = await Promise.all(
    glassRequests.map(async (r) => ({ url: r.url, headers: await r.allHeadersPromise })),
  )
  expect(
    'nenhuma requisição /_glass/* envia Referer',
    glassHeaders.length > 0 && glassHeaders.every((r) => !hasNonEmptyReferer(r.headers)),
    JSON.stringify(glassHeaders.map((r) => ({ url: r.url, hasReferer: hasNonEmptyReferer(r.headers) }))),
  )
  const payloadIssue = events.map((ev) => {
    if (!ev.status || ev.status < 200 || ev.status >= 300) return `status=${ev.status}`
    const raw = ev.postData ?? ''
    if (raw.includes('MACHINE') || raw.includes('SCREEN_ELEMENT_ID')) return 'query-param-leaked'
    try {
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed) ? parsed : (parsed.events ?? parsed.batch ?? [parsed])
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        for (const key of ['distinct_id', 'user_id', 'session_id']) {
          if (item[key] !== undefined && item[key] !== null) return `${key}-present`
        }
      }
    } catch {
      return 'non-json-payload'
    }
    return null
  }).filter(Boolean)
  expect(
    'eventos /_glass/e aceitos sem query nem identificadores',
    events.length > 0 && payloadIssue.length === 0,
    JSON.stringify({ count: events.length, payloadIssue }),
  )
} else {
  expect(
    'analytics inerte fora da origem de produção',
    glassRequests.length === 0 && storage.glassPatched === false,
    JSON.stringify({ requests: glassRequests.length, glassPatched: storage.glassPatched }),
  )
}

await page.evaluate(() => window.__msx.cameraRig.resetPose(true))
await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
await mkdir('.scratch/verify-prod', { recursive: true })
await page.screenshot({ path: '.scratch/verify-prod/deploy-live.png' })

console.log(`\n${JSON.stringify(out)}`)
console.log(`violações de CSP esperadas (WebMSX): ${webMsxViolations.length}`)
if (failures.length > 0) {
  console.error(`\n${failures.length} verificação(ões) falharam:\n  ${failures.join('\n  ')}`)
  process.exitCode = 1
} else {
  console.log('\nimplantação verificada.')
}
} finally {
  await browser.close()
}
