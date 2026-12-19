import { launchBrowser, targetUrl } from './browser.mjs'

const browser = await launchBrowser()
try {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
    const mobile = width < 900
    const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750,
    })
    await page.addInitScript(() => {
      window.audit = { phase: 'boot', shifts: [], moves: [] }
      const { shifts, moves } = window.audit
      new PerformanceObserver(list => {
        for (const { startTime, value, hadRecentInput, sources } of list.getEntries()) {
          shifts.push({ phase: window.audit.phase, startTime, value, hadRecentInput,
            sources: sources.map(({ node, previousRect, currentRect }) =>
              [node?.parentElement?.className, node?.className, previousRect, currentRect]) })
        }
      }).observe({ type: 'layout-shift', buffered: true })
      // Chromium excludes recent input from CLS. Watch live target geometry independently.
      const last = new Map()
      function sample() {
        for (const el of document.querySelectorAll('.hud button,.hud select,.hud dd,.hud__lamp')) {
          if (!el.checkVisibility({visibilityProperty: true})) continue
          // Ignore intentional sheet transforms and scrolling to reveal the next control.
          const box = [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]
          const prev = last.get(el)
          if (prev && box.some((v, i) => Math.abs(v - prev[i]) > 0.5)) {
            moves.push({ phase: window.audit.phase, control: el.className, prev, box })
          }
          last.set(el, box)
        }
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.goto(targetUrl(), { timeout: 120000 })
    await page.waitForFunction(() => window.__msxReady === true, null, {timeout: 120000})
    const phase = name => page.evaluate(name => { window.audit.phase = name }, name)
    if (mobile) {
      await phase('open')
      await page.locator('.hud__sheet-toggle').click()
    }
    const power = page.locator('.hud__btn--primary')
    await power.waitFor()
    await phase('power')
    for (let i = 0; i < 2; i++) {
      const on = await power.getAttribute('data-on')
      await power.click()
      await page.waitForFunction(before => {
        const p = window.__msx.interactions.getState().power
        return p.on !== before && (p.on ? p.warmth >= 0.995 : p.warmth === 0)
      }, on === '1')
    }
    await phase('view')
    const wire = page.getByRole('button', { name: 'Aramado' })
    if (await wire.getAttribute('aria-keyshortcuts') !== 'Alt+W') throw new Error('Missing wireframe shortcut')
    await wire.click()
    await page.keyboard.press('Alt+w')
    if (await wire.getAttribute('aria-pressed') !== 'false') throw new Error('Wireframe stayed on')
    await phase('cartridge')
    const slot = page.locator('.hud__slot').first()
    await slot.getByRole('button', {name: /Inserir/}).click()
    await slot.getByRole('button', {name: /Ejetar/}).click()
    await phase('invalid ROM')
    await page.locator('input[type=file]').setInputFiles({
      name: 'empty.rom', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0),
    })
    await page.locator('.hud__toast[data-tone=alert]').waitFor()
    await phase('notice')
    await page.evaluate(() => window.__msx.interactions.setNote('W'.repeat(100), false))
    await page.waitForTimeout(400)
    if (process.env.CAPTURE) await page.screenshot({path: process.env.CAPTURE + width + '.png'})
    if (mobile) {
      await phase('close')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
      if (!await page.locator('.hud__sheet-toggle:focus').count()) throw new Error('Panel focus lost')
    }
    const audit = await page.evaluate(() => window.audit)
    console.log(JSON.stringify({width, ...audit}))
    if (audit.shifts.length || audit.moves.length) process.exitCode = 1
    await page.close()
  }
} finally {
  await browser.close()
}
