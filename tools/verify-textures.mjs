#!/usr/bin/env node
/**
 * Determinismo das texturas procedurais.
 * Compara o hash FNV-1a de cada textura gerada no boot contra `tools/texture-baseline.json`.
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
    await page.goto(new URL('/src/textures/__checks__.ts', baseUrl).href, { waitUntil: 'domcontentloaded' })
    const result = await page.evaluate(async () => {
      const checks = await import('/src/textures/__checks__.ts')
      return checks.verifyProceduralTextures()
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
