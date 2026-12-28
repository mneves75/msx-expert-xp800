#!/usr/bin/env node
/**
 * Os mapas de superfície nascem em código, de uma semente fixa: a mesma entrada dá sempre os mesmos
 * bytes. Comparar o hash FNV-1a de cada uma com `tools/texture-baseline.json` prova que mexer no
 * gerador não mudou nenhum pixel, sem depender de olhar as capturas. Se um hash muda, ou a mudança
 * foi de propósito (`--write` regrava a linha de base) ou é um defeito visual silencioso.
 */
import { isFaviconRequestError, launchBrowser, targetUrl } from './browser.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASELINE = resolve(dirname(fileURLToPath(import.meta.url)), 'texture-baseline.json')

export async function runVerifyTextures(browser, baseUrl = targetUrl(), write = false) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error' && !isFaviconRequestError(message)) errors.push(message.text())
  })
  try {
    await page.goto(new URL('/src/textures/procedural.ts', baseUrl).href, { waitUntil: 'domcontentloaded' })
    const result = await page.evaluate(async () => {
      const { PLASTICS } = await import('/src/core/Materials.ts')
      const { deskModule } = await import('/src/models/Desk.ts')
      const { dustMap, scratchMaps, surfaceMaps } = await import('/src/textures/procedural.ts')
      const started = performance.now()
      // Watch scratch fields only during plastic generation. Hold the maps
      // across collection so a field kept by a finished texture also fails.
      const arrays = []
      const original = Float32Array
      window.Float32Array = new Proxy(original, {
        construct(target, args) {
          const array = Reflect.construct(target, args)
          arrays.push({ size: array.length, ref: new WeakRef(array) })
          return array
        },
      })
      try {
        window.__plastics = await surfaceMaps(PLASTICS)
      } finally {
        window.Float32Array = original
      }
      const { shell, keycap } = window.__plastics
      const { width, height } = shell.normalMap.image
      window.__fields = arrays.filter(a => a.size === width * height).map(a => a.ref)
      if (!window.__fields.length) throw new Error('expected full-size surface fields')
      const metal = await scratchMaps()
      const { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, Scene } = await import('/node_modules/.vite/deps/three.js')
      const scene = new Scene()
      const desk = await deskModule.build({ scene, renderer: { capabilities: { getMaxAnisotropy: () => 1 } } })
      const textures = {
        'case.normalMap': shell.normalMap,
        'case.roughnessMap': shell.roughnessMap,
        'keycap.normalMap': keycap.normalMap,
        'keycap.roughnessMap': keycap.roughnessMap,
        'metalScratches.normalMap': metal.normalMap,
        'metalScratches.roughnessMap': metal.roughnessMap,
        'keyboard.dust': await dustMap({ coverage: 0.55, clean: 0.88, seed: 0x51a7 }),
        'desk.grain': desk.getObjectByName('mesa-superficie').material.normalMap,
      }
      const generationMs = performance.now() - started

      // Two rotated supports 20 cm apart. Neither the invisible pick target
      // nor the cord reaching beyond the feet should widen the contact patch.
      const base = new Group()
      const foot = new BoxGeometry(0.04, 0.01, 0.06)
      const feet = new InstancedMesh(foot, undefined, 2)
      feet.setMatrixAt(0, new Matrix4().makeTranslation(-0.1, 0, 0))
      feet.setMatrixAt(1, new Matrix4().makeTranslation(0.1, 0, 0))
      const proxy = new Mesh(new BoxGeometry(0.5, 0.02, 0.2))
      proxy.visible = false
      const cord = new Mesh(foot)
      cord.name = 'cabo'
      cord.position.x = 0.35
      base.rotation.y = 0.4
      base.add(feet, proxy, cord)
      scene.add(desk, base)
      deskModule.refreshContacts()
      const { uContactCount, uContactRect, uContactTurn } = deskModule.uniforms
      const rect = uContactRect.value[0]
      if (uContactCount.value !== 1 || Math.abs(rect.z - 0.119) > 1e-6 || Math.abs(rect.w - 0.029) > 1e-6 ||
          Math.abs(uContactTurn.value[0].y - Math.sin(0.4)) > 1e-6) {
        throw new Error('Contact shadow must follow only the visible supports, in their own axes')
      }
      const hashOf = (bytes) => {
        let hash = 0x811c9dc5
        for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193)
        return (hash >>> 0).toString(16).padStart(8, '0')
      }
      const hashes = Object.entries(textures).map(([name, { image: { data, width, height } }]) =>
        ({ name, hash: hashOf(data), width, height }))
      return { hashes, generationMs }
    })
    if (errors.length > 0) throw new Error(`Erros no console: ${[...new Set(errors)].join(' | ')}`)
    await page.requestGC()
    const retained = await page.evaluate(() => window.__fields.filter(ref => ref.deref()).length)
    if (retained) throw new Error(`${retained} retained surface fields`)
    if (write) {
      const payload = {
        note: 'Hashes FNV-1a dos bytes de cada textura procedural. Só regrave junto de uma mudança visual deliberada, e diga qual no CHANGELOG.',
        hashes: Object.fromEntries(result.hashes.map((h) => [h.name, h.hash])),
        dimensions: Object.fromEntries(result.hashes.map((h) => [h.name, `${h.width}x${h.height}`])),
      }
      await writeFile(BASELINE, `${JSON.stringify(payload, null, 2)}\n`)
      console.log(`linha de base regravada com ${result.hashes.length} texturas → ${BASELINE}`)
      console.log(`geração (cache frio): ${result.generationMs.toFixed(0)} ms`)
      return true
    }
    const baseline = JSON.parse(await readFile(BASELINE, 'utf8'))
    let failed = 0
    for (const h of result.hashes) {
      const expected = baseline.hashes[h.name]
      const size = `${h.width}x${h.height}`
      const ok = expected === h.hash && baseline.dimensions[h.name] === size
      if (!ok) failed += 1
      console.log(`${ok ? '✓' : '✗'} ${h.name} (${size}) — ${ok ? h.hash : `esperado ${expected} a ${baseline.dimensions[h.name]}, veio ${h.hash}`}`)
    }
    const missing = Object.keys(baseline.hashes).filter((name) => !result.hashes.some((h) => h.name === name))
    for (const name of missing) {
      failed += 1
      console.log(`✗ ${name} — presente na linha de base, ausente na geração`)
    }
    console.log(`\n${result.hashes.length - failed}/${result.hashes.length + missing.length} idênticas`)
    console.log(`geração (cache frio): ${result.generationMs.toFixed(0)} ms`)
    return failed === 0
  } finally {
    await page.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browser = await launchBrowser()
  try {
    process.exitCode = (await runVerifyTextures(browser, targetUrl(), process.argv.includes('--write'))) ? 0 : 1
  } catch (error) {
    console.error(`✗ verificação de texturas falhou: ${String(error)}`)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}
