// Reuse the keymap page's Vite module graph without starting a second app or GPU.
export async function verifyProperties(page) {
  await page.evaluate(async () => {
    const { ProceduralScreen } = await import('/src/emulator/ProceduralScreen.ts')
    const { ScreenPipeline } = await import('/src/emulator/index.ts')
    const { WebMsxBridge } = await import('/src/emulator/WebMsxBridge.ts')
    const { matrixKeyFor } = await import('/src/emulator/Keymap.ts')
    const { KeyboardModule } = await import('/src/models/Keyboard.ts')
    const { CartridgeInsertion } = await import('/src/interaction/Physics.ts')
    const { createAdaptiveQuality } = await import('/src/core/AdaptiveQuality.ts')
    const { createInteractions } = await import('/src/interaction/Interactions.ts')
    function requireState(ok, context) {
      if (!ok) throw new Error(context)
    }
    const near = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance

    // Four bits represent two physical aliases of each modifier. Visit every
    // possible held set followed by every new held set, including repeats.
    const basic = new ProceduralScreen(new Map())
    requireState(basic.height === 240 && basic.width === 272 &&
      basic.height === basic.texture.image.height && basic.width === basic.texture.image.width,
      'BASIC must send the border to the CRT at full resolution')
    const codes = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight']
    const setMask = mask => codes.forEach((code, i) => basic.sendKey(code, !!(mask & (1 << i))))
    for (let before = 0; before < 16; before++) {
      basic.boot()
      basic.update(2.3)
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

    // Two keys no other MSX has type what their caps show. BASIC starts with CAPS on.
    basic.boot()
    basic.update(2.3)
    for (const [code, alone, shifted] of [['Cedilla', 'Ç', 'ç'], ['NumpadEqual', '=', '=']]) {
      for (const shift of [false, true]) {
        basic.sendKey('Escape', true)
        basic.sendKey('ShiftLeft', shift)
        basic.sendKey(code, true)
        requireState(basic.inputLine === (shift ? shifted : alone), `${code} typed ${basic.inputLine}, shift=${shift}`)
      }
    }
    basic.stop()

    // Whatever is typed, the prompt comes back. A program that ran itself used to overflow the
    // stack, and a string that kept doubling outgrew the engine's limit.
    const enter = (line) => {
      basic.inputLine = line
      basic.sendKey('Enter', true)
      const prompt = basic.cells.slice(basic.cursor - 32, basic.cursor - 29) // "Ok" and a space
      requireState(prompt.join() === '47,75,0' && basic.cursor % 32 === 0, `no prompt after ${line}`)
    }
    const pieces = ['10 ', '20 ', 'RUN', 'END', 'NEW', 'LIST', 'CLS', 'PRINT ', 'LET ', 'COLOR ', 'A', 'A$', '"X"', '=',
      '+', '-', '*', '/', '(', ')', ',', ';', ' ', '9', '.', 'Ç', '10 RUN']
    let seed = 1
    const random = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      return (seed >>> 8) % n
    }
    basic.boot()
    basic.update(2.3)
    for (let i = 0; i < 20_000; i++) {
      enter(Array.from({ length: 1 + random(6) }, () => pieces[random(pieces.length)]).join(''))
    }
    for (const line of ['A$="X"', ...Array(40).fill('A$=A$+A$'), 'PRINT A$']) enter(line)

    // Every three-tap burst over two keys plus a cancelled A, on pages of 60, 30, 10 and 4 frames a
    // second. Both screens have to type every tap. The machine runs none to three frames for each
    // of the page, starts again before some bursts and, like C-BIOS, reads its keys on every third.
    const typed = []
    const down = new Set()
    const seen = new Set()
    let frames = 0
    const machineFrame = () => {
      if (++frames % 3 > 0) return
      typed.push(...[...down].filter((key) => !seen.has(key)))
      seen.clear()
      for (const key of down) seen.add(key)
    }
    // Exercise the real adapter in offline CI. Stand in only for the room
    // supplied by the external script, including a cartridge it refuses.
    const inserted = new Map()
    let gestures = 0
    const focus = document.activeElement
    window.wmsx = { Util: {} }
    window.WMSX = {
      start() {
        const host = document.getElementById(this.SCREEN_ELEMENT_ID)
        const canvas = document.createElement('canvas')
        canvas.id = 'wmsx-screen-canvas'
        canvas.width = 544
        canvas.height = 480
        canvas.tabIndex = 0
        host.append(canvas)
        canvas.focus()
        host.addEventListener('mousedown', () => gestures++)
      },
      room: {
        powerOff() {},
        machine: { powerIsOn: true, cpu: { getBUSCycles: () => frames * 262 * 228 } },
        keyboard: { processMSXKey: (key, isDown) => { if (isDown) down.add(key); else down.delete(key) } },
        cartridgeSlot: {
          cartridgeInserted: port => inserted.get(port) ?? null,
          removeCartridge: port => inserted.delete(port),
        },
        fileLoader: {
          loadFromContent(name, bytes, format, port) { if (bytes.length === 16384) inserted.set(port, bytes) },
        },
      },
    }
    const live = new WebMsxBridge()
    requireState(window.WMSX.ALLOW_URL_PARAMETERS === false, 'page URL overrides the emulator settings')
    requireState(document.activeElement === focus, 'external emulator stole focus')
    requireState(live.width === 272 && live.height === 240, 'magnified canvas changed the CRT signal')
    for (const type of ['click', 'keydown', 'touchend']) window.dispatchEvent(new Event(type))
    requireState(gestures === 3, 'an audio activation gesture never reached the hidden screen')
    for (const [port, slot] of ['A', 'B'].entries()) {
      const rom = new Uint8Array(16384)
      requireState(live.seat(slot, rom) && inserted.get(port) === rom, `wrong port for ${slot}`)
      requireState(!live.seat(slot, new Uint8Array(17)) && !inserted.has(port), 'refused ROM left its predecessor running')
    }
    const internal = {
      hasRead: () => true,
      sendKey(code, isDown) { if (isDown) typed.push(matrixKeyFor(code)) },
      update() {},
    }
    const input = createInteractions({ renderer: { shadowMap: {} } })
    const sent = new Set()
    const { sendKey } = input
    input.sendKey = (code, isDown) => {
      requireState(sent.has(code) !== isDown, `unbalanced edge ${code}/${isDown}`)
      if (isDown) sent.add(code)
      else sent.delete(code)
      sendKey.call(input, code, isDown)
    }
    const run = (dt, count) => {
      for (let i = 0; i < count; i++) {
        for (let n = random(4); n > 0; n--) machineFrame()
        input.update(dt)
      }
    }
    try {
      const actions = ['KeyA', 'Enter', null]
      for (input.screen of [internal, live]) for (const dt of [1 / 60, 1 / 30, 0.1, 0.25])
      for (const a of actions) for (const b of actions) for (const c of actions) {
        const burst = [a, b, c]
        if (random(4) === 0) frames = 0
        typed.length = 0
        for (const key of burst) {
          input.pressKey(key ?? 'KeyA')
          input.releaseKey(key ?? 'KeyA', '3d', key === null)
        }
        run(dt, 60)
        const wanted = burst.filter(Boolean).map((code) => matrixKeyFor(code))
        requireState(!down.size && typed.join() === wanted.join(), `tap burst ${wanted} at ${dt} s a frame typed ${typed}`)
      }
      // The button of the joystick goes to the machine without a cap in between.
      typed.length = 0
      input.onPress({ partId: 'joystick-button-a' })
      input.onRelease({ partId: 'joystick-button-a' }, false)
      run(0.1, 30)
      requireState(!down.size && typed.join() === 'SPACE', `joystick click typed ${typed}`)
      for (const first of ['3d', 'physical:Space']) {
        typed.length = 0
        input.pressKey('Space', '3d')
        input.pressKey('Space', 'physical:Space')
        input.releaseKey('Space', first)
        run(1 / 60, 30)
        requireState(down.has('SPACE') && typed.length === 1, `lost owner after ${first}`)
        input.setInputSuspended(true)
        requireState(!down.size, 'suspended key still down')
        input.setInputSuspended(false)
        run(1 / 60, 30)
      }
    } finally {
      input.dispose()
      live.dispose()
      window.dispatchEvent(new Event('click'))
      requireState(gestures === 3 && !document.getElementById(window.WMSX.SCREEN_ELEMENT_ID), 'bridge survived disposal')
      delete window.WMSX
      delete window.wmsx
    }

    // One real keyboard spring, with only the GPU buffer replaced by a reader.
    const keyboard = new KeyboardModule()
    let y = 0
    keyboard.keys.set('KeyA', {
      mesh: { instanceMatrix: {}, setMatrixAt: (_, matrix) => { y = matrix.elements[13] } },
      index: 0, seat: { x: 0, y: 0, z: 0 }, yaw: 0, travel: 0, velocity: 0, target: 0,
    })
    const gpu = { domElement: { width: 1152 }, setRenderTarget() {}, render() {} }
    for (const hz of [5, 15, 24, 30, 50, 51, 54, 55, 60, 90, 120, 144, 240]) {
      const tube = new ScreenPipeline(gpu, () => {})
      const cartridge = new CartridgeInsertion()
      requireState(!cartridge.moving, `an empty slot moves, ${hz} Hz`)
      let warmth = 0
      for (const on of [true, false]) {
        if (on) keyboard.pressKey('KeyA')
        else keyboard.releaseKey('KeyA')
        tube.setPower(on)
        cartridge.push(Number(on))
        let seats = 0
        const label = `${hz} Hz, on=${on}`
        requireState(cartridge.moving, `a push left the cartridge asleep, ${label}`)
        for (let frame = 0; frame < hz * 12; frame++) {
          const dt = 1 / hz
          keyboard.update(dt)
          requireState(y >= -0.0026 && y <= 0, `key travel ${y}, ${label}`)
          tube.update(dt)
          const next = tube.warmth
          requireState(on ? next >= warmth && next <= 1 : next <= warmth && next >= 0, `CRT ramp, ${label}`)
          warmth = next
          const u = cartridge.step(dt)
          requireState(u >= 0 && u <= 1, `cartridge depth, ${label}`)
          if (cartridge.consumeSeated()) seats++
        }
        requireState(!keyboard.update(1 / hz) && y === (on ? -0.0026 : 0), `key rest, ${label}`)
        requireState(warmth === Number(on), `CRT endpoint, ${label}`)
        requireState(!cartridge.moving && cartridge.seated === on && seats === Number(on), `detent, ${label}`)
        const rest = cartridge.u
        requireState(on ? near(rest, 0.9536, 1e-4) : rest < 1e-6, `rest at ${rest}, ${label}`)
        if (!on) continue
        // A knock makes the seated cartridge wobble where it is, and then it sleeps again.
        cartridge.nudge(0.6)
        requireState(cartridge.moving, `a knock left the cartridge asleep, ${label}`)
        for (let frame = 0; frame < hz * 10; frame++) cartridge.step(1 / hz)
        requireState(!cartridge.moving && cartridge.u === rest, `a knock moved the cartridge to ${cartridge.u}, ${label}`)
      }
    }

    // Time must not slow down with the picture. Clamped steps used to run every
    // animation in slow motion below 15 fps, up to ten times on a software renderer.
    const three = await import('/node_modules/.vite/deps/three.js')
    const { Engine } = await import('/src/core/Engine.ts')
    const { CameraRig } = await import('/src/core/CameraRig.ts')
    const { Joystick } = await import('/src/models/Joystick.ts')
    const { createCrtMonitor } = await import('/src/models/CrtMonitor.ts')
    for (const hz of [4, 8, 15, 60]) {
      const run = (seconds, update) => {
        for (let frame = 0; frame < Math.round(seconds * hz); frame++) update(1 / hz)
      }
      const controls = createInteractions({ renderer: { shadowMap: {} } })
      const monitor = createCrtMonitor()
      const rig = new CameraRig(new three.PerspectiveCamera(), document.createElement('div'))
      const stick = new Joystick()
      const cap = new KeyboardModule()
      const screen = new ScreenPipeline(gpu, () => {})
      try {
        let swung = 0 // Cable.step() ignores anything past 1/30 s
        controls.cables.push({ step: dt => { swung += Math.min(dt, 1 / 30); return false }, disturb() {} })
        controls.powerOn = true
        run(3, dt => controls.update(dt))
        requireState(near(swung, 3, 1e-9), `${hz} fps cable ${swung}`)
        requireState(near(controls.localWarmth, 1 - Math.exp(-3 / 1.5), 1e-9), `${hz} fps lamp ${controls.localWarmth}`)

        const rocker = { rotation: { x: 0.16 } }
        const shadowMap = { needsUpdate: false }
        monitor.chin = { rocker, led: {}, ledLight: {} }
        monitor.renderer = { shadowMap, toneMappingExposure: 0.72 }
        monitor.setPower(true)
        run(3, dt => monitor.update(dt))
        requireState(near(monitor.power.warmth, 1 - Math.exp(-3 / 1.45), 1e-9), `${hz} fps tube ${monitor.power.warmth}`)
        requireState(shadowMap.needsUpdate && rocker.rotation.x === -0.16, 'stale shadow during CRT switch travel')
        shadowMap.needsUpdate = false
        monitor.update(1 / hz)
        requireState(!shadowMap.needsUpdate, 'settled CRT switch still invalidates shadows')

        rig.jumpTo({ azimuth: 0, elevation: 20, distance: 1, target: [0, 0, 0] })
        rig.goalAzimuth = 1
        run(1, dt => rig.update(dt))
        requireState(near(rig.curAzimuth, 1 - Math.exp(-9), 1e-9), `${hz} fps camera ${rig.curAzimuth}`)
        // Left alone for eight seconds it turns by itself, until somebody touches something.
        const turned = (seconds) => {
          const from = rig.curAzimuth
          run(seconds, dt => rig.update(dt))
          return rig.curAzimuth - from
        }
        rig.setAutoRotate(true)
        rig.jumpTo({})
        requireState(turned(8) === 0 && turned(8) > 0.2, `${hz} fps camera does not turn by itself`)
        rig.notifyInteraction()
        turned(2)
        requireState(turned(6) === 0, `${hz} fps camera turns under the visitor's hand`)
        rig.setAutoRotate(false)
        requireState(turned(20) === 0, `${hz} fps camera turns while told not to`)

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

        screen.setPower(true)
        run(1, dt => screen.update(dt))
        requireState(near(screen.warmth, 1 - Math.exp(-1 / 0.5), 1e-9), `${hz} fps picture ${screen.warmth}`)
        const glow = screen.crt.uniforms.decay.value.y
        requireState(near(glow, Math.exp(-1 / hz / 0.024), 1e-9), `${hz} fps afterglow ${glow}`)
        run(1.25, dt => screen.update(dt))
        requireState(screen.internal.mode === 'basic', `${hz} fps BASIC still in ${screen.internal.mode}`)
      } finally {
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
      engine.onContextRestored()
      requireState(engine.lifecycle === 'ready', 'spurious restore restarted a healthy engine')
      let losses = 0
      engine.onRenderInterrupted(() => losses++)
      engine.onContextLost()
      engine.onContextLost()
      requireState(losses === 1 && engine.lifecycle === 'context-lost', 'lost context announced twice')
      const paused = simulated
      clock += 100
      engine.tick()
      requireState(simulated === paused, 'scene advanced during context loss')
      engine.onContextRestored()
      requireState(engine.lifecycle === 'running-warming', 'restored before a new frame')

      const { PostFX } = await import('/src/core/PostFX.ts')
      const fx = new PostFX(engine.renderer, engine.scene, engine.camera)
      fx.setSize(16, 9)
      const original = fx.passes.antialias
      const { debug } = engine.renderer
      const handler = debug.onShaderError
      original.render = () => debug.onShaderError()
      fx.primeEffects()
      const fallback = fx.passes.antialias
      fx.setQuality('low')
      requireState(fallback !== original && fx.passes.antialias === fallback && debug.onShaderError === handler,
        'SMAA shader rejection must select the fallback in both profiles and restore the error handler')
    } finally {
      engine.dispose()
      host.remove()
      delete performance.now
      window.requestAnimationFrame = nextFrame
    }

    // A busy browser may never be idle. Change profiles mid-link and
    // resolve each promise separately so a premature draw is observable.
    const { deferAmbientOcclusion } = await import('/src/core/warmup.ts')
    const idle = window.requestIdleCallback
    try {
      let schedule
      window.requestIdleCallback = (run, options) => { schedule = { run, timeout: options?.timeout } }
      const quality = { tier: 0 }
      const links = []
      const effects = {
        passes: { ao: { enabled: false } },
        linkEffects() {
          requireState(this.passes.ao.enabled, 'AO absent from the link request')
          const link = Promise.withResolvers()
          links.push(link)
          return link.promise
        },
      }
      let renders = 0
      deferAmbientOcclusion({ requestRender() { renders++ } }, effects, quality)
      requireState(schedule.timeout > 0 && schedule.timeout <= 1000, 'AO can wait indefinitely for idle')
      schedule.run()
      requireState(!effects.passes.ao.enabled, 'high AO enabled before linking')
      effects.passes.ao = { enabled: false }
      quality.tier = 1
      links[0].resolve()
      await null
      requireState(links.length === 2 && !effects.passes.ao.enabled && renders === 0, 'low AO used high programs')
      links[1].resolve()
      await null
      requireState(effects.passes.ao.enabled && renders === 1, 'linked AO never displayed')
    } finally {
      window.requestIdleCallback = idle
    }

    // Exercise the unlocked controller with the actual intervals of a 60 Hz
    // presentation cap. A genuine slowdown must still cause a transition.
    Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false })
    try {
      for (const hz of [75, 80, 85, 90]) {
        let present
        const quality = createAdaptiveQuality({
          setAdaptivePixelRatioCap() {}, onResize() {}, onPresented(fn) { present = fn },
        }, { setQuality() {}, passes: { ao: {} } })
        let now = 0
        for (let frame = 1; frame <= 300; frame++) {
          now = Math.ceil(frame * hz / 60) * 1000 / hz
          present(now)
        }
        requireState(quality.tier === 0, `quality fell with the cap on a ${hz} Hz display`)
        for (let frame = 0; frame < 180; frame++) present(now += frame % 2 ? 35 : 16)
        requireState(quality.tier > 0, 'no response to sustained slow frames')
      }
    } finally {
      delete navigator.webdriver
    }

    // A resolution reduction must use the original effective ratio, including
    // when an operator jumps directly between the two reduced tiers.
    for (const base of [0.25, 1, 1.5, 2]) {
      let ratio = base
      const quality = createAdaptiveQuality({
        renderer: { getPixelRatio: () => ratio },
        setAdaptivePixelRatioCap: cap => { ratio = Math.min(base, cap) },
        onPresented() {}, onResize() {},
      }, { setQuality() {}, passes: { ao: {} } })
      for (let from = 0; from <= 4; from++) {
        for (let to = 0; to <= 4; to++) {
          quality.lock(from)
          quality.lock(to)
          quality.lock(NaN)
          requireState(quality.tier === to && ratio === base * [1, 1, 1, 0.75, 0.5][to],
            `DPR ${base}, tier ${from} → ${to}`)
        }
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
      // A ZIP or GZIP can carry the signature too, and WebMSX would unpack it.
      for (const archive of [[0x50, 0x4b], [0x1f, 0x8b]]) {
        const bytes = new Uint8Array(0x4010)
        bytes.set(archive)
        bytes.set([0x41, 0x42], 0x4000)
        requireState(!romInput.loadLocalRom(bytes, 'archive.rom'), `accepted an archive that starts with ${archive}`)
      }
    } finally {
      romInput.dispose()
    }

    const { HingeFlap, catenary } = await import('/src/interaction/Physics.ts')
    // HingeFlap across 13 frame rates + stalled frame reset (historical cover release bug).
    for (const hz of [5, 15, 24, 30, 50, 51, 54, 55, 60, 90, 120, 144, 240]) {
      const flap = new HingeFlap(1.4)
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

    // catenary(): low slack and reversed endpoints stay finite with fixed endpoints.
    const { Vector3 } = await import('/node_modules/.vite/deps/three.js')
    for (const [a, b, slack] of [
      [[0, 0, 0], [0.5, 0, 0], 0.002],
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
  })
  console.log('✓ 256 modifier transitions, 20,000 BASIC lines, 216 tap bursts, owner orders, joystick suspension, local ROM limits, HingeFlap/catenary, cartridge rest, camera rotation, 100 quality transitions')
}
