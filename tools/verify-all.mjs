import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer, preview } from 'vite'
import { launchBrowser } from './browser.mjs'
import { runVerifyKeymap } from './verify-keymap.mjs'
import { runVerifyTextures } from './verify-textures.mjs'
import { verifyModels } from './state-check.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const online = process.argv.includes('--online')
const group = process.argv.find((arg) => arg.startsWith('--ci-group='))?.slice('--ci-group='.length)
if (group !== undefined && (online || !['machine', 'interface'].includes(group))) {
  throw new Error('Expected --ci-group=machine or --ci-group=interface in offline mode')
}
const checksModules = !online && group !== 'interface'
const port = Number(process.env.MSX_PORT ?? 0)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MSX_PORT must be 0–65535')
const children = new Set()
const servers = new Set()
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
  await Promise.all([...servers].map((server) => server.close()))
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  void stop().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
})
const addressOf = (server) => {
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port')
  return `http://127.0.0.1:${address.port}/`
}

// Raw TypeScript modules, without the 3D app: only the dev server can serve them.
async function verifyModules() {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false } })
  servers.add(server)
  await server.listen()
  const url = addressOf(server)
  const browser = await launchBrowser()
  try {
    if (!await runVerifyKeymap(browser, url)) throw new Error('verify-keymap failed')
    if (!await runVerifyTextures(browser, url)) throw new Error('verify-textures failed')
  } finally {
    await browser.close()
  }
}

try {
  if (checksModules && !verifyModels()) {
    const missing = 'everystate is not installed: nobody checked the TLA+ models'
    if (!process.env.CI) throw new Error(missing)
    console.log(missing)
  }
  await Promise.all([run('pnpm', ['build']), ...(checksModules ? [run('pnpm', ['lint'])] : [])])
  if (checksModules) {
    await run(process.execPath, ['--test', 'tools/guards.test.mjs'])
    await verifyModules()
  }
  // The app checks drive dist/, so they also prove the build-time shader and table transforms.
  const server = await preview({ root, preview: { host: '127.0.0.1', port, strictPort: port !== 0 } })
  servers.add(server)
  const url = addressOf(server)
  const env = { ...process.env, MSX_URL: url, MSX_OFFLINE: online ? '0' : '1' }
  if (group) env.MSX_CI_GROUP = group
  else delete env.MSX_CI_GROUP
  console.log(`Owned verification server: ${url} (${online ? 'CDN required' : 'CDN blocked'})`)
  if (!online && group !== 'machine') {
    const pages = readdirSync('dist', { recursive: true })
      // Standalone static privacy notice has no 3D replica opening image; guarded by guards.test.mjs and verify-prod.mjs.
      .filter(path => path.endsWith('.html') && path !== 'privacidade.html')
      .map(path => '/' + path.replaceAll('\\', '/').replace(/(^|\/)index\.html$/, '$1'))
    if (!pages.includes('/')) throw new Error('Missing built home page')
    pages.push('/nao-existe-spa-fallback')
    for (const [width, height] of [['1440', '900'], ['390', '844']]) {
      await run(process.execPath, ['tools/bench-load.mjs', '--check-page', '--no-scene', '--runs', '2',
        '--paths', pages.join(','), '--width', width, '--height', height, '--label', `page-${width}`], env)
    }
  }
  for (const tool of ['verify-interactions2.mjs', ...(online ? ['probe-game.mjs'] : [])]) {
    await run(process.execPath, [`tools/${tool}`], env)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await stop()
}
