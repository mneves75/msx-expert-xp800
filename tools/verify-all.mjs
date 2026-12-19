import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer, preview } from 'vite'
import { launchBrowser, WEBMSX_URL } from './browser.mjs'
import { runVerifyKeymap } from './verify-keymap.mjs'
import { runVerifyTextures } from './verify-textures.mjs'
import { runVerifyPhysics } from './verify-physics.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const online = process.argv.includes('--online')
const software = process.env.MSX_SOFTWARE_RENDERER === '1'
const group = process.argv.find((arg) => arg.startsWith('--ci-group='))?.slice('--ci-group='.length)
if (group !== undefined && (online || !['machine', 'interface'].includes(group))) {
  throw new Error('Expected --ci-group=machine or --ci-group=interface in offline mode')
}
const fullBuild = !online && group !== 'interface'
const port = Number(process.env.MSX_PORT ?? 0)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MSX_PORT must be 0–65535')
const children = new Set()
let server = null
let previewServer = null
const run = (command, args, env = process.env) => new Promise((resolve, reject) => {
  console.log(`\n→ ${command} ${args.join(' ')}`)
  const proc = spawn(command, args, { cwd: root, stdio: 'inherit', env })
  children.add(proc)
  proc.once('error', (err) => { children.delete(proc); reject(err) })
  proc.once('exit', (code, signal) => {
    children.delete(proc)
    console.log(`exit: ${code ?? signal}`)
    if (code === 0) resolve()
    else reject(new Error(`${command} ${args.join(' ')} failed (${code ?? signal})`))
  })
})
const stop = async () => {
  for (const proc of children) proc.kill('SIGTERM')
  await previewServer?.httpServer.close()
  await server?.close()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  void stop().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
})

async function smokeDistShaders() {
  previewServer = await preview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: false } })
  const addr = previewServer.httpServer.address()
  if (!addr || typeof addr === 'string') throw new Error('Preview did not bind a TCP port')
  const url = `http://127.0.0.1:${addr.port}/`
  const browser = await launchBrowser(software ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [])
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    await page.route(WEBMSX_URL, (route) => route.abort('failed'))
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__msxReady === true, null, { timeout: software ? 120_000 : 60_000 })
    const healthy = await page.evaluate(() => window.__msx?.engine?.isHealthy === true)
    if (!healthy || errors.length > 0) {
      throw new Error(`dist/ shader smoke failed (healthy=${healthy}): ${errors.slice(0, 5).join(' | ')}`)
    }
    console.log(`✓ dist/ production shader smoke passed (${url}, 0 console/page errors)`)
  } finally {
    await browser.close()
    await new Promise((resolve) => previewServer.httpServer.close(resolve))
    previewServer = null
  }
}

try {
  if (fullBuild) {
    await Promise.all([run('pnpm', ['lint']), run('pnpm', ['build'])])
    await run(process.execPath, ['--test', 'tools/guards.test.mjs'])
  }
  server = await createServer({ root, server: { host: '127.0.0.1', port, strictPort: true, hmr: false } })
  await new Promise((resolve, reject) => {
    const http = server.httpServer
    const onError = (error) => { http.off('listening', onListening); reject(error) }
    const onListening = () => { http.off('error', onError); resolve() }
    http.once('error', onError)
    http.once('listening', onListening)
    http.listen(port, '127.0.0.1')
  })
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port')
  const url = `http://127.0.0.1:${address.port}/`
  const env = { ...process.env, MSX_URL: url, MSX_OFFLINE: online ? '0' : '1' }
  console.log(`Owned verification server: ${url} (${online ? 'CDN required' : 'CDN blocked'})`)
  if (group) env.MSX_CI_GROUP = group
  else delete env.MSX_CI_GROUP

  if (!online && fullBuild) {
    const browser = await launchBrowser()
    try {
      if (!await runVerifyKeymap(browser, url)) throw new Error('verify-keymap failed')
      if (!await runVerifyTextures(browser, url)) throw new Error('verify-textures failed')
      if (!await runVerifyPhysics(browser, url)) throw new Error('verify-physics failed')
    } finally {
      await browser.close()
    }
    await smokeDistShaders()
  }

  const tools = online ? ['verify-interactions2.mjs', 'probe-game.mjs'] : ['verify-interactions2.mjs']
  for (const tool of tools) await run(process.execPath, [`tools/${tool}`], env)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await stop()
}
