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

    // Time must not slow down with the picture. Clamped steps used to run every
    // animation in slow motion below 15 fps, up to ten times on a software renderer.
    const three = await import('/node_modules/.vite/deps/three.js')
    const { Engine } = await import('/src/core/Engine.ts')
    const { CameraRig } = await import('/src/core/CameraRig.ts')
    const { Joystick } = await import('/src/models/Joystick.ts')
    const { createCrtMonitor } = await import('/src/models/CrtMonitor.ts')
    const { CrtProcessor } = await import('/src/emulator/CrtShader.ts')
    const near = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance
    for (const hz of [4, 8, 15, 60]) {
      const run = (seconds, update) => {
        for (let frame = 0; frame < Math.round(seconds * hz); frame++) update(1 / hz)
      }
      const controls = createInteractions({ renderer: { shadowMap: {} } })
      const monitor = createCrtMonitor()
      const rig = new CameraRig(new three.PerspectiveCamera(), document.createElement('div'))
      const stick = new Joystick()
      const cap = new KeyboardModule()
      const screen = new ProceduralScreen()
      const crt = new CrtProcessor(new three.Texture())
      try {
        let swung = 0 // Cable.step() ignores anything past 1/30 s
        controls.cables.push({ step: dt => { swung += Math.min(dt, 1 / 30); return false } })
        controls.powerOn = true
        run(3, dt => controls.update(dt))
        requireState(near(swung, 3, 1e-9), `${hz} fps cable ${swung}`)
        requireState(near(controls.localWarmth, 1 - Math.exp(-3 / 1.5), 1e-9), `${hz} fps lamp ${controls.localWarmth}`)

        monitor.setPower(true)
        run(3, dt => monitor.update(dt))
        requireState(near(monitor.power.warmth, 1 - Math.exp(-3 / 1.45), 1e-9), `${hz} fps tube ${monitor.power.warmth}`)

        rig.jumpTo({ azimuth: 0, elevation: 20, distance: 1, target: [0, 0, 0] })
        rig.goalAzimuth = 1
        run(1, dt => rig.update(dt))
        requireState(near(rig.curAzimuth, 1 - Math.exp(-9), 1e-9), `${hz} fps camera ${rig.curAzimuth}`)

        stick.setDirection(1, 0)
        run(0.25, dt => stick.update(dt))
        requireState(near(stick.tiltX.value, 1, 0.03), `${hz} fps joystick ${stick.tiltX.value}`)

        let depth = 0
        cap.keys.set('KeyA', {
          mesh: { instanceMatrix: {}, setMatrixAt: (_, matrix) => { depth = matrix.elements[13] } },
          index: 0, seat: { x: 0, y: 0, z: 0 }, yaw: 0, travel: 0, velocity: 0, target: 0,
        })
        cap.pressKey('KeyA')
        run(0.25, dt => cap.update(dt))
        requireState(near(depth, -0.0026, 2.6e-5), `${hz} fps keycap ${depth}`)

        const gpu = { getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, setRenderTarget() {}, render() {} }
        for (let frame = 0; frame < 2; frame++) crt.render(gpu, 1 / hz, new three.Color())
        const glow = crt.phosphorUniforms.uDecay.value.y
        requireState(near(glow, Math.exp(-1 / hz / crt.tuning.persistence), 1e-9), `${hz} fps afterglow ${glow}`)

        await screen.start()
        run(2.25, dt => screen.update(dt))
        requireState(screen.mode === 'basic', `${hz} fps BASIC still in ${screen.mode}`)
        requireState(screen.accumulator < 1 / 60, `${hz} fps BASIC backlog ${screen.accumulator}`)
      } finally {
        crt.dispose()
        screen.dispose()
        cap.dispose()
        stick.dispose()
        rig.dispose()
        monitor.dispose()
        controls.dispose()
      }
    }

    // The frame loop hands over that time, and drops a stall instead of replaying it.
    const host = document.createElement('div')
    host.style.cssText = 'width:16px;height:9px'
    document.body.append(host)
    const nextFrame = window.requestAnimationFrame
    let clock = 1000
    window.requestAnimationFrame = () => 0
    performance.now = () => clock
    const engine = new Engine(host)
    try {
      let simulated = 0
      engine.setMaterials({})
      await engine.register({ name: 'probe', build: () => new three.Group(), update: dt => { simulated += dt; return false } })
      engine.start()
      for (const [ms, frames, expected] of [[250, 12, 3], [100, 30, 3], [16, 125, 2], [10_000, 1, 0.25]]) {
        engine.tick()
        simulated = 0
        for (let frame = 0; frame < frames; frame++) { clock += ms; engine.tick() }
        requireState(near(simulated, expected, 1e-6), `${frames} frames of ${ms} ms simulated ${simulated} s`)
      }
    } finally {
      engine.dispose()
      host.remove()
      delete performance.now
      window.requestAnimationFrame = nextFrame
    }

    // A resolution reduction must use the original effective ratio, including
    // when an operator jumps directly between the two reduced tiers.
    for (const base of [0.25, 1, 1.5, 2]) {
      let ratio = base
      const quality = createAdaptiveQuality({
        renderer: { getPixelRatio: () => ratio },
        setAdaptivePixelRatioCap: cap => { ratio = cap ?? base },
        onFrame() {}, onResize() {},
      }, { setQuality() {}, passes: { ao: {} } })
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

    // InputOwnership (TLA+ bug): joystick press/drag while inputSuspended must not
    // populate joystickKeys or leak stuck keys into msxKeyOwners on resume.
    const suspendedInput = createInteractions({})
    const suspendedDowns = []
    suspendedInput.sendKey = (code, down) => suspendedDowns.push(`${code}:${down}`)
    try {
      suspendedInput.setInputSuspended(true)
      suspendedInput.onPress({ partId: 'joystick-button-a' })
      suspendedInput.onPress({ partId: 'joystick-stick' })
      suspendedInput.onDrag({ partId: 'joystick-stick' }, 180, -180)
      requireState(suspendedInput.joystickKeys.size === 0, 'joystickKeys mutated while suspended')
      requireState(suspendedDowns.length === 0, `suspended joystick sent ${suspendedDowns}`)
      suspendedInput.onRelease({ partId: 'joystick-button-a' }, false)
      suspendedInput.onRelease({ partId: 'joystick-stick' }, true)
      suspendedInput.setInputSuspended(false)
      requireState(suspendedInput.joystickKeys.size === 0 && suspendedDowns.length === 0, 'suspended joystick leaked after resume')
    } finally {
      suspendedInput.dispose()
    }

    // LocalRom validation boundaries (empty, missing AB, valid AB at 0/0x4000/0x8000, >2MB).
    const romInput = createInteractions({})
    try {
      requireState(!romInput.loadLocalRom(new Uint8Array(0), 'empty.rom'), 'accepted empty ROM')
      requireState(!romInput.loadLocalRom(new Uint8Array(32), 'bad.rom'), 'accepted ROM without AB header')
      requireState(!romInput.loadLocalRom(new Uint8Array(2 * 1024 * 1024 + 1), 'big.rom'), 'accepted >2MB ROM')
      for (const offset of [0, 0x4000, 0x8000]) {
        const bytes = new Uint8Array(offset + 0x10)
        bytes[offset] = 0x41
        bytes[offset + 1] = 0x42
        requireState(romInput.loadLocalRom(bytes, `ok-${offset}.rom`), `rejected valid AB ROM at ${offset}`)
      }
      // Reloading a seated generic cartridge while powered must route through
      // generation-checked applyCartridge (not raw screen.insertCartridge).
      let resolvedInsert = null
      let appliedCalled = 0
      romInput.slots.set('A', {
        slot: 'A', phase: 'inserido', romId: 'preto-generico',
        cartridge: null, mouth: null, hovered: false,
        flap: { drive() {} }, insertion: { push() {} }, approach: { snap() {} },
      })
      romInput.powerOn = true
      romInput.screenRunning = true
      romInput.screenGeneration = 2
      romInput.screen = {
        kind: 'webmsx',
        setLocalRom() {},
        insertCartridge: () => new Promise(resolve => { appliedCalled++; resolvedInsert = resolve }),
        ejectCartridge() {},
        stop() {},
        dispose() {},
      }
      const reloadBytes = new Uint8Array(32)
      reloadBytes[0] = 0x41; reloadBytes[1] = 0x42
      requireState(romInput.loadLocalRom(reloadBytes, 'reload.rom'), 'reload rejected')
      requireState(appliedCalled === 1, 'reload skipped insertCartridge')
      // Bump generation before completion: stale promise must NOT overwrite appliedCartridges.
      romInput.screenGeneration = 3
      resolvedInsert()
      await Promise.resolve()
      await Promise.resolve()
      requireState(romInput.appliedCartridges.get('A') === null, 'stale reload clobbered appliedCartridges')
    } finally {
      romInput.dispose()
    }

    // Spring 3 damping regimes (under, critical, over) converge monotonically/bounded across frame rates.
    const { Spring, HingeFlap, catenary } = await import('/src/interaction/Physics.ts')
    for (const zeta of [0.35, 1, 2.2]) {
      for (const hz of [12, 60, 240]) {
        const spring = new Spring({ omega: 40, zeta, value: 0, target: 1 })
        for (let i = 0; i < hz * 2; i++) spring.step(1 / hz)
        requireState(Number.isFinite(spring.value) && Math.abs(spring.value - 1) < 0.02,
          `spring zeta=${zeta} hz=${hz} landed at ${spring.value}`)
      }
    }

    // HingeFlap across 13 frame rates + stalled frame reset (historical cover release bug).
    for (const hz of [5, 15, 24, 30, 50, 51, 54, 55, 60, 90, 120, 144, 240]) {
      const flap = new HingeFlap({ maxAngle: 1.4 })
      flap.drive(1.1)
      for (let i = 0; i < hz * 2; i++) flap.step(1 / hz)
      flap.release()
      for (let i = 0; i < hz * 4; i++) flap.step(1 / hz)
      requireState(flap.angle >= 0 && flap.angle <= 1.4 && flap.angle < 0.02,
        `flap ${hz} Hz stuck at ${flap.angle}`)
      flap.drive(1.0)
      flap.step(5) // stalled frame must stay finite & bounded
      requireState(Number.isFinite(flap.angle) && flap.angle >= 0 && flap.angle <= 1.4,
        `flap stalled frame invalid: ${flap.angle}`)
    }

    // catenary(): low slack, vertical drop, and reversed endpoints stay finite with fixed endpoints.
    const { Vector3 } = await import('/node_modules/.vite/deps/three.js')
    for (const [a, b, slack] of [
      [[0, 0, 0], [0.5, 0, 0], 0.002],
      [[0, 0.5, 0], [0, 0, 0], 0.12],
      [[0.4, 0.1, -0.2], [-0.3, 0.2, 0.3], 0.35],
    ]) {
      const start = new Vector3(...a)
      const end = new Vector3(...b)
      const pts = catenary(start, end, slack, 16)
      requireState(pts.length === 16 && pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)),
        `catenary produced non-finite points`)
      requireState(pts[0].distanceTo(start) < 1e-6 && pts[15].distanceTo(end) < 1e-6,
        `catenary moved endpoints`)
    }

    // aoNoise uniform histogram: every byte 0..255 occurs exactly 64× in each of the 4 channels.
    const { default: noise } = await import('/src/textures/aoNoise.ts')
    requireState(noise.length === 128 * 128 * 4, 'aoNoise length mismatch')
    for (let ch = 0; ch < 4; ch++) {
      const hist = new Uint16Array(256)
      for (let i = 0; i < 128 * 128; i++) hist[noise[i * 4 + ch]]++
      for (let v = 0; v < 256; v++) {
        requireState(hist[v] === 64, `aoNoise ch${ch} val=${v} count=${hist[v]}`)
      }
    }
  })
  console.log('✓ 256 modifier transitions, 27 tap bursts, owner orders, joystick suspension, LocalRom gen-guard, Spring/HingeFlap/catenary, 100 quality transitions, aoNoise histogram')
}
