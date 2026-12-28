// Refresh only after comparing the opening poses against a full-quality local build.
import { writeFile } from 'node:fs/promises'
import { launchBrowser, targetUrl } from './browser.mjs'

const url = new URL(targetUrl('http://127.0.0.1:4173/'))
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Use the local preview')
const browser = await launchBrowser()
try {
  for (const [name, width, height] of [['desk', 2160, 1080], ['portrait', 1440, 1442]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    await page.goto(url.href)
    await page.waitForFunction(() => window.__msxReady === true, null, { timeout: 90000 })
    await page.evaluate(async () => {
      const { hud, interactions, adaptiveQuality, engine } = window.__msx
      if (!engine.isHealthy || adaptiveQuality.tier !== 0 || interactions.getState().power.on) {
        throw new Error('Expected a healthy, full-quality, powered-off scene')
      }
      hud.element.hidden = true
      hud.element.style.display = 'none'
      document.getElementById('boot')?.remove()
      engine.requestRender(2)
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    const cdp = await page.context().newCDPSession(page)
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 90 })
    const bytes = Buffer.from(data, 'base64')
    await writeFile(new URL(`../src/ui/${name}.webp`, import.meta.url), bytes)
    console.log(name, width, height, bytes.length)
    await page.close()
  }
} finally {
  await browser.close()
}
