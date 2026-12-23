import { isFaviconRequestError, launchBrowser, targetUrl } from './browser.mjs'
import { verifyRoutes } from './state-check.mjs'
import { verifyProperties } from './properties.mjs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export async function runVerifyKeymap(browser, baseUrl = targetUrl()) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error' && !isFaviconRequestError(message)) errors.push(message.text())
  })
  try {
    await page.goto(new URL('/src/emulator/Keymap.ts', baseUrl).href, { waitUntil: 'domcontentloaded' })
    const { codes, unmapped } = await page.evaluate(async () => {
      const { modeledKeyboardKeyCodes } = await import('/src/models/Keyboard.ts')
      const { matrixKeyFor } = await import('/src/emulator/Keymap.ts')
      const codes = modeledKeyboardKeyCodes()
      return { codes: codes.length, unmapped: codes.filter((code) => matrixKeyFor(code) === undefined) }
    })
    if (codes === 0 || unmapped.length > 0) throw new Error(`teclas sem par na matriz do MSX: ${unmapped.join(' ')}`)
    console.log(`✓ as ${codes} teclas do modelo têm par na matriz do MSX`)
    await verifyRoutes(page)
    await verifyProperties(page)
    if (errors.length > 0) console.error(`Erros no console: ${[...new Set(errors)].join(' | ')}`)
    return errors.length === 0
  } finally {
    await page.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browser = await launchBrowser()
  try {
    process.exitCode = (await runVerifyKeymap(browser)) ? 0 : 1
  } catch (error) {
    console.error(`✗ verificação do mapa de teclas, rotas ou propriedades falhou: ${String(error)}`)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}
