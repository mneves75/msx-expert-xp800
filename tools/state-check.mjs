// Pause a ROM load at a known boundary. No CDN or WebGL is needed to exercise
// the real pipeline, procedural screen and routing logic on the keymap page.
export async function verifyRoutes(page) {
  const count = await page.evaluate(async () => {
    const { ScreenPipeline, WebMsxBridge } = await import('/src/emulator/index.ts')
    const bridge = WebMsxBridge.prototype
    const { start, insertCartridge, ejectCartridge } = bridge
    const ids = { A: 'arcade-vermelho', B: 'preto-generico' }
    let checked = 0
    try {
      for (const first of ['A', 'B']) {
        const other = first === 'A' ? 'B' : 'A'
        for (const action of ['keep', 'add', 'late', 'swap', 'cancel', 'restart', 'dispose']) {
          const mounted = new Map()
          const loading = Promise.withResolvers()
          const resume = Promise.withResolvers()
          const deadline = setTimeout(() => loading.reject(new Error('ROM load never started')), 5000)
          bridge.start = async () => {}
          bridge.insertCartridge = async (slot, id) => {
            loading.resolve()
            await resume.promise
            mounted.set(slot, id)
            if (action === 'restart' && slot === first) screen.stop()
          }
          bridge.ejectCartridge = slot => mounted.delete(slot)
          const screen = new ScreenPipeline({ webMsxNeedsCartridge: true })
          try {
            await screen.start()
            await screen.insertCartridge(first, ids[first])
            await loading.promise
            if (action === 'late') {
              resume.resolve()
              await Promise.resolve() // ROM completed, promotion continuation queued
            }
            if (['add', 'late', 'swap'].includes(action)) await screen.insertCartridge(other, ids[other])
            if (action === 'swap' || action === 'cancel') screen.ejectCartridge(first)
            if (action === 'dispose') screen.dispose()
            resume.resolve()
            // All ROM promises are now resolved. Drain their microtasks.
            await new Promise(resolve => setTimeout(resolve, 0))
            if (action === 'restart') {
              const boot = screen.start()
              screen.ejectCartridge(first)
              await boot
              await screen.insertCartridge(other, ids[other])
              await new Promise(resolve => setTimeout(resolve, 0))
            }
            const expected = {
              keep: [first],
              add: ['A', 'B'],
              late: ['A', 'B'],
              swap: [other],
              cancel: [],
              restart: [other],
              dispose: [],
            }[action]
            const route = expected.length ? 'webmsx' : 'procedural'
            const matches = mounted.size === expected.length &&
              expected.every(slot => mounted.get(slot) === ids[slot])
            if (screen.kind !== route || (route === 'webmsx' && !matches)) {
              throw new Error(`${first}/${action}: expected ${route} [${expected}], got ${screen.kind} [${[...mounted.keys()]}]`)
            }
            checked++
          } finally {
            clearTimeout(deadline)
            screen.dispose()
          }
        }
      }
    } finally {
      Object.assign(bridge, { start, insertCartridge, ejectCartridge })
    }
    return checked
  })
  console.log(`Passed ${count} cartridge promotion interleavings`)
}
