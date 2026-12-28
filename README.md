# Gradiente Expert XP-800 — Interactive 3D Replica

[![CI](https://github.com/mneves75/msx-expert-xp800/actions/workflows/ci.yml/badge.svg)](https://github.com/mneves75/msx-expert-xp800/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An interactive Three.js reconstruction of the **Gradiente Expert XP-800**, the Brazilian
MSX home computer released in December 1985. The procedural replica pairs a working
MSX emulator with a period CRT. Product photography is the visual target.

![Gradiente Expert XP-800 on a dark desk: console, keyboard, joystick and cartridges, with MSX BASIC on the monitor](docs/hero.jpg)

[Play the XP-800 at msx.mvneves.dev](https://msx.mvneves.dev/)

Inspired by [ps1-pi.vercel.app](https://ps1-pi.vercel.app/); built from scratch.

## Highlights

- **Entirely procedural:** geometry, ABS grain, legends, wear, dust, and studio lighting
  are generated in code. There are no downloaded models, texture packs, or HDRIs; the
  project stays below 3 MB gzipped, excluding the runtime-loaded emulator.
- **Authentic hardware:** a hi-fi-style console, detached 89-key keyboard with `Ç`,
  ~21-inch CRT, joystick, cartridges, and the XP-800's real slot-cover soft reset.
- **Cartridge-aware emulation:** empty slots use a built-in TMS9918 BASIC screen. Inserting
  a cartridge loads WebMSX with C-BIOS from a commit-pinned, SRI-verified CDN URL; ejecting
  the last cartridge returns to BASIC. No proprietary BIOS is shipped.
- **Playable original software:** the red **Super Cósmico** cartridge contains an
  authorial Z80 space-snake game. **Carregar ROM…** runs a user-owned `.rom` file in the
  black cartridge; its bytes remain in browser memory and are never uploaded.
- **CRT simulation:** curved glass, phosphor mask, scanlines, persistence, composite
  artifacts, halation, studio reflections, warm-up, shutdown decay, and emitted light.
- **Graphite desk:** the reflection softens with distance from each object and the roughness
  of the surface. Lift a cartridge and its contact shadow and reflection change together.
- **Measured interaction and rendering:** press individual 3D keys, use the physical
  keyboard, steer with the joystick, insert cartridges, and inspect wireframe or X-ray
  views. The settled scene renders on demand, active presentation is capped near 60 Hz,
  and the drawing buffer uses at most 3,686,400 pixels across both dimensions.

## Controls

The opening image shows the powered-off replica while WebGL prepares the scene.
Check **Ligar o Expert ao iniciar** to start BASIC when the first 3D frame appears.
Uncheck it before then to cancel. The default is off. The live scene supports the
controls below.

On a phone, tap **Jogar Super Cósmico** with both slots empty. This inserts the
original game in slot A, powers on the Expert and frames the CRT. Once the title
has settled, tap **Espaço** to start, use the arrows to collect stars, and tap
**Espaço** after a collision to restart. The game requires the external WebMSX
download. With the CDN blocked, eject the cartridge to use the built-in BASIC screen.

Tap **Painel** for power, cartridges and view controls. Tap the tube to frame it
again after orbiting. **Redefinir vista** restores the desk. If graphics fail, wait
for recovery before choosing **Recarregar página**. Reloading clears the current
game and any local ROM held in memory.

| Action | Input |
|---|---|
| Orbit / pan / zoom | Drag / right-drag / scroll; touch is supported |
| Power | Click the switch or press `Alt+L` |
| Soft reset | Push a slot cover or press `Alt+R` |
| Cartridge A / B | Click a slot or press `Alt+A` / `Alt+B` |
| Mobile control panel | Tap outside it, drag the grip down, or use the close button, which stays visible while scrolling |
| MSX input | Click 3D keys or use the physical keyboard |
| Joystick | Drag the stick; hold button A for fire/Space |
| Frame the CRT | Click or tap its glass. The view follows rotation until you move or reset the camera |
| Wireframe / X-ray | `Alt+W` / `Alt+X` |
| Reset view / auto-rotate | `Alt+V` / `Alt+G` |
| Keyboard-only panel access | `Alt+P` focuses the controls (Tab moves between them); `Esc` returns typing to the MSX |
| Hide / show the interface | `Alt+H` |

The product UI is intentionally Brazilian Portuguese.

## Development

Use Node 22.19 or newer and pnpm 12.30.1. Install [Everystate](https://github.com/mattzcarey/everystate)
on your PATH for local `pnpm verify:all` and `pnpm verify:formal`. Run Wrangler under Node.

```bash
pnpm install --frozen-lockfile
pnpm setup:hooks  # enable the blocking ast-grep commit hook
pnpm exec playwright install chromium
pnpm dev          # http://localhost:5173 (loopback only)
pnpm dev --host   # same server, reachable from a phone on your LAN
pnpm verify       # ast-grep + TypeScript
pnpm verify:all   # build + offline browser checks on an owned free port
pnpm verify:online # real CDN emulator and game checks
pnpm build        # production build in dist/
pnpm test:release # guard tests of the release scripts (fake Wrangler, no network)
scripts/release.sh staging     # gates, deploy, live proof, then the vX.Y.Z-betaN tag
scripts/release.sh production  # promotes the commit staging serves, then the vX.Y.Z tag
pnpm deploy:staging # manual build + staging Worker: no gates, no live proof, no tag
pnpm deploy       # manual build + production Worker: no gates, no live proof, no tag
```

## Verification

[Performance measurements](docs/performance.md) cover cold startup, transfer,
rendering stalls and CI. Use the production preview for size and visual checks
because the build packs lighting tables and generates antialiasing tables procedurally.
The [layout audit](docs/layout-audit.md) includes movements after input.
The [regression inventory](docs/regressions.md) connects past fixes to checks and gaps.
The [generated checks](docs/properties.md) list input domains and limits.
The [state map](docs/state-machines.md) describes all six `everystate` TLA+ models
(`pnpm verify:formal`) and how to run Everystate or TLC.

The managed verification commands start and stop their own server. The offline interface
job requires both the load event and the painted replica in under one second on loopback.
The [startup measurements](docs/performance.md#opening-view) distinguish those events from
the first interactive WebGL frame. To measure all three, run `pnpm build`, start
`pnpm preview`, then run `node tools/bench-load.mjs --check-page --runs 5` against port 4173.
For the focused development checks below, start `pnpm dev`.

`MSX_SOFTWARE_RENDERER=1 pnpm verify:all` runs combined SwiftShader checks at reduced
drawing-buffer resolution. To match the two CI jobs, run it once with
`--ci-group=machine` (also selects power during startup) and once with
`--ci-group=interface` (includes opening timings and graphics recovery).
Visual captures and profiles retain their own explicit resolution settings.

```bash
node tools/shoot.mjs --dpr 2           # 15 poses, p99 light gate, and DPR/buffer proof
node tools/verify-interactions2.mjs   # hardware, input ownership, cancellation, render health
node tools/verify-keymap.mjs          # modeled keys, screen route and generated properties
node tools/tune-exposure.mjs          # clean key faces/shell at several exposures, CRT off
node tools/tune-case.mjs              # clean console/shell contrast with photo provenance
node tools/profile.mjs --label base   # frames, passes, draw calls, CPU, and host load
node tools/profile.mjs --width 390 --height 844 --dpr 3 --label mobile
node tools/probe-game.mjs [url]       # plays Super Cósmico; a URL argument beats MSX_URL
node tools/verify-prod.mjs <url>       # headers, exact CSP behavior, emulator, and cartridge flow
```

See [`AGENTS.md`](AGENTS.md) for the complete trigger table. Open visual captures and
compare them with `reference/raw/`; a generated image that nobody inspected is not proof.
For separate checkouts, use a distinct server port with `--strictPort` and set `MSX_URL`
for the tools. If the bundled Playwright headless shell is unusable on your machine, set
`MSX_BROWSER_CHANNEL=chrome` to run the tools on installed Chrome; CI keeps the bundled
build. Offline verification blocks the CDN deliberately; online verification
requires actual emulator promotion and game behavior and fails if either is unavailable.

## Deploying your own

`pnpm build` produces a fully static `dist/` — no server code, no database, no secrets —
so a fork deploys to any static host (Cloudflare, Netlify, GitHub Pages, S3, nginx…).

- **Cloudflare Workers Static Assets** serves production at [msx.mvneves.dev](https://msx.mvneves.dev/).
  The original [workers.dev address](https://msx-expert-xp800.mvneves.workers.dev/) still works.
  For a fork, replace or remove the top-level `routes` in [`wrangler.jsonc`](wrangler.jsonc)
  before running `pnpm deploy`. Point both release scripts at your own hosts.
- **Release checks** require a [local security decision](SECURITY.md#release-decisions)
  per environment before each real deployment. Use `--check` to inspect a plan and
  `--dry-run` to exercise the build without publishing.
- **Staging:** a release goes through `scripts/release.sh staging`, which deploys to the
  separate `msx-expert-xp800-staging` Worker, proves the deployment live with
  `scripts/verify-live.sh staging` and tags `vX.Y.Z-betaN`; `pnpm deploy:staging` only
  deploys. Run `tools/verify-prod.mjs` against the staging URL before promoting. The HTML's
  `application-version` and `app-commit` meta tags identify the package version and the
  commit; `scripts/release.sh production` refuses any commit staging is not serving.
  Staging has no public route by default. The release checkout enables its
  `workers.dev` URL temporarily, with previews and schedules disabled. After
  production passes, run `node node_modules/wrangler/bin/wrangler.js triggers deploy --env staging`
  with the checked-in configuration and verify that both URL flags and all
  schedules are off. The command needs a `dist/`, so run `pnpm build` first.
  Promotion reads the commit from the staging URL. If it was closed in the meantime,
  open it with the same command and `--config` naming a copy of `wrangler.jsonc` in the
  same folder, with `workers_dev` set to `true` under `staging`. `--dry-run --show-diff`
  prints the change first. Publish the GitHub releases for the verified tags.
- **A login for one release:** make an empty folder with mode 700 and sign in to it with
  `HOME=<folder> node node_modules/wrangler/bin/wrangler.js login --device --scopes account:read user:read workers_scripts:write workers_routes:write zone:read`.
  Name the folder in `RELEASE_LOGIN_HOME` and `scripts/release.sh` gives it to Wrangler alone,
  not to the install or the gates. Your usual login is neither used nor changed. Afterwards run
  the same command with `logout` in place of `login` and its options.
- **Other hosts:** serve `dist/` with SPA fallback and replicate the security and cache
  headers from the built `dist/_headers` (Cloudflare and Netlify read that
  file natively; elsewhere, port the CSP to your host's header mechanism). Leave out its
  `Content-Encoding` line: only Cloudflare's runtime compresses the files to match it.
- Verify a deployment with `node tools/verify-prod.mjs https://your-deploy.example/`.

## Architecture

```text
src/
  core/         Engine, CameraRig, MaterialLibrary, Lighting, PostFX, adaptive quality
  models/       One SceneModule per physical object
  emulator/     Screen pipeline, WebMSX bridge, BASIC, Z80 game, CRT shaders, key map
  interaction/  Picking, spring/damper physics, and interaction state
  ui/           Accessible Brazilian Portuguese HUD
  textures/     Seeded procedural texture generators
```

`Engine` composes modules through the contracts in `src/core/types.ts`. Interaction code
coordinates the explicit APIs of the physical models, and the HUD subscribes to one
authoritative interaction state. When every module and the camera report that they are
settled, `Engine` skips presentation until an interaction or explicit `requestRender()`
invalidates the frame.

Scene modules, interaction, HUD, and post-processing are all required. If one fails, the
page says so, gives the GPU memory back and never publishes the ready flag. The
local screen module loads at first power-on. The optional WebMSX download starts
when a powered machine has a cartridge. The internal screen also works offline.

Active frames are presented at no more than about 60 Hz. Resolution is capped by physical
pixel count rather than CSS size alone, and the CRT processor follows the active drawing
buffer width from 544 to 1536 pixels at 4:3. Profiling disables
the presentation cap explicitly so its timings measure raw cost rather than cadence.

Cloudflare Workers serves `dist/` as static assets with no Worker script. Security and
cache headers live in `public/_headers`, to which the build adds one cache rule for each
  hashed asset it emitted. Its jsDelivr allowance exists only for the
commit-pinned WebMSX hotlink and must stay aligned with that URL and SRI value.

## Documentation

| Document | Purpose |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Working contract, invariants, and verification triggers |
| [`docs/SPEC.md`](docs/SPEC.md) | Dimensions, materials, calibrations, and behavior |
| [Mobile play audit](docs/MOBILE-PLAY.md) | Design decisions, limitations and evidence for the touch route |
| [`FOR_YOU_KNOW.md`](FOR_YOU_KNOW.md) | Architecture and lessons behind the design |
| [`CHANGELOG.md`](CHANGELOG.md) | Current release summary |
| [`SECURITY.md`](SECURITY.md) | Supported version and private reporting |
| [`reference/raw/CREDITS.md`](reference/raw/CREDITS.md) | Photograph provenance and licenses |

## License and credits

- Repository code: [MIT](LICENSE). Third-party components are listed in
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- [WebMSX](https://github.com/ppeccin/WebMSX) by Paulo Augusto Peccin loads at runtime
  and is never redistributed because its repository declares no license.
- [C-BIOS](https://cbios.sourceforge.net/) provides the open BIOS; no proprietary MSX ROM
  is shipped.
- Reference photographs come from the [MSX Wiki](https://www.msx.org/wiki/Gradiente_Expert_XP-800).
  Only CC BY 3.0 images are committed; see `reference/raw/CREDITS.md`.
- MSX, Gradiente, and Expert are trademarks of their respective owners. This project is
  an unofficial tribute.
