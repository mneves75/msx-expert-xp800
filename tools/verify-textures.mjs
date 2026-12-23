#!/usr/bin/env node
/**
 * Toda textura da cena nasce em código, de uma semente fixa: a mesma entrada dá sempre os mesmos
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
      const { dustMap, scratchMaps, surfaceMaps } = await import('/src/textures/procedural.ts')
      const started = performance.now()
      const { shell, keycap } = await surfaceMaps(PLASTICS)
      const metal = await scratchMaps()
      const textures = {
        'case.normalMap': shell.normalMap,
        'case.roughnessMap': shell.roughnessMap,
        'keycap.normalMap': keycap.normalMap,
        'keycap.roughnessMap': keycap.roughnessMap,
        'metalScratches.normalMap': metal.normalMap,
        'metalScratches.roughnessMap': metal.roughnessMap,
        'keyboard.dust': await dustMap({ coverage: 0.55, clean: 0.88, seed: 0x51a7 }),
      }
      const generationMs = performance.now() - started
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
      const ok = expected === h.hash
      if (!ok) failed += 1
      console.log(`${ok ? '✓' : '✗'} ${h.name} (${h.width}×${h.height}) — ${ok ? h.hash : `esperado ${expected ?? '(ausente na linha de base)'}, veio ${h.hash}`}`)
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
