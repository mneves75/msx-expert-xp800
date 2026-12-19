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
    await page.goto(new URL('/src/emulator/__checks__.ts', baseUrl).href, {
      waitUntil: 'domcontentloaded',
    })
    const result = await page.evaluate(async () => {
      const keyboard = await import('/src/models/Keyboard.ts')
      const checks = await import('/src/emulator/__checks__.ts')
      return checks.verifyEmulatorKeymaps(keyboard.modeledKeyboardKeyCodes())
    })
    for (const check of result.checks) {
      console.log(`${check.pass ? '✓' : '✗'} ${check.code} — ${check.detail}`)
    }
    console.log(`\n${result.passed}/${result.checked} PASS`)
    await verifyRoutes(page)
    await verifyProperties(page)
    if (errors.length > 0) console.error(`Erros no console: ${[...new Set(errors)].join(' | ')}`)
    return result.passed === result.checked && errors.length === 0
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
