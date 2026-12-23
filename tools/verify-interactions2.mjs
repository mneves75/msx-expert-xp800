// SPEC §8 verification, corrected to the REAL InteractionsHandle API.
import { launchBrowser, targetUrl, WEBMSX_URL } from './browser.mjs'
import { UNUSED_SHADER_FEATURES } from './shrink.mjs'
const OFFLINE = process.argv.includes('--offline') || process.env.MSX_OFFLINE === '1'
const group = process.env.MSX_CI_GROUP
if (group !== undefined && (!OFFLINE || !['machine', 'interface'].includes(group))) {
  throw new Error('Invalid offline interaction group')
}
const SOFTWARE = process.env.MSX_SOFTWARE_RENDERER === '1'
const ANIMATION_TIMEOUT = SOFTWARE ? 120_000 : 30_000
const READY_TIMEOUT = SOFTWARE ? 120_000 : 60_000
const browser = await launchBrowser(SOFTWARE ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [])
try {
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
await page.addInitScript(() => {
  const original = HTMLCanvasElement.prototype.getContext
  window.__webgl2Contexts = []
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = original.call(this, type, ...rest)
    if (type === 'webgl2' && context && !window.__webgl2Contexts.includes(context)) window.__webgl2Contexts.push(context)
    return context
  }
})
// Which programs were linked, which of them were drawn before and after the scene was ready, and
// every switch their shaders turned on.
await page.addInitScript(() => {
  const gl = WebGL2RenderingContext.prototype
  const names = new WeakMap()
  const programs = new Map()
  window.__programs = programs
  window.__shaderSwitches = new Set()
  let current
  const before = (method, hook) => {
    const original = gl[method]
    gl[method] = function (...args) {
      hook(...args)
      return original.apply(this, args)
    }
  }
  before('shaderSource', (shader, source) => {
    names.set(shader, /#define SHADER_NAME (.*)/.exec(source)?.[1] ?? 'sem nome')
    for (const [, name] of source.matchAll(/^#define (\w+)/gm)) window.__shaderSwitches.add(name)
  })
  before('attachShader', (program, shader) => programs.set(program, { name: names.get(shader) }))
  before('linkProgram', (program) => { programs.get(program).late = window.__msxReady === true })
  before('useProgram', (program) => { current = programs.get(program) })
  for (const draw of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
    before(draw, () => { if (current) current[window.__msxReady === true ? 'drawnAfter' : 'drawnBefore'] = true })
  }
})
const errs = []
const collectErrors = (target) => {
  target.on('pageerror', (error) => errs.push(String(error)))
  target.on('console', (message) => {
    const blockedScript = OFFLINE && message.location().url === WEBMSX_URL && /ERR_FAILED/.test(message.text())
    if (message.type() === 'error' && !blockedScript) errs.push(message.text())
  })
}
collectErrors(page)
let blockedCdn = 0
if (OFFLINE) await page.route(WEBMSX_URL, (route) => { blockedCdn += 1; return route.abort('failed') })
console.log(`Mode: ${OFFLINE ? 'offline — CDN blocked; fallback required' : 'online — real CDN promotion required'}`)
await page.goto(targetUrl(), { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__msxReady === true, null, { timeout: READY_TIMEOUT })
// Functional CI keeps the real GPU pipeline and CSS viewport, at a smaller buffer.
// Default-resolution visual/performance evidence belongs to shoot.mjs/profile.mjs.
// Shading dominates a software frame, and no check here reads a pixel except I22. The
// machine group only waits on mechanics, so after boot it also skips the desk mirror,
// whose target has a fixed minimum size. The interface group keeps rendering it.
if (SOFTWARE) {
  const graphics = await page.evaluate((mirror) => {
    const { engine } = window.__msx
    engine.maxPixelRatio = 0.1
    engine.handleResize()
    if (!mirror) engine.modules.find((module) => module.name === 'Desk').setReflectionEnabled(false)
    const gl = engine.renderer.getContext()
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return { renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown', mirror,
      width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, dpr: engine.renderer.getPixelRatio() }
  }, group !== 'machine')
  if (!/swiftshader/i.test(graphics.renderer)) throw new Error('Requested SwiftShader renderer was not selected')
  console.log(`Functional software graphics: ${JSON.stringify(graphics)}`)
}

const R = []
const check = (id, name, pass, detail = '') => {
  R.push({ id, pass })
  console.log(`${pass ? '✓' : '✗'} ${id} ${name}${detail ? ` — ${detail}` : ''}`)
}

if (group !== 'machine') {
  // A program that boot links but no frame draws makes the first visit wait for nothing: linking
  // for the canvas or before the last light did that to 29 of 79. One that boot misses freezes
  // the frame that first needs it. A single frame with nothing culled shows both.
  const programs = await page.evaluate(async () => {
    const { engine, scene } = window.__msx
    const culled = []
    scene.traverse((object) => { if (object.frustumCulled) culled.push(object) })
    for (const object of culled) object.frustumCulled = false
    engine.renderer.shadowMap.needsUpdate = true
    const last = engine.lastPresentedAt
    engine.requestRender(2)
    while (engine.isHealthy && engine.lastPresentedAt <= last) await new Promise(requestAnimationFrame)
    for (const object of culled) object.frustumCulled = true
    const all = [...window.__programs.values()]
    const list = (keep) => all.filter(keep).map(({ name }) => name)
    return {
      total: all.length,
      missed: list((program) => program.late || (program.drawnAfter && !program.drawnBefore)),
      // The environment is drawn once at boot. The other two belong to meshes hidden until needed.
      unused: list((program) => !program.drawnAfter && !/^(PMREM|studio-env|teclado-proxy$|realce-interacao$)/.test(program.name)),
    }
  })
  check('I36', 'o boot compila exatamente os programas que os quadros usam',
    programs.total > 0 && programs.missed.length === 0 && programs.unused.length === 0, JSON.stringify(programs))
}

if (group === 'interface') {
  // Match the stationary desktop left by the machine probes.
  await page.evaluate(() => window.__msx.interactions.setAutoRotate(false))
} else {
const out = await page.evaluate(async ({ offline, animationTimeout }) => {
  const itx = window.__msx.interactions
  const S = () => itx.getState()
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const until = async (predicate, label) => {
    const deadline = performance.now() + animationTimeout
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${label}`)
      await wait(50)
    }
  }
  const o = {}

  // Power ramp
  itx.setPower(false)
  await until(() => S().power.warmth === 0, 'initial tube cooldown')
  o.offWarmth = S().power.warmth
  const { renderer } = window.__msx.engine
  const readPixels = renderer.readRenderTargetPixelsAsync
  const getImage = CanvasRenderingContext2D.prototype.getImageData
  let reads = 0
  renderer.readRenderTargetPixelsAsync = function (...args) {
    reads++
    return readPixels.apply(this, args)
  }
  CanvasRenderingContext2D.prototype.getImageData = function (...args) {
    if (this.canvas.width === 6 && this.canvas.height === 6) reads++
    return getImage.apply(this, args)
  }
  itx.setPower(true)
  await until(() => S().power.warmth > 0.02, 'warm-up begins')
  o.earlyWarmth = S().power.warmth
  await until(() => S().power.warmth > 0.95 && S().emulator !== null, 'warm-up finishes')
  o.lateWarmth = S().power.warmth
  await until(() => itx.screen.crt.frameAverage.b > 0.8, 'blue BASIC spill')
  renderer.readRenderTargetPixelsAsync = readPixels
  CanvasRenderingContext2D.prototype.getImageData = getImage
  o.spillReads = reads
  o.spill = { ...itx.screen.crt.frameAverage }
  // Force the narrow boundary that the coarse 2% publication cadence used to miss.
  // TS-private fields are intentionally inspected elsewhere in this probe too.
  itx.crt.warmth = 0.99
  itx.publish()
  itx.crt.warmth = 0.996
  itx.update(0)
  o.readyWarmth = S().power.warmth
  o.directReadyWarmth = itx.crt.power.warmth
  o.powerOn = S().power.on
  o.emulator = S().emulator

  // Typing must reach the active screen source as real down/up pairs.
  const typedCodes = ['KeyP', 'KeyR', 'KeyI', 'KeyN', 'KeyT']
  const typedEvents = []
  const typedScreen = itx.screen
  const originalTypedSendKey = typedScreen?.sendKey
  if (typedScreen && typeof originalTypedSendKey === 'function') {
    typedScreen.sendKey = function (code, down) {
      typedEvents.push([code, down])
      return originalTypedSendKey.call(this, code, down)
    }
  }
  try {
    for (const code of typedCodes) {
      itx.tapKey(code)
      await until(() => typedEvents.some(([key, down]) => key === code && !down),
        `${code} tap completes`)
    }
  } finally {
    if (typedScreen && typeof originalTypedSendKey === 'function') {
      typedScreen.sendKey = originalTypedSendKey
    }
  }
  o.typedEvents = typedEvents

  // A physical key is owned once: repeats stay inside the bridge, while Ctrl shortcuts
  // that were never captured remain available to the browser.
  const physicalEvents = []
  const downstream = []
  const physicalScreen = itx.screen
  const originalPhysicalSendKey = physicalScreen?.sendKey
  const observe = (event) => downstream.push([event.type, event.code])
  document.addEventListener('keydown', observe)
  document.addEventListener('keyup', observe)
  if (physicalScreen && typeof originalPhysicalSendKey === 'function') {
    physicalScreen.sendKey = function (code, down) {
      physicalEvents.push([code, down])
      return originalPhysicalSendKey.call(this, code, down)
    }
  }
  try {
    const down = new KeyboardEvent('keydown', {
      code: 'Space', key: ' ', bubbles: true, cancelable: true,
    })
    const repeat = new KeyboardEvent('keydown', {
      code: 'Space', key: ' ', repeat: true, bubbles: true, cancelable: true,
    })
    const textEntry = document.createElement('input')
    document.body.append(textEntry)
    document.body.dispatchEvent(down)
    textEntry.dispatchEvent(repeat)
    await until(() => physicalEvents.some(([code, down]) => code === 'Space' && down),
      'Space contact closes')
    // Keep physical Space held while its 3D cap is tapped and two short
    // strokes of the same letter finish before the next animation frame.
    itx.pressKey('Space')
    itx.releaseKey('Space')
    for (const key of ['KeyA', 'KeyA', 'Enter']) {
      itx.pressKey(key)
      itx.releaseKey(key)
    }
    await until(() => physicalEvents.some(([key, down]) => key === 'Enter' && !down),
      'Enter follows both short strokes')
    textEntry.dispatchEvent(new KeyboardEvent('keyup', {
      code: 'Space', key: ' ', bubbles: true, cancelable: true,
    }))
    textEntry.remove()
    await until(() => physicalEvents.some(([code, down]) => code === 'Space' && !down),
      'Space contact opens')
    document.body.dispatchEvent(new KeyboardEvent('keydown', {
      code: 'KeyA', key: 'a', ctrlKey: true, bubbles: true, cancelable: true,
    }))
    document.body.dispatchEvent(new KeyboardEvent('keyup', {
      code: 'KeyA', key: 'a', bubbles: true, cancelable: true,
    }))
    o.physicalDefaultsPrevented = down.defaultPrevented && repeat.defaultPrevented
  } finally {
    document.removeEventListener('keydown', observe)
    document.removeEventListener('keyup', observe)
    if (physicalScreen && typeof originalPhysicalSendKey === 'function') {
      physicalScreen.sendKey = originalPhysicalSendKey
    }
  }
  o.physicalEvents = physicalEvents
  o.downstreamKeys = downstream

  // Reset releases the emulated key immediately, but the browser stroke may still be
  // held. Repeats stay captured; a fresh non-repeat can replace the tombstone.
  const lifecycleDownstream = []
  const observeLifecycle = (event) => lifecycleDownstream.push([event.type, event.code])
  document.addEventListener('keydown', observeLifecycle)
  document.addEventListener('keyup', observeLifecycle)
  const lifecycleDown = new KeyboardEvent('keydown', {
    code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true,
  })
  const lifecycleRepeat = new KeyboardEvent('keydown', {
    code: 'ArrowDown', key: 'ArrowDown', repeat: true, bubbles: true, cancelable: true,
  })
  const lifecycleFresh = new KeyboardEvent('keydown', {
    code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true,
  })
  document.body.dispatchEvent(lifecycleDown)
  itx.fireReset()
  const tombstoned = itx.physicalKeys.get('ArrowDown')?.released === true
  document.body.dispatchEvent(lifecycleRepeat)
  document.body.dispatchEvent(lifecycleFresh)
  const renewed = itx.physicalKeys.get('ArrowDown')?.released === false
  document.body.dispatchEvent(new KeyboardEvent('keyup', {
    code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true,
  }))
  document.removeEventListener('keydown', observeLifecycle)
  document.removeEventListener('keyup', observeLifecycle)
  o.lifecycleOwnership = {
    tombstoned,
    renewed,
    cleared: !itx.physicalKeys.has('ArrowDown'),
    defaultsPrevented:
      lifecycleDown.defaultPrevented &&
      lifecycleRepeat.defaultPrevented &&
      lifecycleFresh.defaultPrevented,
    downstream: lifecycleDownstream,
  }

  // Browser/OS cancellation releases the gesture but must not turn into a click.
  const picker = itx.picker
  const voltageBeforeCancel = itx.voltage240
  if (!picker || !itx.voltageSelector) throw new Error('Cancellation test requires the real picker and voltage selector')
  {
    const hit = {
      object: itx.voltageSelector,
      partId: 'voltage-selector',
      label: 'Seletor de voltagem',
      cursor: 'pointer',
      keyCode: undefined,
      instanceId: undefined,
      point: new window.__msx.three.Vector3(),
      distance: 0,
      userData: itx.voltageSelector.userData,
    }
    const arm = () => {
      picker.activeHit = hit
      picker.activePointerId = 77
      picker.activeDragged = false
    }
    arm()
    picker.onPointerUp(new PointerEvent('pointerup', { pointerId: 77 }))
    o.voltagePositiveControl = itx.voltage240 !== voltageBeforeCancel
    arm()
    picker.onPointerUp(new PointerEvent('pointerup', { pointerId: 77 }))
    arm()
    picker.onPointerCancel(new PointerEvent('pointercancel', { pointerId: 77 }))
  }
  o.cancelPreservedVoltage = itx.voltage240 === voltageBeforeCancel

  // Cartridge A insert/eject with state reflection
  const before = S().slotA
  itx.insertCartridge('A')
  await until(() => itx.slots.get('A').phase === 'inserido', 'cartridge physically seated')
  o.slotAAfterInsert = S().slotA?.name ?? null
  await until(() => offline ? itx.screen.fallbackReason !== null : S().emulator === 'webmsx',
    offline ? 'blocked CDN activates fallback' : 'real WebMSX promotion')
  o.promoted = S().emulator === 'webmsx'
  o.fallbackNote = S().note
  o.fallbackWithCartridge = S().emulator === 'procedural' && S().slotA !== null
  itx.ejectCartridge('A')
  await until(() => itx.slots.get('A').phase === 'vazio' && S().emulator === 'procedural',
    'cartridge ejected and BASIC restored')
  o.slotAAfterEject = S().slotA?.name ?? null
  o.slotABefore = before?.name ?? null
  o.emulatorAfterEject = S().emulator
  // Privados de TS são visíveis em runtime: é a fresta pela qual a sonda enxerga
  // o estado interno da ProceduralScreen sem ampliar a API pública.
  const proc = itx.screen?.routed?.procedural
  o.ghostSlots = proc ? [...proc.cartridges.keys()] : null

  // Soft reset via slot cover push
  const resetSource = itx.screen
  if (!resetSource) throw new Error('Reset test requires a running screen')
  const originalReset = resetSource.reset
  let resetCalls = 0
  resetSource.reset = function () { resetCalls += 1; return originalReset.call(this) }
  try {
    // A stalled frame must not release the synthetic press before its switch closes.
    const engine = window.__msx.engine
    engine.stop()
    try { itx.reset(); await wait(250) } finally { engine.start() }
    await until(() => [...itx.slots.values()].every((rig) => !rig.pushing && !rig.flap.moving),
      'reset cover completes its push and return')
    o.resetCalls = resetCalls
  } finally { resetSource.reset = originalReset }

  // Display modes
  itx.setWireframe(true); await wait(150); o.wireframe = S().wireframe
  itx.setWireframe(false)
  itx.setXRay(true); await wait(150); o.xray = S().xray
  itx.setXRay(false)

  // Auto-rotate flag
  itx.setAutoRotate(true); o.autoRotate = S().autoRotate
  itx.setAutoRotate(false)

  const camera = window.__msx.cameraRig
  const initialPose = camera.getPose()
  camera.jumpTo({ ...initialPose, azimuth: initialPose.azimuth + 25, distance: initialPose.distance * 1.2 })
  o.cameraChanged = JSON.stringify(camera.getPose()) !== JSON.stringify(initialPose)
  itx.resetView()
  o.resetView = JSON.stringify(camera.getPose()) === JSON.stringify(initialPose)

  // Power off ramp
  const beforeOff = S().power.warmth
  itx.setPower(false)
  await until(() => S().power.warmth < beforeOff, 'cooldown begins')
  o.midOff = S().power.warmth
  await until(() => S().power.warmth === 0, 'cooldown finishes')
  o.finalOff = S().power.warmth

  return o
}, { offline: OFFLINE, animationTimeout: ANIMATION_TIMEOUT })

check('I3a', 'power liga', out.powerOn === true)
check('I3f', 'BASIC ilumina a cena sem ler pixels de volta',
  out.spillReads === 0 && out.spill.b > out.spill.r && out.spill.b > out.spill.g,
  JSON.stringify({ reads: out.spillReads, colour: out.spill }))
check('I3b', 'CRT warm-up é rampa', out.earlyWarmth < out.lateWarmth && out.earlyWarmth < 0.9, `${out.earlyWarmth.toFixed(2)}→${out.lateWarmth.toFixed(2)}`)
check('I3e', 'CRT publica estado pronto', out.readyWarmth >= 0.995, `publicado=${out.readyWarmth.toFixed(3)} direto=${out.directReadyWarmth.toFixed(3)}`)
check('I3c', 'fonte de tela ativa', out.emulator === 'webmsx' || out.emulator === 'procedural', String(out.emulator))
const expectedTypedEvents = ['KeyP', 'KeyR', 'KeyI', 'KeyN', 'KeyT']
  .flatMap((code) => [[code, true], [code, false]])
check(
  'I6',
  'tapKey envia pares reais ao emulador',
  JSON.stringify(out.typedEvents) === JSON.stringify(expectedTypedEvents),
  JSON.stringify(out.typedEvents),
)
check(
  'I6a',
  'tecla física preserva a posse e dois toques rápidos chegam separados',
  out.physicalDefaultsPrevented === true &&
    JSON.stringify(out.physicalEvents.filter(([, down]) => down).map(([key]) => key)) ===
      JSON.stringify(['Space', 'KeyA', 'KeyA', 'Enter']) &&
    out.physicalEvents.filter(([key, down]) => key === 'KeyA' && !down).length === 2 &&
    out.physicalEvents.at(-1)?.[0] === 'Space',
  JSON.stringify(out.physicalEvents),
)
check(
  'I6b',
  'atalho Ctrl não capturado continua no navegador',
  JSON.stringify(out.downstreamKeys) === JSON.stringify([['keydown', 'KeyA'], ['keyup', 'KeyA']]),
  JSON.stringify(out.downstreamKeys),
)
check(
  'I6c',
  'reset preserva posse física até keyup ou novo keydown',
  out.lifecycleOwnership?.tombstoned === true &&
    out.lifecycleOwnership?.renewed === true &&
    out.lifecycleOwnership?.cleared === true &&
    out.lifecycleOwnership?.defaultsPrevented === true &&
    out.lifecycleOwnership?.downstream?.length === 0,
  JSON.stringify(out.lifecycleOwnership),
)
check('I7', 'pointerup aciona seletor; pointercancel preserva a voltagem', out.voltagePositiveControl === true && out.cancelPreservedVoltage === true)
check('I4a', 'inserir cartucho A reflete no estado', out.slotAAfterInsert !== null, String(out.slotAAfterInsert))
check('I4b', 'ejetar cartucho A reflete no estado', out.slotAAfterEject === null, String(out.slotAAfterEject))
// `out.promoted` é exigido de propósito: sem a promoção real ao WebMSX a ejeção cai
// na procedural ainda ativa e o caminho do cartucho-fantasma nem é percorrido — um
// verde assim seria uma verificação que não aconteceu. CDN fora do ar = falha honesta.
if (OFFLINE) {
  check('I4offline', 'CDN bloqueada mantém fallback utilizável e ejeção limpa', blockedCdn > 0 && out.fallbackWithCartridge && !out.promoted && out.emulatorAfterEject === 'procedural' && Array.isArray(out.ghostSlots) && out.ghostSlots.length === 0, `requisições bloqueadas=${blockedCdn}`)
  check('I24', 'falha do WebMSX vira aviso no HUD', /emulador interno/.test(out.fallbackNote ?? ''), JSON.stringify(out.fallbackNote))
} else {
  check('I4c', 'ejetar o último cartucho volta do WebMSX ao BASIC sem cartucho-fantasma', out.promoted === true && out.emulatorAfterEject === 'procedural' && Array.isArray(out.ghostSlots) && out.ghostSlots.length === 0, `webmsx exercitado=${out.promoted} slots internos=${JSON.stringify(out.ghostSlots)}`)
}
check('I5', 'empurrar tampa chama reset da fonte uma vez', out.resetCalls === 1, `calls=${out.resetCalls}`)
check('I8a', 'wireframe', out.wireframe === true)
check('I8b', 'raio-X', out.xray === true)
check('I2', 'auto-rotação (flag)', out.autoRotate === true)
check('I9', 'resetView restaura uma pose realmente alterada', out.cameraChanged && out.resetView)
check('I3d', 'desligar faz rampa', out.midOff > 0.02 && out.finalOff < 0.05, `mid=${out.midOff.toFixed(2)} final=${out.finalOff.toFixed(3)}`)

// A rejected action must preserve the real state in both the readout and the HUD handle.
await page.selectOption('select[aria-label="Escolher o cartucho do slot A"]', 'arcade-vermelho')
await page.getByRole('button', { name: 'Inserir cartucho no slot A', exact: true }).click()
await page.waitForFunction(() => window.__msx.interactions.getState().slotA?.id === 'arcade-vermelho', null, { timeout: 5000 })
await page.selectOption('select[aria-label="Escolher o cartucho do slot B"]', 'arcade-vermelho')
const rejectedHud = await page.evaluate(() => {
  const { interactions, hud } = window.__msx
  const button = document.querySelector('button[aria-label="Inserir cartucho no slot B"]')
  if (!(button instanceof HTMLButtonElement) || !hud || typeof hud.render !== 'function') {
    throw new Error('HUD rejection test requires the actual controls and renderer')
  }
  const original = hud.render
  let renders = 0
  let publications = -1 // subscribe delivers the current snapshot immediately
  const unsubscribe = interactions.subscribe(() => { publications += 1 })
  hud.render = function (...args) { renders += 1; return original.apply(this, args) }
  try {
    button.click()
    const state = interactions.getState()
    const readout = [...document.querySelectorAll('.hud__readouts dt')]
      .find((element) => element.textContent === 'Slot B')?.nextElementSibling?.textContent
    return { slotA: state.slotA?.id, slotB: state.slotB, hudSlotB: hud.getState().slotB, readout, renders, publications }
  } finally {
    hud.render = original
    unsubscribe()
  }
})
check('I12', 'cartucho já usado é recusado sem inventar ocupação no HUD',
  rejectedHud.slotA === 'arcade-vermelho' && rejectedHud.slotB === null &&
  rejectedHud.hudSlotB === null && rejectedHud.readout === 'Sem cartucho', JSON.stringify(rejectedHud))
check('I12a', 'cada publicação redesenha o HUD uma única vez', rejectedHud.publications > 0 && rejectedHud.renders === rejectedHud.publications)
await page.evaluate(() => window.__msx.cameraRig.setAutoRotate(false))
await page.waitForFunction(() => {
  const { engine, cameraRig, interactions } = window.__msx
  return interactions.getState().power.warmth === 0 && cameraRig.isSettled &&
    interactions.slots.get('A').phase === 'inserido' && engine.framesRequested === 0 &&
    [...interactions.slots.values()].every((slot) => !slot.insertion.moving &&
      !slot.flap.moving && slot.approach.isSettled(1e-4))
}, null, { timeout: ANIMATION_TIMEOUT })
const idleMs = await page.evaluate(async (animationTimeout) => {
  const { engine } = window.__msx
  const deadline = performance.now() + animationTimeout
  let before = engine.renderer.info.render.frame
  let lastTick = engine.lastRafAt
  let quietSince = null
  while (performance.now() < deadline) {
    // A long GPU submission can block rAF while timers still run. Start the
    // observation on a live engine tick and require two full seconds of rest.
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (engine.lastRafAt === lastTick) continue
    lastTick = engine.lastRafAt
    const after = engine.renderer.info.render.frame
    if (after !== before) {
      quietSince = null
      before = after
    } else if (quietSince === null) quietSince = lastTick
    else if (lastTick - quietSince >= 2000) return lastTick - quietSince
  }
  throw new Error(`Powered-off scene did not settle within ${animationTimeout} ms`)
}, ANIMATION_TIMEOUT)
check('I12b', 'cartucho assentado com energia desligada deixa o render descansar', idleMs >= 2000, `repouso=${Math.round(idleMs)} ms`)
await page.getByRole('button', { name: 'Ejetar o cartucho do slot A', exact: true }).click()

// Keycap travel replaces the four incident-specific key probes. Measure real instances.
const keyHeights = () => page.evaluate(() => {
  const { scene, three } = window.__msx
  const matrix = new three.Matrix4()
  const heights = []
  scene.traverse((object) => {
    if (!object.isInstancedMesh || !object.name.startsWith('teclas')) return
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix)
      heights.push(matrix.elements[13])
    }
  })
  return heights
})
const travelResult = (before, during, after) => {
  if (!before.length || before.length !== during.length || before.length !== after.length) return false
  const deltas = during.map((y, i) => y - before[i])
  return deltas.some((dy) => dy < -0.001) && deltas.every((dy) => dy < 0.00001) &&
    after.every((y, i) => Math.abs(y - before[i]) < 0.00001)
}
const waitForKeyHeights = async (before, pressed) => {
  const deadline = Date.now() + (SOFTWARE ? ANIMATION_TIMEOUT : 15_000)
  while (Date.now() < deadline) {
    const heights = await keyHeights()
    if (before.length && heights.length === before.length && (pressed
      ? heights.some((y, i) => y - before[i] < -0.001)
      : heights.every((y, i) => Math.abs(y - before[i]) < 0.00001))) return heights
    await page.waitForTimeout(50)
  }
  throw new Error(`Key geometry did not ${pressed ? 'depress' : 'return to its seat'}`)
}
for (const code of ['KeyG', 'Space', 'Enter', 'ArrowUp', 'ArrowLeft', 'F1', 'Numpad7', 'NumpadEqual', 'ShiftLeft', 'Escape', 'ControlLeft', 'CapsLock']) {
  const before = await keyHeights()
  await page.evaluate((key) => window.__msx.interactions.pressKey(key), code)
  const during = await waitForKeyHeights(before, true)
  await page.evaluate((key) => window.__msx.interactions.releaseKey(key), code)
  const after = await waitForKeyHeights(before, false)
  check(`I13:${code}`, 'capa afunda e retorna ao assento', travelResult(before, during, after))
}

// Positive pointer proof: project the real G proxy, then drive actual mouse events.
await page.evaluate(() => {
  window.__msx.hud.setChromeVisible(false)
  window.__msxCamera({ azimuth: 10, elevation: 42, distance: 0.24, target: [-0.02, 0.01, 0.25] })
})
await page.waitForFunction(() => window.__msx.cameraRig.isSettled, null, { timeout: 15_000 })
const keyPoint = await page.evaluate(() => {
  const { scene, engine, three } = window.__msx
  let key = null
  scene.traverse((object) => { if (!key && object.userData?.keyCode === 'KeyG') key = object })
  if (!key) throw new Error('G key proxy missing')
  const point = key.getWorldPosition(new three.Vector3()).project(engine.camera)
  return { x: (point.x + 1) * innerWidth / 2, y: (1 - point.y) * innerHeight / 2 }
})
const pointerBefore = await keyHeights()
await page.mouse.move(keyPoint.x, keyPoint.y)
await page.mouse.down()
const pointerDuring = await waitForKeyHeights(pointerBefore, true)
const pickedKey = await page.evaluate(() => window.__msx.interactions.picker.activeHit?.keyCode)
await page.mouse.up()
const pointerAfter = await waitForKeyHeights(pointerBefore, false)
check('I14', 'ponteiro real pressiona G e solta sua capa', pickedKey === 'KeyG' && travelResult(pointerBefore, pointerDuring, pointerAfter))
await page.evaluate(() => { window.__msx.cameraRig.resetPose(true); window.__msx.hud.setChromeVisible(true) })

}

async function observeTyping(target, expected, type) {
  await target.evaluate(() => {
    const screen = window.__msx.interactions.screen
    const original = screen.sendKey
    window.__typedKeys = []
    screen.sendKey = function (code, down) {
      window.__typedKeys.push([code, down])
      return original.call(this, code, down)
    }
    window.__restoreTyping = () => { screen.sendKey = original }
  })
  try {
    await type()
    // A physical key reaches the emulator only once its 3D switch closes.
    await target.waitForFunction((keys) => keys.every((key) =>
      window.__typedKeys.some(([code, down]) => code === key && !down)
    ), expected, { timeout: ANIMATION_TIMEOUT })
    return await target.evaluate(() => ({
      power: window.__msx.interactions.getState().power.on,
      downs: window.__typedKeys.filter(([, down]) => down).map(([code]) => code),
      focused: document.activeElement?.classList.contains('hud__btn--primary') ?? false,
    }))
  } finally {
    await target.evaluate(() => { window.__restoreTyping(); delete window.__restoreTyping; delete window.__typedKeys })
  }
}

if (group !== 'machine') {
// O painel mobile precisa continuar fechável depois de rolar: o cabeçalho fica visível,
// tocar fora fecha e o grip aceita um gesto curto para baixo.
// Reuse the already-booted WebGL scene at mobile viewport to avoid a second 3D/SwiftShader boot.
const mobilePage = page
const liveContexts = await mobilePage.evaluate(() => ({
  created: window.__webgl2Contexts.length,
  live: window.__webgl2Contexts.filter((context) => !context.isContextLost()).length,
}))
check('I32', 'só o contexto WebGL2 da cena continua vivo após o boot', liveContexts.live === 1, JSON.stringify(liveContexts))
await mobilePage.setViewportSize({ width: 390, height: 844 })
await mobilePage.waitForFunction(() => document.querySelector('.hud')?.getAttribute('data-sheet') === 'closed', null, { timeout: 10_000 })
await mobilePage.click('.hud__sheet-toggle')
await mobilePage.waitForFunction(() => {
  const panel = document.querySelector('.hud__console')
  if (!(panel instanceof HTMLElement)) return false
  const rect = panel.getBoundingClientRect()
  return rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
    panel.getAnimations().every((animation) => animation.playState === 'finished')
}, null, { timeout: 15_000 })
const mobileSheet = await mobilePage.evaluate(() => {
  const panel = document.querySelector('.hud__console')
  const close = document.querySelector('.hud__sheet-close')
  if (!(panel instanceof HTMLElement) || !(close instanceof HTMLElement)) return null
  panel.scrollTop = 800
  const rect = close.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
  return {
    scrollTop: panel.scrollTop,
    closeVisible: rect.bottom > 0 && rect.top < innerHeight,
    closeTargetable: hit === close || close.contains(hit),
  }
})
check(
  'I11a',
  'fechar permanece visível após rolar o painel mobile',
  mobileSheet?.scrollTop > 0 &&
    mobileSheet.closeVisible === true &&
    mobileSheet.closeTargetable === true,
  JSON.stringify(mobileSheet),
)
await mobilePage.mouse.click(195, 150)
const backdropResult = await mobilePage.evaluate(() => ({
  sheet: document.querySelector('.hud')?.getAttribute('data-sheet'),
  focusReturned: document.activeElement?.matches('.hud__sheet-toggle') === true,
}))
check(
  'I11c',
  'toque fora fecha o painel mobile e devolve o foco',
  backdropResult.sheet === 'closed' && backdropResult.focusReturned,
  JSON.stringify(backdropResult),
)

if (backdropResult.sheet !== 'closed') {
  await mobilePage.evaluate(() => {
    const close = document.querySelector('.hud__sheet-close')
    if (close instanceof HTMLButtonElement) close.click()
  })
}
await mobilePage.click('.hud__sheet-toggle')
const closedBySwipe = await mobilePage.evaluate(() => {
  const panel = document.querySelector('.hud__console')
  const head = document.querySelector('.hud__sheet-head')
  if (!(panel instanceof HTMLElement) || !(head instanceof HTMLElement)) return false
  panel.scrollTop = 0
  head.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true,
    button: 0,
    clientX: 195,
    clientY: 320,
    isPrimary: true,
    pointerId: 11,
    pointerType: 'touch',
  }))
  head.dispatchEvent(new PointerEvent('pointerup', {
    bubbles: true,
    button: 0,
    clientX: 195,
    clientY: 390,
    isPrimary: true,
    pointerId: 11,
    pointerType: 'touch',
  }))
  return document.querySelector('.hud')?.getAttribute('data-sheet') === 'closed'
})
check('I11d', 'arrastar o grip para baixo fecha o painel mobile', closedBySwipe === true)
await mobilePage.click('.hud__sheet-toggle')
await mobilePage.keyboard.press('Shift+Tab')
const reverseFocus = await mobilePage.evaluate(() => ({
  inside: document.querySelector('.hud__console').contains(document.activeElement),
  last: document.activeElement?.getAttribute('aria-pressed') !== null &&
    document.activeElement?.textContent.includes('Rotação automática'),
}))
await mobilePage.keyboard.press('Tab')
const forwardFocus = await mobilePage.evaluate(() => document.activeElement?.matches('.hud__sheet-close'))
check('I11e', 'Tab e Shift+Tab mantêm o foco dentro do painel modal', reverseFocus.inside && reverseFocus.last && forwardFocus)
await mobilePage.keyboard.press('Escape')
check('I11f', 'Escape fecha e restaura o foco', await mobilePage.evaluate(() =>
  document.querySelector('.hud')?.getAttribute('data-sheet') === 'closed' &&
  document.activeElement?.matches('.hud__sheet-toggle')))
// Com a folha fechada, avisos disparados pela cena (slot ocupado, cartucho recusado)
// precisam ser vistos e anunciados — o console está inert e fora da tela.
const closedSheetNote = await mobilePage.evaluate(async () => {
  const blockedBy = (element) => {
    for (let node = element; node; node = node.parentElement) {
      if (node.hasAttribute('inert')) return 'inert'
      const style = getComputedStyle(node)
      if (style.visibility === 'hidden' || style.display === 'none') return 'hidden'
    }
    return null
  }
  const text = 'Aviso de verificação.'
  window.__msx.interactions.setNote(text, false)
  const deadline = performance.now() + 2000
  while (performance.now() < deadline && document.querySelector('.hud__toast')?.textContent !== text) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  const sr = document.querySelector('.hud [role="status"]')
  const toast = document.querySelector('.hud__toast')
  const visible = toast !== null && toast.textContent === text && blockedBy(toast) === null &&
    toast.getBoundingClientRect().height > 0 ? toast : undefined
  const box = visible?.getBoundingClientRect()
  const toggle = document.querySelector('.hud__sheet-toggle').getBoundingClientRect()
  const overlapsToggle = box !== undefined && box.left < toggle.right && box.right > toggle.left &&
    box.top < toggle.bottom && box.bottom > toggle.top
  return {
    announcer: sr === null ? 'ausente' : blockedBy(sr),
    announced: sr?.textContent.startsWith(text) ?? false,
    visible: visible !== undefined,
    inViewport: box !== undefined && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
    overlapsToggle,
  }
})
const longNote = await mobilePage.evaluate(async () => {
  const text = `ROM “${'W'.repeat(100)}.rom” carregada no cartucho preto.`
  window.__msx.interactions.setNote(text, false)
  const deadline = performance.now() + 2000
  while (performance.now() < deadline && document.querySelector('.hud__toast')?.textContent !== text) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  const toast = document.querySelector('.hud__toast')
  const box = toast.getBoundingClientRect()
  return { overflowX: toast.scrollWidth - toast.clientWidth, right: Math.round(box.right), width: innerWidth }
})
check('I26b', 'aviso longo sem espaços quebra dentro do toast',
  longNote.overflowX <= 1 && longNote.right <= longNote.width, JSON.stringify(longNote))
// Teclado físico no mobile: Alt+P abre a folha; Esc fecha e devolve o teclado ao MSX
// (não ao botão "Painel", onde o Espaço seguinte reabriria a folha).
await mobilePage.evaluate(() => { document.activeElement?.blur?.(); window.__msx.interactions.setPower(true) })
await mobilePage.waitForFunction(() => window.__msx.interactions.screenRunning === true, null, { timeout: ANIMATION_TIMEOUT })
await mobilePage.keyboard.press('Alt+KeyP')
await mobilePage.waitForFunction(() => document.querySelector('.hud')?.getAttribute('data-sheet') === 'open', null, { timeout: 5000 })
await mobilePage.keyboard.press('Escape')
const mobileTyping = await observeTyping(mobilePage, ['Space'], () => mobilePage.keyboard.press('Space', { delay: 120 }))
const mobileShortcutExit = await mobilePage.evaluate(() => ({
  sheet: document.querySelector('.hud')?.getAttribute('data-sheet'),
  focusOnBody: document.activeElement === document.body,
}))
mobileShortcutExit.spaceReachedMsx = mobileTyping.downs.includes('Space')
check('I35', 'Esc após Alt+P na folha mobile devolve o teclado ao MSX',
  mobileShortcutExit.sheet === 'closed' && mobileShortcutExit.focusOnBody && mobileShortcutExit.spaceReachedMsx,
  JSON.stringify(mobileShortcutExit))
check('I26', 'folha fechada mostra e anuncia avisos sem cobrir o botão',
  closedSheetNote.announcer === null && closedSheetNote.announced && closedSheetNote.visible &&
    closedSheetNote.inViewport && !closedSheetNote.overlapsToggle,
  JSON.stringify(closedSheetNote))
await mobilePage.evaluate(() => window.__msx.interactions.setPower(false))
await page.setViewportSize({ width: 1600, height: 900 })
await page.waitForFunction(() => !document.querySelector('.hud')?.hasAttribute('data-sheet'), null, { timeout: 10_000 })

// Native buttons own Space/Enter; the emulator must not consume those strokes.
const powerBeforeKeyboardClick = await page.evaluate(() => window.__msx.interactions.getState().power.on)
await page.locator('.hud__btn--primary').focus()
await page.keyboard.press('Space')
const powerAfterKeyboardClick = await page.evaluate(() => window.__msx.interactions.getState().power.on)
check('I15', 'Espaço ativa o botão focado sem ir para o MSX', powerAfterKeyboardClick !== powerBeforeKeyboardClick)
await page.keyboard.press('Space')

// Clique de mouse foca o botão no Chrome; a digitação seguinte precisa ir para o MSX,
// e o espaço de uma linha BASIC não pode desligar a máquina pelo botão focado.
await page.evaluate(() => { document.activeElement?.blur?.(); window.__msx.interactions.setPower(false) })
await page.click('.hud__btn--primary')
await page.waitForFunction(() => window.__msx.interactions.screenRunning === true, null, { timeout: ANIMATION_TIMEOUT })
const typedAfterClick = await observeTyping(page, ['Digit1', 'Space', 'KeyP'], () => page.keyboard.type('1 P', { delay: 120 }))
check('I25', 'clique no botão do HUD não engole a digitação do MSX',
  typedAfterClick.power === true && ['Digit1', 'Space', 'KeyP'].every((code) => typedAfterClick.downs.includes(code)),
  JSON.stringify(typedAfterClick))

// Mesmo caso com o botão JÁ focado por teclado antes do clique: o clique não pode
// deixar esse foco para trás, senão o Espaço da linha BASIC desliga a máquina.
await page.evaluate(() => window.__msx.interactions.setPower(false))
await page.locator('.hud__btn--primary').focus()
await page.click('.hud__btn--primary')
await page.waitForFunction(() => window.__msx.interactions.screenRunning === true, null, { timeout: ANIMATION_TIMEOUT })
const typedAfterFocusedClick = await observeTyping(page, ['Digit1', 'Space', 'KeyP'], () => page.keyboard.type('1 P', { delay: 120 }))
check('I25b', 'clique num botão já focado também devolve a digitação ao MSX',
  typedAfterFocusedClick.power === true && ['Digit1', 'Space', 'KeyP'].every((code) => typedAfterFocusedClick.downs.includes(code)),
  JSON.stringify(typedAfterFocusedClick))

// Foco de teclado num botão (Tab) mantém Espaço/Enter no botão, mas letras e dígitos
// seguem para o MSX — sem isso quem navega só por teclado não volta a digitar BASIC.
await page.locator('.hud__btn--primary').focus()
const powerBeforeFocusedTyping = await page.evaluate(() => window.__msx.interactions.getState().power.on)
const typedOnFocus = await observeTyping(page, ['KeyP', 'Digit2'], async () => {
  await page.keyboard.press('KeyP', { delay: 120 })
  await page.keyboard.press('Digit2', { delay: 120 })
})
check('I33', 'letras com foco de teclado num botão ainda chegam ao MSX',
  typedOnFocus.power === powerBeforeFocusedTyping && typedOnFocus.focused &&
    ['KeyP', 'Digit2'].every((code) => typedOnFocus.downs.includes(code)),
  JSON.stringify(typedOnFocus))
await page.evaluate(() => document.activeElement?.blur?.())

// Só teclado: Alt+P leva o foco ao painel, Tab percorre os controles e Esc devolve o
// teclado ao MSX. Sem isso o seletor de cartucho e "Carregar ROM…" eram inalcançáveis.
await page.evaluate(() => { document.activeElement?.blur?.(); window.__msx.interactions.setPower(true) })
await page.waitForFunction(() => window.__msx.interactions.screenRunning === true, null, { timeout: ANIMATION_TIMEOUT })
await page.keyboard.press('Alt+KeyP')
const panelEntry = await page.evaluate(() => document.querySelector('.hud__console')?.contains(document.activeElement) ?? false)
const firstControl = await page.evaluate(() => document.activeElement?.textContent ?? '')
await page.keyboard.press('Tab')
const tabMoved = await page.evaluate((first) =>
  document.querySelector('.hud__console')?.contains(document.activeElement) === true &&
  (document.activeElement?.textContent ?? '') !== first, firstControl)
await page.keyboard.press('Escape')
const escaped = await page.evaluate(() => document.activeElement === document.body)
const afterEscape = (await observeTyping(page, ['KeyQ'], () => page.keyboard.press('KeyQ', { delay: 120 }))).downs.includes('KeyQ')
// Um atalho que ninguém encontra não serve a quem depende dele.
const panelShortcutListed = await page.evaluate(() => ({
  listed: [...document.querySelectorAll('.hud__shortcuts dt')].some((dt) => /P$/.test(dt.textContent?.trim() ?? '')),
  aria: document.querySelector('.hud__btn--primary')?.getAttribute('aria-keyshortcuts')?.split(' ').includes('Alt+P') ?? false,
}))
check('I34', 'Alt+P leva o teclado ao painel e Esc devolve ao MSX',
  panelEntry && tabMoved && escaped && afterEscape && panelShortcutListed.listed && panelShortcutListed.aria,
  JSON.stringify({ panelEntry, tabMoved, escaped, afterEscape, ...panelShortcutListed }))

// Alt+H esconde o console (inert); o resumo para leitor de tela não pode ir junto.
const hiddenChromeAnnouncer = await page.evaluate(() => {
  window.__msx.hud.setChromeVisible(false)
  const sr = document.querySelector('.hud [role="status"]')
  let blocked = sr === null ? 'ausente' : null
  for (let node = sr; node && !blocked; node = node.parentElement) {
    if (node.hasAttribute('inert')) blocked = 'inert'
    else if (getComputedStyle(node).visibility === 'hidden') blocked = 'visibility'
  }
  window.__msx.hud.setChromeVisible(true)
  return blocked
})
check('I27', 'Alt+H mantém a região viva acessível', hiddenChromeAnnouncer === null, String(hiddenChromeAnnouncer))

// Desligado, a cena dorme depois da animação; a sombra de contato da mesa precisa
// acompanhar o cartucho que saiu ou voltou sem esperar o ciclo de 240 quadros.
const contacts = await page.evaluate(async ({ animationTimeout }) => {
  const { engine, interactions: itx } = window.__msx
  const desk = engine.modules.find((module) => module.name === 'Desk')
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (predicate, label) => {
    const deadline = performance.now() + animationTimeout
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${label}`)
      await wait(50)
    }
  }
  const rects = () => desk.uniforms.uContactRect.value
    .slice(0, desk.uniforms.uContactCount.value)
    .map((v) => [v.x, v.y, v.z, v.w].map((n) => n.toFixed(4)).join(',')).join(' ')
  const settle = async () => {
    await wait(1200)
    const live = rects()
    desk.invalidateContacts()
    return { live, truth: rects() }
  }
  for (const slot of ['A', 'B']) itx.ejectCartridge(slot)
  await until(() => [...itx.slots.values()].every((rig) => rig.phase === 'vazio'), 'slots empty for contacts')
  itx.setPower(false)
  await until(() => itx.getState().power.warmth === 0, 'tube off for contacts')
  await wait(500)
  desk.frame = 9 // privado em TS: afasta a releitura periódica de 240 quadros
  itx.insertCartridge('A')
  await until(() => itx.slots.get('A').phase === 'inserido', 'contact insert seated')
  const inserted = await settle()
  desk.frame = 9
  itx.ejectCartridge('A')
  await until(() => itx.slots.get('A').phase === 'vazio', 'contact eject landed')
  const ejected = await settle()
  return { inserted, ejected }
}, { animationTimeout: ANIMATION_TIMEOUT })
check('I28', 'sombra de contato acompanha o cartucho com a cena parada',
  contacts.inserted.live === contacts.inserted.truth && contacts.ejected.live === contacts.ejected.truth &&
    contacts.inserted.truth !== contacts.ejected.truth,
  JSON.stringify({ insertStale: contacts.inserted.live !== contacts.inserted.truth, ejectStale: contacts.ejected.live !== contacts.ejected.truth }))

// Degrau sem mudança de teto de resolução não pode redimensionar: o resize apagava o
// piso de cadência da sessão, e a escada seguinte media contra a própria janela ruim.
const adaptiveResizes = await page.evaluate(() => {
  const { engine, adaptiveQuality: aq } = window.__msx
  if (aq === null) return null
  const startTier = aq.tier
  const wasLocked = aq.locked
  let resizes = 0
  const counter = () => { resizes += 1 }
  engine.onResize(counter) // sem unsubscribe público: o finally remove do array privado
  const step = (tier) => { resizes = 0; aq.lock(tier); return resizes }
  const ceiling = (limit) => {
    const previous = engine.maxPixelRatio
    const set = (value) => { engine.maxPixelRatio = value; engine.handleResize() }
    set(limit)
    return () => set(previous)
  }
  // Teto 1 em todos os modos: o CI por software prende o DPR em 0,25 e, sem isso, os
  // controles positivos (degrau 3, volta ao 0) não teriam resolução nenhuma a mudar.
  const restoreBase = ceiling(1)
  try {
    step(0)
    const base = { toOne: step(1), toTwo: step(2), toThree: step(3), backToZero: step(0) }
    // Piso de 0,25: os degraus 3 e 4 pedem tetos que o Engine prende no mesmo 0,25.
    const restoreFloor = ceiling(0.25)
    const clamped = { clampedToThree: step(3), clampedToFour: step(4), clampedBack: step(0) }
    restoreFloor()
    // Já degradado (teto 0,75) quando o piso entra: o degrau 4 muda o teto pedido, mas o
    // DPR efetivo continua 0,25. Ao sair do piso, o teto guardado (0,5) precisa valer.
    step(3)
    const restoreAgain = ceiling(0.25)
    const ceilingThenFour = step(4)
    restoreAgain()
    const ratioAfterRestore = engine.renderer.getPixelRatio()
    return { ...base, ...clamped, ceilingThenFour, ratioAfterRestore }
  } finally {
    engine.resizeCallbacks.splice(engine.resizeCallbacks.indexOf(counter), 1)
    aq.lock(startTier)
    if (!wasLocked) aq.unlock()
    restoreBase()
  }
})
check('I29', 'degrau adaptativo só redimensiona quando o DPR efetivo muda',
  adaptiveResizes !== null && adaptiveResizes.toOne === 0 && adaptiveResizes.toTwo === 0 &&
    adaptiveResizes.toThree > 0 && adaptiveResizes.backToZero > 0 && adaptiveResizes.clampedToFour === 0 &&
    adaptiveResizes.ceilingThenFour === 0 && adaptiveResizes.ratioAfterRestore === 0.5,
  JSON.stringify(adaptiveResizes))

}

if (group !== 'interface') {
// Corridas de cartucho, ROM local e modificadores: cada caso falhava no código anterior.
const lifecycle = await page.evaluate(async ({ offline, animationTimeout, webMsxUrl }) => {
  const itx = window.__msx.interactions
  const S = () => itx.getState()
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const until = async (predicate, label) => {
    const deadline = performance.now() + animationTimeout
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${label}`)
      await wait(50)
    }
  }
  const slotsEmpty = () => [...itx.slots.values()].every((rig) => rig.phase === 'vazio')
  const o = {}
  for (const slot of ['A', 'B']) itx.ejectCartridge(slot)
  await until(slotsEmpty, 'slots empty before lifecycle checks')
  itx.setPower(true)
  await until(() => itx.screenRunning === true && S().emulator === 'procedural', 'BASIC running')

  // Um segundo insert enquanto o cartucho sai não pode trocar a referência do slot.
  itx.insertCartridge('A')
  await until(() => itx.slots.get('A').phase === 'inserido', 'cartridge seated for leave race')
  itx.ejectCartridge('A')
  const leaving = itx.slots.get('A').cartridge
  itx.insertCartridge('A')
  o.leaveRace = { phase: itx.slots.get('A').phase, sameShell: itx.slots.get('A').cartridge === leaving }
  await until(slotsEmpty, 'leaving cartridge reaches the desk')
  o.leaveRace.slotA = S().slotA

  // Shift preso no BASIC: dois aliases compartilham a tecla e o desligar descarta o keyup.
  const proc = itx.screen?.routed?.procedural
  if (!proc) throw new Error('Modifier checks require the procedural screen')
  const events = []
  const screen = itx.screen
  const originalSendKey = screen.sendKey
  screen.sendKey = function (code, down) { events.push([code, down]); return originalSendKey.call(this, code, down) }
  const sent = (code, down) => events.some(([key, state]) => key === code && state === down)
  try {
    itx.pressKey('ShiftLeft')
    await until(() => proc.shift === true, 'ShiftLeft closes')
    itx.pressKey('ShiftRight')
    await until(() => sent('ShiftRight', true), 'ShiftRight closes')
    itx.releaseKey('ShiftRight')
    await until(() => sent('ShiftRight', false), 'ShiftRight opens')
    o.aliasHeld = proc.shift
    // Independente de I17: garante um Shift realmente preso antes do ciclo de energia.
    itx.releaseKey('ShiftLeft')
    await until(() => sent('ShiftLeft', false), 'ShiftLeft opens')
    itx.pressKey('ShiftLeft')
    await until(() => proc.shift === true, 'ShiftLeft closes again')
    itx.setPower(false)
    itx.releaseKey('ShiftLeft')
    await wait(300)
    itx.setPower(true)
    await until(() => itx.screenRunning === true, 'BASIC restarts')
    o.shiftAfterPowerCycle = proc.shift
  } finally { screen.sendKey = originalSendKey }

  // ROM local escolhida com a máquina desligada precisa chegar à fonte no religar.
  const rom = (marker) => {
    const bytes = new Uint8Array(0x4000)
    bytes.set([0x41, 0x42, 0x10, 0x40])
    bytes[0x10] = 0xc9
    bytes[0x20] = marker
    return bytes
  }
  itx.loadLocalRom(rom(1), 'primeira.rom')
  await until(() => [...itx.slots.values()].some((rig) => rig.romId === 'preto-generico' && rig.phase === 'inserido'),
    'black cartridge seated')
  await until(() => [...itx.appliedCartridges.values()].includes('preto-generico'), 'black cartridge applied')
  // Online, esta é uma nova promoção depois de I4c ejetar o último cartucho.
  if (!offline) await until(() => S().emulator === 'webmsx', 'local ROM re-promotes WebMSX')
  o.repromoted = offline || S().emulator === 'webmsx'
  const inserts = []
  const retained = itx.screen
  const originalInsert = retained.insertCartridge
  retained.insertCartridge = function (slot, romId) { inserts.push(romId); return originalInsert.call(this, slot, romId) }
  try {
    itx.setPower(false)
    itx.loadLocalRom(rom(2), 'segunda.rom')
    itx.setPower(true)
    await until(() => itx.screenRunning === true, 'retained source restarts')
    const deadline = performance.now() + 3000
    while (!inserts.includes('preto-generico') && performance.now() < deadline) await wait(50)
    o.romReapplied = { sameSource: itx.screen === retained, inserts }
  } finally { retained.insertCartridge = originalInsert }
  for (const slot of ['A', 'B']) itx.ejectCartridge(slot)
  await until(slotsEmpty, 'black cartridge back on the desk')
  if (!offline) await until(() => S().emulator === 'procedural', 'BASIC restored after local ROM')
  // Cada promoção depois de ejetar o último cartucho religa a mesma Room: reavaliar o
  // wmsx.js retinha ~2 MB de heap por ciclo.
  o.webMsxScripts = document.querySelectorAll(`script[src="${webMsxUrl}"]`).length
  return o
}, { offline: OFFLINE, animationTimeout: ANIMATION_TIMEOUT, webMsxUrl: WEBMSX_URL })
check('I16', 'inserir durante a saída é recusado e o cartucho volta à mesa',
  lifecycle.leaveRace.phase === 'saindo' && lifecycle.leaveRace.sameShell && lifecycle.leaveRace.slotA === null,
  JSON.stringify(lifecycle.leaveRace))
check('I17', 'soltar um Shift mantém o outro pressionado', lifecycle.aliasHeld === true)
check('I18', 'desligar com Shift preso não deixa o BASIC maiúsculo', lifecycle.shiftAfterPowerCycle === false)
check('I19', 'ROM local carregada desligado é reaplicada ao religar',
  lifecycle.romReapplied.sameSource && lifecycle.romReapplied.inserts.includes('preto-generico'),
  JSON.stringify(lifecycle.romReapplied))
if (!OFFLINE) {
  check('I23', 'reinserir após ejetar o último cartucho reaproveita o WebMSX carregado',
    lifecycle.repromoted && lifecycle.webMsxScripts === 1, `repromovido=${lifecycle.repromoted} scripts=${lifecycle.webMsxScripts}`)
}

// A recusa feita pelo HUD antes de ler o arquivo sobrevive às publicações e é anunciada.
await page.setInputFiles('.hud input[type="file"]', {
  name: 'grande.rom', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2 * 1024 * 1024 + 1),
})
const romNote = await page.evaluate(() => {
  const { interactions } = window.__msx
  const note = () => document.querySelector('.hud__note')?.textContent ?? ''
  const first = note()
  interactions.publish()
  return { first, afterPublish: note(), announced: document.querySelector('.hud__sr')?.textContent ?? '' }
})
check('I20', 'recusa de ROM grande persiste e chega ao leitor de tela',
  /2 MB/.test(romNote.first) && romNote.afterPublish === romNote.first && romNote.announced.startsWith(romNote.first),
  JSON.stringify(romNote))

// Os height fields 1024² só alimentam as duas superfícies do pré-aquecimento; retidos,
// eram ~24 MiB de heap pela sessão inteira.
const retainedFields = await page.evaluate(() => window.__msx.retainedFieldBytes())
check('I30', 'campos intermediários das texturas liberados após o boot', retainedFields === 0, `${retainedFields} bytes`)

}

if (group !== 'machine') {
// Sem WebGL2 a única saída é o texto do véu de boot: precisa de contraste AA e ser
// anunciado. A página descartável nega o contexto antes do bootstrap.
const noWebGl = await browser.newPage({ viewport: { width: 1280, height: 720 } })
await noWebGl.addInitScript(() => {
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    return type === 'webgl2' ? null : original.call(this, type, ...rest)
  }
})
await noWebGl.goto(targetUrl(), { waitUntil: 'domcontentloaded' })
// O bootstrap pode ainda não ter chegado ao teste de suporte (renderer por software).
await noWebGl.waitForFunction(() => document.querySelector('#boot p')?.getAttribute('role') === 'alert', null,
  { timeout: ANIMATION_TIMEOUT }).catch(() => {})
const bootMessage = await noWebGl.evaluate(() => {
  const paragraph = document.querySelector('#boot p')
  const veil = document.getElementById('boot')
  const rgb = (value) => value.match(/[\d.]+/g).slice(0, 3).map(Number)
  const luminance = ([r, g, b]) => {
    const channel = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  }
  const fg = luminance(rgb(getComputedStyle(paragraph).color))
  const bg = luminance(rgb(getComputedStyle(veil).backgroundColor))
  return {
    text: paragraph.textContent,
    role: paragraph.getAttribute('role'),
    contrast: Number(((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)).toFixed(2)),
  }
})
await noWebGl.close()
check('I31', 'falta de WebGL2 aparece com contraste AA e é anunciada',
  /WebGL2/.test(bootMessage.text) && bootMessage.role === 'alert' && bootMessage.contrast >= 4.5,
  JSON.stringify(bootMessage))

// Contexto WebGL restaurado recria alvos vazios; o IBL precisa ser regenerado. Com a
// intensidade calibrada (0,11) a perda é sutil, então a sonda amplia o IBL; o controle
// negativo remove o ouvinte e prova que a medida enxerga o IBL apagado.
const sceneLuma = async () => {
  await page.evaluate(async () => {
    const before = window.__msx.engine.lastPresentedAt
    window.__msx.engine.requestRender(4)
    const deadline = performance.now() + 5000
    while (performance.now() < deadline && window.__msx.engine.lastPresentedAt <= before) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const png = await page.screenshot({ type: 'png', clip: { x: 400, y: 250, width: 800, height: 450 } })
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)
    let sum = 0
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    return sum / (data.length / 4)
  }, png.toString('base64'))
}
const cycleContext = (withListener) => page.evaluate(async (keep) => {
  const { engine } = window.__msx
  const lighting = engine.modules.find((module) => module.name === 'lighting')
  const canvas = engine.renderer.domElement
  if (!keep) canvas.removeEventListener('webglcontextrestored', lighting.onContextRestored)
  const lose = engine.renderer.getContext().getExtension('WEBGL_lose_context')
  const restored = new Promise((resolve) => canvas.addEventListener('webglcontextrestored', resolve, { once: true }))
  lose.loseContext()
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  lose.restoreContext()
  await restored
  if (!keep) canvas.addEventListener('webglcontextrestored', lighting.onContextRestored)
}, withListener)
await page.evaluate(() => {
  window.__msx.hud.setChromeVisible(false)
  window.__msx.interactions.setPower(false)
  window.__msx.scene.environmentIntensity = 3
})
await page.waitForFunction(() => window.__msx.interactions.getState().power.warmth === 0, null, { timeout: ANIMATION_TIMEOUT })
const lumaBefore = await sceneLuma()
await cycleContext(true)
const lumaRestored = await sceneLuma()
await cycleContext(false)
const lumaWithoutIbl = await sceneLuma()
await page.evaluate(() => window.__msx.hud.setChromeVisible(true))
check('I22', 'contexto restaurado regenera a iluminação ambiente',
  Math.abs(lumaRestored - lumaBefore) < lumaBefore * 0.02 && lumaWithoutIbl < lumaBefore * 0.9,
  `antes=${lumaBefore.toFixed(1)} restaurado=${lumaRestored.toFixed(1)} controle-sem-IBL=${lumaWithoutIbl.toFixed(1)}`)

// Última sonda: destrutiva apenas para esta página descartável. Um PostFX quebrado
// precisa parar o motor e marcar a saúde como falsa, nunca virar render direto silencioso.
const renderFailure = await page.evaluate(async () => {
  const { engine, postFX } = window.__msx
  postFX.render = () => { throw new Error('__verify_render_failure__') }
  engine.requestRender(1)
  const deadline = performance.now() + 3000
  while (engine.isHealthy && performance.now() < deadline) await new Promise(requestAnimationFrame)
  const reload = document.querySelector('#graphics-recovery[open] button')
  return !engine.isHealthy && window.__msxReady === false && reload?.checkVisibility() && document.activeElement === reload
})
check('I10', 'falha do PostFX interrompe a cena e oferece recarregar', renderFailure)

}

// The build deletes the code behind these switches, so turning one on would draw a wrong picture.
const switches = await page.evaluate(() => [...window.__shaderSwitches])
const deleted = switches.filter((name) => UNUSED_SHADER_FEATURES.has(name))
check('I37', 'nenhum shader pede um recurso que o build removeu', switches.length > 0 && deleted.length === 0,
  deleted.join(' '))

const unexpectedErrors = errs.filter((error) => !error.includes('__verify_render_failure__'))
check(
  'I0',
  'sem erros inesperados no console',
  unexpectedErrors.length === 0,
  [...new Set(unexpectedErrors)].slice(0, 3).join(' | '),
)

const fails = R.filter((r) => !r.pass).length
console.log(`\n${R.length - fails}/${R.length} PASS`)
process.exitCode = fails ? 1 : 0
} finally {
  await browser.close()
}
