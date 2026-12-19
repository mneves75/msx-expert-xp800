import { launchBrowser, targetUrl } from './browser.mjs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export async function runVerifyPhysics(browser, baseUrl = targetUrl()) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  try {
    await page.goto(new URL('/src/interaction/__checks__.ts', baseUrl).href)
    const result = await page.evaluate(async () => {
      const checks = await import('/src/interaction/__checks__.ts')
      return checks.verifyCartridgeRest()
    })
    for (const check of result.checks) console.log(`${check.pass ? '✓' : '✗'} ${check.name} — ${check.detail}`)
    console.log(`${result.passed}/${result.checked} PASS`)
    if (!result.checked || result.passed !== result.checked || errors.length) {
      throw new Error(`Physics verification failed. ${errors.join(' | ')}`)
    }
    return true
  } finally {
    await page.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browser = await launchBrowser()
  try {
    process.exitCode = (await runVerifyPhysics(browser)) ? 0 : 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}
