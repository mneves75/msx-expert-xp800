import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Plays random histories on the real ScreenPipeline over a fake WebMSX that can take long, fail
 * to download or break in use, and checks after each step what `formal/ScreenRoute.tla` proves
 * of the model. Needs neither the CDN nor WebGL.
 */
export async function verifyRoutes(page, pipeline = '/src/emulator/index.ts') {
  const seen = await page.evaluate(async (pipeline) => {
    const { ScreenPipeline } = await import(pipeline)
    const { WebMsxBridge } = await import('/src/emulator/WebMsxBridge.ts')
    const { Color, Texture } = await import('/node_modules/.vite/deps/three.js')
    const { open } = WebMsxBridge
    const { warn } = console
    let seed = 1
    const random = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      return (seed >>> 8) % n
    }
    const seen = { steps: 0, live: 0, asleep: 0, loading: 0, 'failed to load': 0, 'broke in use': 0 }
    console.warn = () => {}
    try {
      for (let history = 0; history < 400; history++) {
        const slots = new Map()
        const said = []
        const log = []
        let power = false
        let download = null
        let downloads = 0
        let everWanted = false
        let failures = 0
        /** The fake machine, once downloaded. */
        let machine = null
        let broken = false
        const use = (action) => (...args) => {
          if (broken) throw new Error('broken')
          return action?.(...args)
        }
        WebMsxBridge.open = () => {
          downloads++
          download = Promise.withResolvers()
          return download.promise
        }
        const renderer = { domElement: { width: 1152 }, setRenderTarget() {}, render() {} }
        const screen = new ScreenPipeline(renderer, (message) => said.push(message))
        // Keep our own copy of the user's choice. Reading the pipeline's map
        // after each step would also accept a stale cartridge.
        const roms = new Map(screen.roms)
        let boots = 0
        const { internal } = screen
        const { boot } = internal
        internal.boot = () => { boots++; boot.call(internal) }

        const actions = {
          power() { screen.setPower(power = !power) },
          slot() {
            const slot = 'AB'[random(2)]
            const id = ['arcade-vermelho', 'preto-generico'].filter((one) => ![...slots.values()].includes(one))[random(2)]
            if (slots.has(slot) || id === undefined) slots.delete(slot)
            else slots.set(slot, id)
            screen.setCartridge(slot, slots.get(slot) ?? null)
          },
          'same slots'() {
            const before = boots
            for (const slot of 'AB') screen.setCartridge(slot, slots.get(slot) ?? null)
            if (boots !== before) throw new Error('slots that did not change restarted BASIC')
          },
          file() {
            const before = boots
            const file = new Uint8Array(1)
            roms.set('preto-generico', file)
            screen.setLocalRom(file)
            if (boots !== before) throw new Error('choosing a file restarted BASIC')
          },
          reset() { screen.reset() },
          key() { screen.sendKey('KeyA', random(2) === 0) },
          async arrive() {
            if (download === null) return
            const before = boots
            machine = { awake: true, seated: new Map() }
            broken = random(8) === 0
            download.resolve({
              texture: new Texture(), width: 272, height: 240, frameAverage: new Color(),
              wake: use(() => { machine.awake = true }),
              sleep: use(() => { machine.awake = false }),
              seat: use((slot, rom) => {
                if (rom) machine.seated.set(slot, rom)
                else machine.seated.delete(slot)
                return true
              }),
              reset: use(), sendKey: use(), update: use(), dispose: use(),
            })
            download = null
            await null
            if (power && slots.size > 0) return
            // It broke while it was being put to sleep.
            if (broken) failures++
            if (boots !== before) throw new Error('a download nobody wants any more restarted BASIC')
          },
          async fail() {
            if (download === null) return
            const before = boots
            download.reject(new Error('no network'))
            download = null
            failures++
            seen['failed to load']++
            await new Promise((resolve) => setTimeout(resolve))
            if (boots !== before) throw new Error('a failed download restarted BASIC')
          },
          break() { if (machine !== null && random(4) === 0) broken = true },
        }
        const names = Object.keys(actions)
        for (let step = 0; step < 30; step++) {
          const name = names[random(names.length)]
          log.push(name)
          await actions[name]()
          await null
          const wanted = power && slots.size > 0
          everWanted ||= wanted
          if (broken && failures === 0 && wanted) {
            failures++
            seen['broke in use']++
          }
          screen.update(1 / 60)

          const { phase } = screen.route
          const live = wanted && machine !== null && failures === 0
          const rules = {
            'WebMSX runs exactly while there is something to run': (phase === 'live') === live && (screen.kind === 'webmsx') === live,
            'it sleeps otherwise': machine === null || failures > 0 || machine.awake === live,
            'it holds what the slots hold': !live || ['A', 'B'].every((slot) => machine.seated.get(slot) === roms.get(slots.get(slot))),
            'one screen runs while the machine is on, and none while it is off': (internal.mode !== 'off') === (power && !live),
            'it is downloaded once, when first needed': downloads === Number(everWanted),
            'each failure is told once': said.length === failures,
          }
          for (const [rule, holds] of Object.entries(rules)) {
            if (!holds) throw new Error(`${rule}: ${log.join(' ')} left ${phase}`)
          }
          seen.steps++
          if (phase in seen) seen[phase]++
        }
      }
    } finally {
      WebMsxBridge.open = open
      console.warn = warn
    }
    return seen
  }, pipeline)
  const rare = Object.entries(seen).filter(([, count]) => count < 20)
  if (rare.length > 0) throw new Error(`Histories hardly reach ${rare.map(([name]) => name).join(', ')}: ${JSON.stringify(seen)}`)
  console.log(`✓ screen route: ${JSON.stringify(seen)}`)
}

/** Checks every model in `formal/`. Returns `false` where everystate is not installed. */
export function verifyModels() {
  const bin = ['everystate', '/opt/homebrew/bin/everystate'].find((name) => !spawnSync(name, ['--version']).error)
  if (bin === undefined) return false
  const folder = fileURLToPath(new URL('../formal/', import.meta.url))
  const models = readdirSync(folder).filter((file) => file.endsWith('.tla'))
  if (models.length === 0) throw new Error('formal/ has no model to check')
  for (const model of models) {
    const { stdout } = spawnSync(bin, [folder + model], { encoding: 'utf8' })
    if (!stdout.includes('No error has been found.')) throw new Error(`${model} failed:\n${stdout}`)
    console.log(`✓ ${model}: ${/.*distinct states found/.exec(stdout)}`)
  }
  return true
}

if (process.argv.includes('--models') && !verifyModels()) throw new Error('everystate is not installed')
