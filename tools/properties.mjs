// Reuse the keymap page's Vite module graph without starting a second app or GPU.
export async function verifyProperties(page) {
  await page.evaluate(async () => {
    const { ProceduralScreen } = await import('/src/emulator/ProceduralScreen.ts')
    const { CrtWarmup } = await import('/src/emulator/CrtShader.ts')
    const { KeyboardModule } = await import('/src/models/Keyboard.ts')
    const { CartridgeInsertion } = await import('/src/interaction/Physics.ts')
    const { createAdaptiveQuality } = await import('/src/core/AdaptiveQuality.ts')
    const { createInteractions } = await import('/src/interaction/Interactions.ts')
    function requireState(ok, context) {
      if (!ok) throw new Error(context)
    }

    // Four bits represent two physical aliases of each modifier. Visit every
    // possible held set followed by every new held set, including repeats.
    const basic = new ProceduralScreen()
    const codes = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight']
    const setMask = mask => codes.forEach((code, i) => basic.sendKey(code, !!(mask & (1 << i))))
    try {
      for (let before = 0; before < 16; before++) {
        await basic.start()
        for (let tick = 0; tick < 24; tick++) basic.update(0.1)
        basic.sendKey('KeyA', true)
        requireState(basic.inputLine === 'A', `modifier survived stop: ${before}`)
        for (let after = 0; after < 16; after++) {
          basic.sendKey('Escape', true)
          setMask(before)
          setMask(after)
          basic.sendKey('KeyA', true)
          const expected = after & 12 ? '' : after & 3 ? 'a' : 'A'
          requireState(basic.inputLine === expected, `modifier mask ${before} → ${after}`)
        }
        setMask(before)
        basic.stop()
      }
    } finally {
      basic.dispose()
    }

    // Every three-tap burst over two keys plus a cancelled A. Run a virtual
    // scan clock synchronously so the 55 ms hold remains part of the test.
    const input = createInteractions({})
    const downs = []
    const held = new Set()
    let now = 0
    performance.now = () => now
    input.sendKey = (code, down) => {
      requireState(held.has(code) !== down, `unbalanced edge ${code}/${down}`)
      if (down) {
        downs.push(code)
        held.add(code)
      } else held.delete(code)
    }
    const scan = () => { now += 16; input.stepKeys(0.016) }
    try {
      const actions = ['KeyA', 'Enter', null]
      for (const a of actions) for (const b of actions) for (const c of actions) {
        const burst = [a, b, c]
        downs.length = 0
        for (const key of burst) {
          input.pressKey(key ?? 'KeyA')
          input.releaseKey(key ?? 'KeyA', '3d', key === null)
        }
        for (let i = 0; i < 30; i++) scan()
        requireState(!held.size && downs.join() === burst.filter(Boolean).join(), `tap burst ${burst}`)
      }
      for (const first of ['3d', 'physical:Space']) {
        downs.length = 0
        input.pressKey('Space', '3d')
        input.pressKey('Space', 'physical:Space')
        input.releaseKey('Space', first)
        for (let i = 0; i < 15; i++) scan()
        requireState(held.has('Space') && downs.length === 1, `lost owner after ${first}`)
        input.setInputSuspended(true)
        requireState(!held.size, 'suspended key still down')
        input.setInputSuspended(false)
      }
    } finally {
      delete performance.now
      input.dispose()
    }

    // One real keyboard spring, with only the GPU buffer replaced by a reader.
    const keyboard = new KeyboardModule()
    let y = 0
    keyboard.keys.set('KeyA', {
      mesh: { instanceMatrix: {}, setMatrixAt: (_, matrix) => { y = matrix.elements[13] } },
      index: 0, seat: { x: 0, y: 0, z: 0 }, yaw: 0, travel: 0, velocity: 0, target: 0,
    })
    for (const hz of [5, 15, 24, 30, 50, 51, 54, 55, 60, 90, 120, 144, 240]) {
      const tube = new CrtWarmup()
      const cartridge = new CartridgeInsertion()
      let warmth = 0
      for (const on of [true, false]) {
        if (on) {
          keyboard.pressKey('KeyA')
          tube.powerOn()
        } else {
          keyboard.releaseKey('KeyA')
          tube.powerOff()
        }
        cartridge.push(Number(on))
        let seats = 0
        const label = `${hz} Hz, on=${on}`
        for (let frame = 0; frame < hz * 12; frame++) {
          const dt = 1 / hz
          keyboard.update(dt)
          requireState(y >= -0.0026 && y <= 0, `key travel ${y}, ${label}`)
          const next = tube.update(dt)
          requireState(on ? next >= warmth && next <= 1 : next <= warmth && next >= 0, `CRT ramp, ${label}`)
          warmth = next
          const u = cartridge.step(dt)
          requireState(u >= 0 && u <= 1, `cartridge depth, ${label}`)
          if (cartridge.consumeSeated()) seats++
        }
        requireState(!keyboard.update(1 / hz) && y === (on ? -0.0026 : 0), `key rest, ${label}`)
        requireState(warmth === Number(on), `CRT endpoint, ${label}`)
        requireState(!cartridge.moving && cartridge.seated === on && seats === Number(on), `detent, ${label}`)
      }
    }
    keyboard.dispose()

    // A resolution reduction must use the original effective ratio, including
    // when an operator jumps directly between the two reduced tiers.
    for (const base of [0.25, 1, 1.5, 2]) {
      let ratio = base
      const quality = createAdaptiveQuality({
        renderer: { getPixelRatio: () => ratio },
        setAdaptivePixelRatioCap: cap => { ratio = cap ?? base },
        onFrame() {}, onResize() {},
      }, null)
      try {
        for (let from = 0; from <= 4; from++) {
          for (let to = 0; to <= 4; to++) {
            quality.lock(from)
            quality.lock(to)
            quality.lock(NaN)
            requireState(quality.tier === to && ratio === base * [1, 1, 1, 0.75, 0.5][to],
              `DPR ${base}, tier ${from} → ${to}`)
          }
        }
      } finally {
        quality.dispose()
      }
    }
  })
  console.log('✓ 256 modifier transitions, 27 tap bursts, both owner orders, 13 frame rates, 100 quality transitions')
}
