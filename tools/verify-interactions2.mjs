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
// I36 measures the powered-off boot. The machine job also exercises the
// opt-in path, which loads two CRT programs after the first frame.
const startPowered = group === 'machine'
if (startPowered) await page.addInitScript(() => {
  // Click while the document is ready, before a driver stall can span
  // the remaining lifetime of this control on a software renderer.
  document.addEventListener('DOMContentLoaded', () => document.querySelector('#start-powered').click(), { once: true })
})
await page.goto(targetUrl(), { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__msxReady === true, null, { timeout: READY_TIMEOUT })
const opening = await page.evaluate(() => window.__msx.engine.camera.position.toArray())
// What the checks share inside the page.
await page.evaluate((animationTimeout) => {
  const { engine, interactions } = window.__msx
  // A camera that turns by itself would move the scene under the mouse.
  interactions.setAutoRotate(false)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (predicate, label) => {
    const deadline = performance.now() + animationTimeout
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${label}`)
      await wait(50)
    }
  }
  /** Waits for a frame that starts from now on, and for the browser to be done with it. */
  const nextFrame = async () => {
    const { frame } = engine.renderer.info.render
    engine.requestRender(2)
    await until(() => engine.renderer.info.render.frame !== frame, 'a new frame')
    await new Promise(requestAnimationFrame)
  }
  /** Notes each key that reaches the screen, until `stop`. */
  const listen = () => {
    const { screen } = interactions
    const { sendKey } = screen
    const keys = []
    screen.sendKey = (code, down) => { keys.push([code, down]); sendKey.call(screen, code, down) }
    return { keys, stop() { delete screen.sendKey } }
  }
  window.__test = { wait, until, nextFrame, listen }
}, ANIMATION_TIMEOUT)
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
    if (!mirror) engine.modules.find((module) => module.name === 'Desk').uniforms.uDeskReflectStrength.value = 0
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

const boot = await page.evaluate(() => {
  const veil = document.getElementById('boot')
  return { power: window.__msx.interactions.getState().power.on, gone: !veil || (veil.hidden && veil.inert) }
})
check('I42', 'o primeiro quadro respeita a escolha de ligar durante a montagem',
  boot.power === startPowered && boot.gone, JSON.stringify(boot))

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
    await window.__test.nextFrame()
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

  const depth = await page.evaluate(() => {
    const { engine, postFX, cameraRig, scene, interactions } = window.__msx
    const desk = engine.modules.find((module) => module.name === 'Desk')
    desk.sinceMirror = 0
    desk.beforeRender(1 / 30)
    const reflected = desk.uniforms.uDeskReflectMatrix.value.clone()
    cameraRig.jumpTo({ azimuth: 0 })
    desk.beforeRender(1 / 60)
    const pending = desk.update() && reflected.equals(desk.uniforms.uDeskReflectMatrix.value)
    desk.beforeRender(1 / 60)
    const settled = !desk.update() && !reflected.equals(desk.uniforms.uDeskReflectMatrix.value)

    // Same simulation time, including grain. Recomputing must give the same canvas.
    const { info } = engine.renderer
    const gl = engine.renderer.getContext()
    const frame = () => {
      const before = info.render.frame
      postFX.render(0)
      return info.render.frame - before
    }
    const pixels = () => {
      const { drawingBufferWidth: w, drawingBufferHeight: h } = gl
      const data = new Uint8Array(w * h * 4)
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data)
      return data
    }
    frame() // Land on the new view before testing the stationary frames.
    const fresh = frame()
    const expected = pixels()
    const cached = frame()
    const actual = pixels()
    const identical = expected.some((value, i) => i % 4 !== 3 && value > 0) &&
      expected.every((value, i) => value === actual[i])
    let instanced
    scene.traverseVisible((mesh) => { if (mesh.isInstancedMesh) instanced = mesh })
    instanced.instanceMatrix.needsUpdate = true
    const instance = frame()
    instanced.geometry.getAttribute('position').needsUpdate = true
    const vertices = frame()
    instanced.visible = false
    const hidden = frame()
    instanced.visible = true
    const visible = frame()
    interactions.setWireframe(true)
    const wire = frame()
    interactions.setWireframe(false)
    frame()
    interactions.setXRay(true)
    const xray = frame()
    interactions.setXRay(false)
    frame()
    cameraRig.resetPose(true)
    const camera = frame()
    // Complete the queued wireframe, X-ray and camera draws before resizing
    // the canvas. A draw count alone can pass with an empty final frame.
    const restored = pixels().some((value, i) => i % 4 !== 3 && value > 0)
    engine.requestRender(2)
    return { pending, settled, fresh, cached, identical, restored, instance, vertices, hidden, visible, wire, xray, camera,
      saved: postFX.passes.depthOfField ? 8 : 4 }
  })
  check('I40', 'o reflexo alcança a última pose antes do repouso', depth.pending && depth.settled, JSON.stringify(depth))
  check('I41', 'mapas de profundidade preservam os pixels e acompanham câmera e instâncias',
    depth.identical && depth.restored && depth.fresh - depth.cached === depth.saved &&
    [depth.instance, depth.vertices, depth.hidden, depth.visible, depth.wire, depth.xray, depth.camera]
      .every((n) => n === depth.fresh),
    JSON.stringify(depth))

  // Sample the actual ink in panel coordinates. Text rasterization varies
  // across platforms, but no lettering should reach the strip below it.
  const print = await page.evaluate(() => {
    const mesh = name => window.__msx.scene.getObjectByName('decal-' + name)
    const back = mesh('back-panel').material.map.image
    const mm = back.width / 394
    const ink = y => back.getContext('2d').getImageData(29.5 * mm, y * mm, 1, 1).data[3]
    const fascia = mesh('fascia')
    const strip = mesh('power-strip')
    const canvas = fascia.material.map.image
    const top = panel => panel.position.y + panel.geometry.parameters.height / 2
    const limit = (top(fascia) - top(strip)) / fascia.geometry.parameters.height * canvas.height
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let end = data.length - 1
    while (end > 0 && data[end] < 64) end -= 4
    return { above: ink(56.4), below: ink(69.6), lastRow: Math.floor(end / (4 * canvas.width)), limit }
  })
  check('I48', 'anel do volume aberto embaixo e marca acima da faixa POWER',
    print.above > print.below + 100 && print.lastRow > 0 && print.lastRow < print.limit, JSON.stringify(print))

  const lighting = await page.evaluate(() => {
    const { scene, engine } = window.__msx
    const key = scene.getObjectByName('key')
    return [engine.renderer.toneMappingExposure, ...key.position.toArray(), key.width, key.height,
      key.intensity, scene.getObjectByName('key-shadow').intensity]
  })
  check('I49', 'preserva a exposição e a iluminação calibradas na seção 6 da especificação',
    lighting.join() === [0.72, -0.15, 0.4, 0.55, 0.8, 0.4, 5, 1].join(), JSON.stringify(lighting))
}

if (group !== 'interface') {
const out = await page.evaluate(async (offline) => {
  const { wait, until, listen } = window.__test
  const itx = window.__msx.interactions
  const S = () => itx.getState()
  const o = {}

  // Power ramp
  itx.setPower(false)
  await until(() => S().power.warmth === 0, 'initial tube cooldown')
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
  await until(() => S().power.warmth > 0.95 && S().emulator !== null, 'warm-up finishes')
  await until(() => itx.screen.texture.userData.crtFrameAverage.b > 0.8, 'blue BASIC spill')
  renderer.readRenderTargetPixelsAsync = readPixels
  CanvasRenderingContext2D.prototype.getImageData = getImage
  o.spillReads = reads
  o.spill = { ...itx.screen.texture.userData.crtFrameAverage }
  // Force the narrow boundary that the coarse 2% publication cadence used to miss.
  // TS-private fields are intentionally inspected elsewhere in this probe too.
  itx.crt.warmth = 0.99
  itx.publish()
  itx.crt.warmth = 0.996
  itx.update(0)
  o.readyWarmth = S().power.warmth
  o.directReadyWarmth = itx.crt.power.warmth

  // Each scripted tap reaches the screen as a press and a release.
  const typing = listen()
  for (const code of ['KeyP', 'KeyR', 'KeyI', 'KeyN', 'KeyT']) {
    itx.tapKey(code)
    await until(() => typing.keys.some(([key, down]) => key === code && !down), `${code} tap completes`)
  }
  typing.stop()
  o.typed = typing.keys

  // A physical key is owned once: repeats stay inside the bridge, while Ctrl shortcuts
  // that were never captured remain available to the browser.
  const passed = []
  for (const type of ['keydown', 'keyup']) {
    document.addEventListener(type, (event) => passed.push([type, event.code]))
  }
  /** Returns whether the page took the event from the browser. */
  const dispatch = (type, code, key, options, target = document.body) =>
    !target.dispatchEvent(new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true, ...options }))
  const physical = listen()
  const entry = document.body.appendChild(document.createElement('input'))
  const captured = [
    dispatch('keydown', 'Space', ' '),
    dispatch('keydown', 'Space', ' ', { repeat: true }, entry),
  ]
  await until(() => physical.keys.length > 0, 'Space contact closes')
  // Keep physical Space held while its 3D cap is tapped and two short
  // strokes of the same letter finish before the next animation frame.
  for (const code of ['Space', 'KeyA', 'KeyA', 'Enter']) {
    itx.pressKey(code)
    itx.releaseKey(code)
  }
  await until(() => physical.keys.some(([code, down]) => code === 'Enter' && !down), 'Enter follows both short strokes')
  dispatch('keyup', 'Space', ' ', {}, entry)
  entry.remove()
  await until(() => physical.keys.some(([code, down]) => code === 'Space' && !down), 'Space contact opens')
  physical.stop()
  dispatch('keydown', 'KeyA', 'a', { ctrlKey: true })
  dispatch('keyup', 'KeyA', 'a')
  o.physical = { captured: captured.every(Boolean), keys: physical.keys, passed: passed.splice(0) }

  // A cartridge goes in and comes out.
  itx.insertCartridge('A')
  await until(() => itx.slots.get('A').phase === 'inserido', 'cartridge physically seated')
  await until(() => offline ? itx.screen.route.phase === 'failed' : S().emulator === 'webmsx',
    offline ? 'blocked CDN activates fallback' : 'real WebMSX promotion')
  o.promoted = S().emulator === 'webmsx'
  o.fallbackNote = S().note
  o.fallbackWithCartridge = S().emulator === 'procedural' && S().slotA !== null
  itx.ejectCartridge('A')
  await until(() => itx.slots.get('A').phase === 'vazio' && S().emulator === 'procedural',
    'cartridge ejected and BASIC restored')
  // Privados de TS são visíveis em runtime: é a fresta pela qual a sonda enxerga
  // o estado interno sem ampliar a API pública.
  o.ghostSlots = itx.screen.cartridges.size

  // The reset shortcut closes the switch under the slot cover even when a frame stalls. A key held
  // on the visitor's keyboard is let go then: its repeats do nothing more, and a new press works.
  const { screen } = itx
  const { reset } = screen
  let wasReset = false
  screen.reset = () => { wasReset = true; reset.call(screen) }
  const held = listen()
  const taken = [dispatch('keydown', 'ArrowDown', 'ArrowDown')]
  await until(() => held.keys.length > 0, 'ArrowDown contact closes')
  const { engine } = window.__msx
  cancelAnimationFrame(engine.rafId)
  try { itx.reset(); await wait(250) } finally { engine.start() }
  await until(() => wasReset, 'reset switch closes')
  taken.push(dispatch('keydown', 'ArrowDown', 'ArrowDown', { repeat: true }))
  await until(() => [...itx.slots.values()].every((rig) => !rig.pushing && !rig.flap.moving),
    'reset cover completes its push and return')
  const afterRepeat = held.keys.length
  taken.push(dispatch('keydown', 'ArrowDown', 'ArrowDown'))
  await until(() => held.keys.length > afterRepeat, 'a new press reaches the screen')
  dispatch('keyup', 'ArrowDown', 'ArrowDown')
  await until(() => !held.keys.at(-1)[1], 'its release reaches the screen')
  held.stop()
  delete screen.reset
  o.held = { captured: taken.every(Boolean), afterRepeat, keys: held.keys, passed: passed.splice(0) }

  // X-ray and wireframe change every surface but the picture, and leave no trace.
  const looks = () => {
    const found = new Map()
    window.__msx.scene.traverse((object) => {
      if (!object.isMesh) return
      for (const { uuid, type, transparent, opacity, depthWrite, side, wireframe } of [object.material].flat()) {
        found.set(uuid, { type, transparent, opacity, depthWrite, side, wireframe })
      }
    })
    return found
  }
  const solid = looks()
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  o.wrongLooks = [[true, false], [true, true], [false, true], [false, false]].flatMap(([xray, wireframe]) => {
    itx.setXRay(xray)
    itx.setWireframe(wireframe)
    return [...looks()].filter(([uuid, look]) => {
      const before = solid.get(uuid)
      if (look.type === 'MeshBasicMaterial') return !same(look, before)
      const seeThrough = look.transparent && !look.depthWrite && look.opacity < before.opacity / 2
      return look.wireframe !== wireframe || !(xray ? seeThrough : same({ ...look, wireframe: false }, before))
    }).map(([, { type }]) => `${type} xray=${xray} wireframe=${wireframe}`)
  })

  // Power off ramp
  const beforeOff = S().power.warmth
  itx.setPower(false)
  await until(() => S().power.warmth < beforeOff, 'cooldown begins')
  o.midOff = S().power.warmth
  await until(() => S().power.warmth === 0, 'cooldown finishes')

  return o
}, OFFLINE)

check('I3f', 'BASIC ilumina a cena sem ler pixels de volta',
  out.spillReads === 0 && out.spill.b > out.spill.r && out.spill.b > out.spill.g,
  JSON.stringify({ reads: out.spillReads, colour: out.spill }))
check('I3e', 'CRT publica estado pronto', out.readyWarmth >= 0.995, `publicado=${out.readyWarmth.toFixed(3)} direto=${out.directReadyWarmth.toFixed(3)}`)
const strokes = (codes) => codes.flatMap((code) => [[code, true], [code, false]])
check('I6', 'cada toque chega ao emulador como um par', JSON.stringify(out.typed) ===
  JSON.stringify(strokes(['KeyP', 'KeyR', 'KeyI', 'KeyN', 'KeyT'])), JSON.stringify(out.typed))
check(
  'I6a',
  'tecla física preserva a posse e dois toques rápidos chegam separados',
  out.physical.captured &&
    JSON.stringify(out.physical.keys.filter(([, down]) => down).map(([key]) => key)) ===
      JSON.stringify(['Space', 'KeyA', 'KeyA', 'Enter']) &&
    out.physical.keys.filter(([key, down]) => key === 'KeyA' && !down).length === 2 &&
    out.physical.keys.at(-1)[0] === 'Space',
  JSON.stringify(out.physical.keys),
)
check(
  'I6b',
  'atalho Ctrl não capturado continua no navegador',
  JSON.stringify(out.physical.passed) === JSON.stringify([['keydown', 'KeyA'], ['keyup', 'KeyA']]),
  JSON.stringify(out.physical.passed),
)
check(
  'I6c',
  'reset solta a tecla física presa: as repetições não contam, um novo toque sim',
  out.held.captured && out.held.afterRepeat === 2 && out.held.passed.length === 0 &&
    JSON.stringify(out.held.keys) === JSON.stringify(strokes(['ArrowDown', 'ArrowDown'])),
  JSON.stringify(out.held),
)
// `out.promoted` é exigido de propósito: sem a promoção real ao WebMSX a ejeção cai
// na procedural ainda ativa e o caminho do cartucho-fantasma nem é percorrido — um
// verde assim seria uma verificação que não aconteceu. CDN fora do ar = falha honesta.
if (OFFLINE) {
  check('I4offline', 'CDN bloqueada mantém fallback utilizável e ejeção limpa',
    blockedCdn > 0 && out.fallbackWithCartridge && out.ghostSlots === 0, `requisições bloqueadas=${blockedCdn}`)
  check('I24', 'falha do WebMSX vira aviso no HUD', /emulador interno/.test(out.fallbackNote ?? ''), JSON.stringify(out.fallbackNote))
} else {
  check('I4c', 'ejetar o último cartucho volta do WebMSX ao BASIC sem cartucho-fantasma',
    out.promoted && out.ghostSlots === 0, `webmsx exercitado=${out.promoted} slots internos=${out.ghostSlots}`)
}
check('I8', 'raio-X e aramado mudam toda superfície, menos a imagem, e saem sem deixar rastro',
  out.wrongLooks.length === 0, out.wrongLooks.slice(0, 3).join(', '))
check('I3d', 'desligar faz rampa', out.midOff > 0.02, `mid=${out.midOff.toFixed(2)}`)

// A rejected action must preserve the real state in both the readout and the HUD handle.
await page.selectOption('select[aria-label="Escolher o cartucho do slot A"]', 'arcade-vermelho')
await page.getByRole('button', { name: 'Inserir cartucho no slot A', exact: true }).click()
await page.waitForFunction(() => window.__msx.interactions.getState().slotA?.id === 'arcade-vermelho', null, { timeout: ANIMATION_TIMEOUT })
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
  let lastTick = engine.tickedAt
  let quietSince = null
  while (performance.now() < deadline) {
    // A long GPU submission can block rAF while timers still run. Start the
    // observation on a live engine tick and require two full seconds of rest.
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (engine.tickedAt === lastTick) continue
    lastTick = engine.tickedAt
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

// Where each cap of the keyboard is, in the keyboard's own frame.
const caps = () => page.evaluate(() => {
  const { scene, three } = window.__msx
  const matrix = new three.Matrix4()
  const found = []
  scene.traverse((object) => {
    if (!object.isInstancedMesh || !object.name.startsWith('teclas')) return
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix)
      found.push(matrix.elements.slice(12, 15))
    }
  })
  return found
})
const seats = await caps()
/** Waits until `count` caps are down and every other one is in its seat. Returns where those that are down rest. */
const waitForSunkCaps = async (count) => {
  const deadline = Date.now() + ANIMATION_TIMEOUT
  while (Date.now() < deadline) {
    const now = await caps()
    const travel = now.map(([, y], i) => y - seats[i][1])
    const down = seats.filter((_, i) => travel[i] < -0.001)
    if (down.length === count && travel.every((dy) => dy < -0.001 || Math.abs(dy) < 1e-5)) return down
    await page.waitForTimeout(50)
  }
  throw new Error(`Timed out: ${count} caps down`)
}
const codes = await page.evaluate(() => {
  const { interactions } = window.__msx
  for (const code of interactions.keyboard.keyCodes) interactions.pressKey(code)
  return interactions.keyboard.keyCodes
})
await waitForSunkCaps(seats.length)
await page.evaluate((codes) => { for (const code of codes) window.__msx.interactions.releaseKey(code) }, codes)
await waitForSunkCaps(0)
check('I13', 'cada tecla do modelo afunda a sua capa e a devolve ao assento', codes.length === seats.length,
  `${codes.length} teclas, ${seats.length} capas`)

/** Puts a part in the middle of the page, with the mouse on it. Returns where it is in its own model. */
const aimAt = async (field, value, azimuth) => {
  const place = await page.evaluate(async ([field, value, azimuth]) => {
    const { scene, three } = window.__msx
    let part
    scene.traverse((object) => { if (object.userData[field] === value) part = object })
    const target = part.getWorldPosition(new three.Vector3()).toArray()
    window.__msxCamera({ azimuth, elevation: 40, distance: 0.25, target })
    await window.__test.nextFrame()
    return part.position.toArray()
  }, [field, value, azimuth])
  await page.mouse.move(800, 450)
  return place
}
await page.evaluate(() => window.__msx.hud.setChromeVisible(false))
const [gx, , gz] = await aimAt('keyCode', 'KeyG', 10)
await page.mouse.down()
const [[capX, , capZ]] = await waitForSunkCaps(1)
await page.mouse.up()
await waitForSunkCaps(0)
check('I14', 'ponteiro real afunda só a capa do G', Math.hypot(capX - gx, capZ - gz) < 0.001)

// Two fingers belong to the camera wherever they land. The first one lets go of the key it holds,
// and the second one presses nothing.
const touch = await page.context().newCDPSession(page)
const pinch = async (first, second, strokes) => {
  await aimAt('keyCode', 'KeyG', 10)
  await page.evaluate(() => { window.__keys = window.__test.listen() })
  const send = (type, ...fingers) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: fingers.map(([x, y, id]) => ({ x, y, id })),
  })
  const wide = [second[0] + Math.sign(second[0] - first[0]) * 200, second[1], 1]
  const third = [400, 700, 2]
  await send('touchStart', first)
  await send('touchStart', first, second)
  // A key let go of comes up before the machine hears of it.
  const held = await page.evaluate(async (strokes) => {
    const { keys } = window.__keys
    for (let i = 0; i < 60 && keys.length < strokes; i++) await window.__test.nextFrame()
    return keys.slice()
  }, strokes)
  // A third finger that comes and goes leaves the pinch to the other two.
  await send('touchStart', first, second, third)
  await send('touchEnd', third)
  await send('touchMove', first, wide)
  await send('touchEnd')
  await page.waitForFunction(() => window.__msx.cameraRig.isSettled, null, { timeout: ANIMATION_TIMEOUT })
  return page.evaluate((held) => {
    window.__keys.stop()
    const { camera, cameraRig } = window.__msx.engine
    return { held, keys: window.__keys.keys, distance: camera.position.distanceTo(cameraRig.goalTarget) }
  }, held)
}
await page.evaluate(() => window.__msx.interactions.setPower(true))
const onKey = await pinch([800, 450, 0], [1100, 60, 1], 2)
const besideKey = await pinch([1100, 60, 0], [800, 450, 1], 0)
await page.evaluate(() => window.__msx.interactions.setPower(false))
await waitForSunkCaps(0)
check('I39', 'pinça aproxima a câmera e solta a tecla em que começou',
  onKey.distance < 0.2 && JSON.stringify(onKey.held) === '[["KeyG",true],["KeyG",false]]' && onKey.keys.length === 2,
  JSON.stringify(onKey))
check('I39b', 'o segundo dedo da pinça não digita', besideKey.distance < 0.2 && besideKey.keys.length === 0,
  JSON.stringify(besideKey))

// The real mouse flips the voltage switch at the back. A gesture that the system cancels does not.
const [before] = await aimAt('partId', 'voltage-selector', 180)
await page.mouse.down()
await page.mouse.up()
const [flipped] = await aimAt('partId', 'voltage-selector', 180)
await page.mouse.down()
await page.evaluate(() => window.__msx.engine.renderer.domElement
  .dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })))
await page.mouse.up()
const [cancelled] = await aimAt('partId', 'voltage-selector', 180)
check('I7', 'clique vira o seletor de voltagem; gesto cancelado não', flipped !== before && cancelled === flipped,
  `${before} → ${flipped} → ${cancelled}`)

// The cover of an empty slot is the reset switch. Held down with the mouse, it resets once.
await page.evaluate(async () => {
  const { interactions } = window.__msx
  interactions.setPower(true)
  await window.__test.until(() => interactions.getState().emulator === 'procedural' &&
    interactions.slots.get('A').phase === 'vazio', 'BASIC running and slot A empty')
  const { screen } = interactions
  const { reset } = screen
  window.__resets = 0
  screen.reset = () => { window.__resets += 1; reset.call(screen) }
})
await aimAt('partId', 'slot-a-cover', 10)
await page.mouse.down()
await page.waitForFunction(() => window.__resets > 0, null, { timeout: ANIMATION_TIMEOUT })
await page.evaluate(async () => { for (let i = 0; i < 3; i++) await window.__test.nextFrame() })
await page.mouse.up()
const resets = await page.evaluate(() => {
  delete window.__msx.interactions.screen.reset
  return window.__resets
})
check('I5', 'tampa mantida apertada reinicia a máquina uma vez só', resets === 1, `resets=${resets}`)

await page.evaluate(() => { window.__msx.interactions.resetView(); window.__msx.hud.setChromeVisible(true) })
await page.waitForFunction(() => window.__msx.cameraRig.isSettled, null, { timeout: ANIMATION_TIMEOUT })
const home = await page.evaluate(() => window.__msx.engine.camera.position.toArray())
check('I9', 'restaurar a vista volta à pose da abertura', home.every((value, i) => Math.abs(value - opening[i]) < 1e-6),
  JSON.stringify(home))

}

/** Returns what reached the screen while `type` ran, once each expected key came and went. */
async function observeTyping(expected, type) {
  await page.evaluate(() => { window.__typing = window.__test.listen() })
  await type()
  // A physical key reaches the emulator only once its 3D switch closes.
  await page.waitForFunction((codes) => codes.every((code) =>
    window.__typing.keys.some(([key, down]) => key === code && !down)
  ), expected, { timeout: ANIMATION_TIMEOUT })
  return page.evaluate(() => {
    window.__typing.stop()
    return {
      power: window.__msx.interactions.getState().power.on,
      downs: window.__typing.keys.filter(([, down]) => down).map(([code]) => code),
      focused: document.activeElement?.classList.contains('hud__btn--primary') ?? false,
    }
  })
}

if (group !== 'machine') {
// O painel mobile precisa continuar fechável depois de rolar: o cabeçalho fica visível,
// tocar fora fecha e o grip aceita um gesto curto para baixo.
// Reuse the already-booted WebGL scene at mobile viewport to avoid a second 3D/SwiftShader boot.
const liveContexts = await page.evaluate(() => ({
  created: window.__webgl2Contexts.length,
  live: window.__webgl2Contexts.filter((context) => !context.isContextLost()).length,
}))
check('I32', 'só o contexto WebGL2 da cena continua vivo após o boot', liveContexts.live === 1, JSON.stringify(liveContexts))
await page.setViewportSize({ width: 390, height: 844 })
await page.waitForFunction(() => document.querySelector('.hud')?.getAttribute('data-sheet') === 'closed', null, { timeout: ANIMATION_TIMEOUT })
const shielded = await page.locator('.hud__sheet-toggle').evaluate(button => {
  button.click()
  return document.elementFromPoint(innerWidth / 2, 150)?.matches('.hud__sheet-backdrop')
})
check('I11g', 'o primeiro toque fora do painel já encontra o fundo', shielded)
await page.waitForFunction(() => {
  const panel = document.querySelector('.hud__console')
  if (!(panel instanceof HTMLElement)) return false
  const rect = panel.getBoundingClientRect()
  return rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
    panel.getAnimations().every((animation) => animation.playState === 'finished')
}, null, { timeout: ANIMATION_TIMEOUT })
const mobileSheet = await page.evaluate(() => {
  const panel = document.querySelector('.hud__console')
  const close = document.querySelector('.hud__sheet-close')
  if (!(panel instanceof HTMLElement) || !(close instanceof HTMLElement)) return null
  panel.scrollTop = 800
  const rect = close.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
  return {
    scrollTop: panel.scrollTop,
    scrollable: getComputedStyle(panel).pointerEvents === 'auto' && getComputedStyle(panel).overflowY === 'auto',
    fileTypes: panel.querySelector('input[type=file]').accept.split(','),
    closeVisible: rect.bottom > 0 && rect.top < innerHeight,
    closeTargetable: hit === close || close.contains(hit),
  }
})
check(
  'I11a',
  'fechar permanece visível após rolar o painel mobile',
  mobileSheet?.scrollTop > 0 && mobileSheet.scrollable &&
    mobileSheet.closeVisible === true &&
    mobileSheet.closeTargetable === true,
  JSON.stringify(mobileSheet),
)
check('I43', 'o seletor aceita uma ROM sem tipo conhecido pelo sistema',
  mobileSheet.fileTypes.includes('application/octet-stream'))
await page.mouse.click(195, 150)
const backdropResult = await page.evaluate(() => ({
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
  await page.evaluate(() => {
    const close = document.querySelector('.hud__sheet-close')
    if (close instanceof HTMLButtonElement) close.click()
  })
}
await page.click('.hud__sheet-toggle')
const closedBySwipe = await page.evaluate(() => {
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
await page.click('.hud__sheet-toggle')
await page.keyboard.press('Shift+Tab')
const reverseFocus = await page.evaluate(() => ({
  inside: document.querySelector('.hud__console').contains(document.activeElement),
  last: document.activeElement?.getAttribute('aria-pressed') !== null &&
    document.activeElement?.textContent.includes('Rotação automática'),
}))
await page.keyboard.press('Tab')
const forwardFocus = await page.evaluate(() => document.activeElement?.matches('.hud__sheet-close'))
check('I11e', 'Tab e Shift+Tab mantêm o foco dentro do painel modal', reverseFocus.inside && reverseFocus.last && forwardFocus)
await page.keyboard.press('Escape')
check('I11f', 'Escape fecha e restaura o foco', await page.evaluate(() =>
  document.querySelector('.hud')?.getAttribute('data-sheet') === 'closed' &&
  document.activeElement?.matches('.hud__sheet-toggle')))
// Com a folha fechada, avisos disparados pela cena (slot ocupado, cartucho recusado)
// precisam ser vistos e anunciados — o console está inert e fora da tela.
const closedSheetNote = await page.evaluate(async () => {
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
    top: box?.top,
    announcer: sr === null ? 'ausente' : blockedBy(sr),
    announced: sr?.textContent.startsWith(text) ?? false,
    visible: visible !== undefined,
    inViewport: box !== undefined && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
    overlapsToggle,
  }
})
const longNote = await page.evaluate(async () => {
  const text = `ROM “${'W'.repeat(100)}.rom” carregada no cartucho preto.`
  window.__msx.interactions.setNote(text, false)
  const deadline = performance.now() + 2000
  while (performance.now() < deadline && document.querySelector('.hud__toast')?.textContent !== text) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  const toast = document.querySelector('.hud__toast')
  const box = toast.getBoundingClientRect()
  return { top: box.top, overflowX: toast.scrollWidth - toast.clientWidth, right: Math.round(box.right), width: innerWidth }
})
check('I26b', 'aviso longo sem espaços quebra dentro do toast',
  longNote.overflowX <= 1 && longNote.right <= longNote.width && longNote.top === closedSheetNote.top, JSON.stringify(longNote))
// Teclado físico no mobile: Alt+P abre a folha; Esc fecha e devolve o teclado ao MSX
// (não ao botão "Painel", onde o Espaço seguinte reabriria a folha).
await page.evaluate(() => { document.activeElement?.blur?.(); window.__msx.interactions.setPower(true) })
await page.waitForFunction(() => window.__msx.interactions.getState().emulator !== null, null, { timeout: ANIMATION_TIMEOUT })
await page.keyboard.press('Alt+KeyP')
await page.waitForFunction(() => document.querySelector('.hud')?.getAttribute('data-sheet') === 'open', null, { timeout: ANIMATION_TIMEOUT })
await page.keyboard.press('Alt+KeyP')
await page.keyboard.press('Escape')
const mobileTyping = await observeTyping(['Space'], () => page.keyboard.press('Space', { delay: 120 }))
const mobileShortcutExit = await page.evaluate(() => ({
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
await page.emulateMedia({ reducedMotion: 'reduce' })
await page.setViewportSize({ width: 844, height: 390 })
const emulation = await page.context().newCDPSession(page)
await emulation.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 40, right: 40, bottom: 24 } })
const compact = await page.evaluate(async () => {
  const box = selector => document.querySelector(selector).getBoundingClientRect()
  const toggle = document.querySelector('.hud__sheet-toggle')
  const before = toggle.getBoundingClientRect()
  window.__msx.interactions.setPower(false)
  await window.__test.nextFrame()
  const after = toggle.getBoundingClientRect()
  toggle.click()
  const panel = document.querySelector('.hud__console')
  const style = getComputedStyle(panel)
  const bounds = panel.getBoundingClientRect()
  const powerY = box('.hud__btn--primary').top
  window.__msx.interactions.rejectLocalRom('unreadable')
  await window.__test.nextFrame()
  const result = {
    stable: before.x === after.x && before.width === after.width && powerY === box('.hud__btn--primary').top,
    centered: bounds.width > 0 && bounds.width < innerWidth && Math.abs(bounds.left + bounds.right - innerWidth) < 1,
    reduced: panel.getAnimations().length === 0,
    safe: parseFloat(style.paddingLeft) >= 40 && parseFloat(style.paddingRight) >= 40 &&
      parseFloat(style.paddingBottom) >= 24 && bounds.height <= innerHeight * 0.74 + 1,
    text: getComputedStyle(document.documentElement).webkitTextSizeAdjust,
    cartridgeGap: box('.hud__stack + .hud__btn').top - box('.hud__slot:last-child').bottom,
    viewGap: box('.hud__legend + .hud__stack').top - box('.hud__legend').bottom,
  }
  document.querySelector('.hud__sheet-close').click()
  return result
})
await emulation.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
await emulation.detach()
check('I46', 'o painel horizontal mantém foco visual, tipografia e espaços entre os controles',
  compact.stable && compact.centered && compact.reduced && compact.safe && compact.text === '100%' &&
  compact.cartridgeGap > 0 && compact.viewGap > 0, JSON.stringify(compact))
await page.emulateMedia({ reducedMotion: 'no-preference' })
await page.evaluate(() => window.__msx.interactions.setPower(false))
await page.setViewportSize({ width: 1600, height: 900 })
await page.waitForFunction(() => !document.querySelector('.hud')?.hasAttribute('data-sheet'), null, { timeout: ANIMATION_TIMEOUT })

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
await page.waitForFunction(() => window.__msx.interactions.getState().emulator !== null, null, { timeout: ANIMATION_TIMEOUT })
const typedAfterClick = await observeTyping(['Digit1', 'Space', 'KeyP'], () => page.keyboard.type('1 P', { delay: 120 }))
check('I25', 'clique no botão do HUD não engole a digitação do MSX',
  typedAfterClick.power === true && ['Digit1', 'Space', 'KeyP'].every((code) => typedAfterClick.downs.includes(code)),
  JSON.stringify(typedAfterClick))

// Mesmo caso com o botão JÁ focado por teclado antes do clique: o clique não pode
// deixar esse foco para trás, senão o Espaço da linha BASIC desliga a máquina.
await page.evaluate(() => window.__msx.interactions.setPower(false))
await page.locator('.hud__btn--primary').focus()
await page.click('.hud__btn--primary')
await page.waitForFunction(() => window.__msx.interactions.getState().emulator !== null, null, { timeout: ANIMATION_TIMEOUT })
const typedAfterFocusedClick = await observeTyping(['Digit1', 'Space', 'KeyP'], () => page.keyboard.type('1 P', { delay: 120 }))
check('I25b', 'clique num botão já focado também devolve a digitação ao MSX',
  typedAfterFocusedClick.power === true && ['Digit1', 'Space', 'KeyP'].every((code) => typedAfterFocusedClick.downs.includes(code)),
  JSON.stringify(typedAfterFocusedClick))

// Foco de teclado num botão (Tab) mantém Espaço/Enter no botão, mas letras e dígitos
// seguem para o MSX — sem isso quem navega só por teclado não volta a digitar BASIC.
await page.locator('.hud__btn--primary').focus()
const powerBeforeFocusedTyping = await page.evaluate(() => window.__msx.interactions.getState().power.on)
const typedOnFocus = await observeTyping(['KeyP', 'Digit2'], async () => {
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
await page.waitForFunction(() => window.__msx.interactions.getState().emulator !== null, null, { timeout: ANIMATION_TIMEOUT })
await page.keyboard.press('Alt+KeyP')
const panelEntry = await page.evaluate(() => document.querySelector('.hud__console')?.contains(document.activeElement) ?? false)
const firstControl = await page.evaluate(() => document.activeElement?.textContent ?? '')
await page.keyboard.press('Tab')
const tabMoved = await page.evaluate((first) =>
  document.querySelector('.hud__console')?.contains(document.activeElement) === true &&
  (document.activeElement?.textContent ?? '') !== first, firstControl)
await page.keyboard.press('Escape')
const escaped = await page.evaluate(() => document.activeElement === document.body)
const afterEscape = (await observeTyping(['KeyQ'], () => page.keyboard.press('KeyQ', { delay: 120 }))).downs.includes('KeyQ')
// Um atalho que ninguém encontra não serve a quem depende dele.
const panelShortcutListed = await page.evaluate(() => ({
  listed: [...document.querySelectorAll('.hud__shortcuts dt')].some((dt) => /P$/.test(dt.textContent?.trim() ?? '')),
  aria: document.querySelector('.hud__btn--primary')?.getAttribute('aria-keyshortcuts')?.split(' ').includes('Alt+P') ?? false,
}))
check('I34', 'Alt+P leva o teclado ao painel e Esc devolve ao MSX',
  panelEntry && tabMoved && escaped && afterEscape && panelShortcutListed.listed && panelShortcutListed.aria,
  JSON.stringify({ panelEntry, tabMoved, escaped, afterEscape, ...panelShortcutListed }))

// macOS omits keyup for keys held when Command goes down.
const modifiers = await page.evaluate(async () => {
  const { listen, until } = window.__test
  const capture = listen()
  const delivered = []
  const record = e => delivered.push(e.code)
  document.addEventListener('keydown', record)
  const press = (code, options = {}) => document.body.dispatchEvent(
    new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...options }))
  try {
    press('KeyF')
    await until(() => capture.keys.some(([key, down]) => key === 'KeyF' && down), 'F down')
    press('KeyF', { repeat: true })
    press('MetaLeft', { key: 'Meta', metaKey: true })
    press('KeyS', { metaKey: true })
    press('KeyC', { ctrlKey: true })
    await until(() => capture.keys.some(([key, down]) => key === 'KeyF' && !down), 'F released on Command')
    return { delivered, keys: capture.keys }
  } finally {
    document.body.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyF', bubbles: true }))
    document.removeEventListener('keydown', record)
    capture.stop()
  }
})
check('I44', 'Cmd solta a tecla, repetições ficam no MSX e atalhos do navegador passam',
  modifiers.delivered.join() === 'MetaLeft,KeyS,KeyC' &&
  JSON.stringify(modifiers.keys) === '[["KeyF",true],["KeyF",false]]', JSON.stringify(modifiers))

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
const contacts = await page.evaluate(async () => {
  const { wait, until } = window.__test
  const { engine, interactions: itx } = window.__msx
  const desk = engine.modules.find((module) => module.name === 'Desk')
  const rects = () => desk.uniforms.uContactRect.value
    .slice(0, desk.uniforms.uContactCount.value)
    .map((v) => [v.x, v.y, v.z, v.w].map((n) => n.toFixed(4)).join(',')).join(' ')
  const settle = async () => {
    await wait(1200)
    const live = rects()
    desk.refreshContacts()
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
})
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
  // Teto 1 em todos os modos: o CI por software prende o DPR em 0,1 e, sem isso, os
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
    // DPR efetivo não muda. Ao sair do piso, o teto guardado (0,5) precisa valer.
    step(3)
    const restoreAgain = ceiling(0.25)
    const ceilingThenFour = step(4)
    restoreAgain()
    const ratioAfterRestore = engine.renderer.getPixelRatio()
    return { ...base, ...clamped, ceilingThenFour, ratioAfterRestore }
  } finally {
    engine.resizeCallbacks.splice(engine.resizeCallbacks.indexOf(counter), 1)
    aq.lock(startTier)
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
// Corrida de cartucho e modificadores: cada caso falhava no código anterior.
const lifecycle = await page.evaluate(async () => {
  const { until, listen } = window.__test
  const itx = window.__msx.interactions
  const S = () => itx.getState()
  const slotsEmpty = () => [...itx.slots.values()].every((rig) => rig.phase === 'vazio')
  const o = {}
  for (const slot of ['A', 'B']) itx.ejectCartridge(slot)
  await until(slotsEmpty, 'slots empty before lifecycle checks')
  itx.setPower(true)
  await until(() => S().emulator === 'procedural', 'BASIC running')

  // Um segundo insert enquanto o cartucho sai não pode trocar a referência do slot.
  const selector = document.querySelector('.hud__slot select')
  selector.focus()
  itx.insertCartridge('A')
  await until(() => itx.slots.get('A').phase === 'inserido', 'cartridge seated for leave race')
  o.ejectFocus = document.activeElement?.getAttribute('aria-label')
  itx.ejectCartridge('A')
  const leaving = itx.slots.get('A').cartridge
  itx.insertCartridge('A')
  o.leaveRace = { phase: itx.slots.get('A').phase, sameShell: itx.slots.get('A').cartridge === leaving }
  await until(slotsEmpty, 'leaving cartridge reaches the desk')
  o.leaveRace.slotA = S().slotA

  // Dois aliases compartilham o Shift do MSX.
  const shifts = listen()
  const arrived = (code, down) => shifts.keys.some(([key, state]) => key === code && state === down)
  itx.pressKey('ShiftLeft')
  await until(() => arrived('ShiftLeft', true), 'ShiftLeft closes')
  itx.pressKey('ShiftRight')
  await until(() => arrived('ShiftRight', true), 'ShiftRight closes')
  itx.releaseKey('ShiftRight')
  await until(() => arrived('ShiftRight', false), 'ShiftRight opens')
  o.aliasHeld = itx.screen.internal.shift
  itx.releaseKey('ShiftLeft')
  shifts.stop()
  return o
})
check('I16', 'inserir durante a saída é recusado e o cartucho volta à mesa',
  lifecycle.leaveRace.phase === 'saindo' && lifecycle.leaveRace.sameShell && lifecycle.leaveRace.slotA === null,
  JSON.stringify(lifecycle.leaveRace))
check('I17', 'soltar um Shift mantém o outro pressionado', lifecycle.aliasHeld === true)
check('I45', 'o seletor desativado entrega o foco a Ejetar', /Ejetar.*slot A/.test(lifecycle.ejectFocus))

const chooseRom = (name, buffer) => page.setInputFiles('.hud input[type="file"]', {
  name, mimeType: 'application/octet-stream', buffer,
})
const rom = (marker) => {
  const bytes = Buffer.alloc(0x4000)
  bytes.set([0x41, 0x42, 0x10, 0x40])
  bytes[0x10] = 0xc9
  bytes[0x20] = marker
  return bytes
}
// Complete an older selection last. Its bytes must never replace the new one.
await page.evaluate(() => {
  const read = File.prototype.arrayBuffer
  File.prototype.arrayBuffer = function () {
    File.prototype.arrayBuffer = read
    const gate = Promise.withResolvers()
    const delayed = read.call(this).then(async bytes => { await gate.promise; return bytes })
    window.__finishRead = async () => { gate.resolve(); await delayed }
    return delayed
  }
})
await chooseRom('lenta.rom', rom(0))
await chooseRom('primeira.rom', rom(1))
await page.waitForFunction(() => [...window.__msx.interactions.slots.values()]
  .some(({ phase }) => phase === 'inserido'), null, { timeout: ANIMATION_TIMEOUT })
await page.evaluate(() => window.__finishRead())
await page.evaluate(() => window.__test.nextFrame())
const chosen = await page.evaluate(() => {
  const { slotA, slotB, note } = window.__msx.interactions.getState()
  const marker = window.__msx.interactions.screen.roms.get('preto-generico')[0x20]
  return { cartridge: (slotA ?? slotB)?.id, note, marker }
})
check('I19', 'arquivo escolhido no HUD entra no cartucho preto',
  chosen.cartridge === 'preto-generico' && chosen.marker === 1 && chosen.note?.includes('primeira.rom') &&
  (!OFFLINE || /Recarregue a página/.test(chosen.note)), JSON.stringify(chosen))
if (!OFFLINE) {
  const webMsxIs = (emulator) => page.waitForFunction((emulator) =>
    window.__msx.interactions.getState().emulator === emulator, emulator, { timeout: ANIMATION_TIMEOUT })
  // Uma nova promoção depois de I4c ejetar o último cartucho.
  await webMsxIs('webmsx')
  await page.evaluate(() => window.__msx.interactions.setPower(false))
  await chooseRom('segunda.rom', rom(2))
  await page.evaluate(() => window.__msx.interactions.setPower(true))
  await webMsxIs('webmsx')
  const running = await page.evaluate((url) => {
    const { keyboard, screen } = window.__msx.interactions
    const { cartridgeSlot } = screen.route.bridge.room
    const cartridge = cartridgeSlot.cartridgeInserted(0) ?? cartridgeSlot.cartridgeInserted(1)
    // O WebMSX lança um erro para um nome de tecla que não conhece, e isso o encerraria.
    for (const down of [true, false]) for (const code of keyboard.keyCodes) screen.sendKey(code, down)
    return {
      marker: cartridge.rom.content[0x20],
      afterEveryKey: screen.route.phase,
      scripts: document.querySelectorAll(`script[src="${url}"]`).length,
    }
  }, WEBMSX_URL)
  check('I19b', 'arquivo escolhido com a máquina desligada é o que o WebMSX roda ao religar', running.marker === 2, `marca=${running.marker}`)
  check('I38', 'o WebMSX conhece cada tecla do modelo', running.afterEveryKey === 'live', running.afterEveryKey)
  // Reavaliar o wmsx.js retinha ~2 MB de heap por ciclo.
  check('I23', 'reinserir após ejetar o último cartucho reaproveita o WebMSX carregado',
    running.scripts === 1, `scripts=${running.scripts}`)
}
await page.evaluate(async () => {
  const { interactions } = window.__msx
  for (const slot of ['A', 'B']) interactions.ejectCartridge(slot)
  await window.__test.until(() => [...interactions.slots.values()].every((rig) => rig.phase === 'vazio'),
    'black cartridge back on the desk')
})

// A recusa feita pelo HUD antes de ler o arquivo sobrevive às publicações e é anunciada.
await chooseRom('grande.rom', Buffer.alloc(2 * 1024 * 1024 + 1))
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
  const veil = paragraph.parentElement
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
check('I31', 'falta de WebGL2 aparece com contraste AA e é anunciada',
  /WebGL2/.test(bootMessage.text) && bootMessage.role === 'alert' && bootMessage.contrast >= 4.5 &&
  !await noWebGl.getByRole('checkbox').count(),
  JSON.stringify(bootMessage))
await noWebGl.close()

// Contexto WebGL restaurado recria alvos vazios; o IBL precisa ser regenerado. Com a
// intensidade calibrada (0,11) a perda é sutil, então a sonda amplia o IBL; o controle
// negativo remove o ouvinte e prova que a medida enxerga o IBL apagado.
const sceneLuma = async () => {
  await page.evaluate(async () => {
    await window.__test.nextFrame()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const png = await page.screenshot({ type: 'png', clip: { x: 400, y: 250, width: 800, height: 450 }, timeout: ANIMATION_TIMEOUT })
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
  const app = window.__msx
  const { engine, interactions } = app
  const lighting = engine.modules.find((module) => module.name === 'lighting')
  const canvas = engine.renderer.domElement
  if (!keep) canvas.removeEventListener('webglcontextrestored', lighting.captureEnvironment)
  const lose = engine.renderer.getContext().getExtension('WEBGL_lose_context')
  const restored = new Promise((resolve) => canvas.addEventListener('webglcontextrestored', resolve, { once: true }))
  // During startup the keyboard listener exists before the debug handle does.
  if (keep) delete window.__msx
  const lost = new Promise(resolve => canvas.addEventListener('webglcontextlost', resolve, { once: true }))
  lose.loseContext()
  await lost
  interactions.pressKey('KeyZ')
  const suspended = window.__msxReady === false && !interactions.keyRigs.has('KeyZ')
  interactions.releaseKey('KeyZ', '3d', true)
  window.__msx = app
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  lose.restoreContext()
  await restored
  if (!keep) canvas.addEventListener('webglcontextrestored', lighting.captureEnvironment)
  return suspended
}, withListener)
await page.evaluate(() => {
  window.__msx.hud.setChromeVisible(false)
  window.__msx.interactions.setPower(false)
  window.__msx.scene.environmentIntensity = 3
})
await page.waitForFunction(() => window.__msx.interactions.getState().power.warmth === 0, null, { timeout: ANIMATION_TIMEOUT })
const lumaBefore = await sceneLuma()
const suspended = await cycleContext(true)
const lumaRestored = await sceneLuma()
check('I47', 'perda do contexto suspende as teclas mesmo antes da publicação da cena',
  suspended && await page.evaluate(() => window.__msxReady && !window.__msx.interactions.inputSuspended))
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
