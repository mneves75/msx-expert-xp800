# AGENTS.md — Gradiente Expert XP-800 3D

Reading order: this file → `docs/SPEC.md` → `src/core/types.ts` → `MEMORY.md` and the
newest `memory/YYYY-MM-DD.md`. The spec owns dimensions and values; memory owns decisions
and lessons not derivable from code. This repository is public, so committed memory must
never contain vendor accounts, quotas, costs, private paths, maintainer quotes, or details
of an unfixed security issue.

## What this is, and what "good" means

This is a Cloudflare-hosted Three.js reconstruction of the December 1985 Brazilian MSX1
**Gradiente Expert XP-800**, with WebMSX/C-BIOS on a period CRT. Quality and interaction
reference: `https://ps1-pi.vercel.app/`. Acceptance is a blind side-by-side against
`reference/raw/` (provenance and licenses in `reference/raw/CREDITS.md`; fetch the four
git-ignored images locally). The visual target is product photography. Preserve measured
appearance during maintenance; report known calibration gaps rather than claiming that
functional checks prove photographic identity.

## Invariants

Each boundary protects a deliberate decision; violating one is not cleanup.

1. **Never self-host WebMSX** — it has no declared license (verified:
   `gh api repos/ppeccin/WebMSX --jq '.license'` → `null`; the `license.txt` its headers
   cite does not exist), so redistribution is unlicensed. The emulator loads at runtime
   from this commit-pinned, SRI-verified URL and nothing else:

   ```
   https://cdn.jsdelivr.net/gh/ppeccin/WebMSX@4f4009e86d3e0bb9be7dcd7f0a582b0cd411d660/release/stable/6.0/cbios/embedded/wmsx.js
   integrity="sha384-ZrKfFA57c2hR6DHPG3q0c55xd7wx70ZQLpoWj87znFJaebQcxkKRDJQxZFh+B49S"
   ```

   Do not vendor, bundle, commit, or proxy `wmsx.js`. Offline behavior is the job of
   `src/emulator/ProceduralScreen.ts`. C-BIOS only — no copyrighted MSX ROMs, ever.
   Cartridge content is **authorial Z80 built in code** (`src/emulator/Roms.ts`), and the
   HUD's "Carregar ROM…" runs a user's own file entirely in-browser — bytes stay in
   memory, are never persisted, uploaded, or served.
   Neither path distributes anything; do not turn either into one.

2. **Everything is procedural** — every mesh and every texture is generated in code; no
   downloaded models, texture packs, or HDRIs. Budget < 3 MB gzipped excluding the
   hotlinked emulator. The two opening WebPs are captures of this procedural scene.
   Regenerate them from a full-quality local preview with `node tools/capture-opening.mjs`
   when the opening poses or appearance change. Inspect both orientations.

3. **The spec is the source of truth, and photographs outrank the spec.** `docs/SPEC.md`
   holds every dimension, hex value, and material target — do not invent values it lacks.
   If a reference photograph contradicts it, the photograph wins: fix the spec in the same
   change and say so. Several spec values are *measured calibrations* marked with their
   measurement provenance (keycap roughness, exposure, bloom threshold, CRT scale) —
   re-run the cited measurement before changing one; "looks better to me" is how the
   QWERTY-wash defect got in the first time.

4. **User-facing text is Brazilian Portuguese** with correct diacritics — this is a
   Brazilian machine and the audience is Brazilian. Code identifiers, APIs, and paths
   stay in English.

## Stack and conventions

[package.json](package.json) pins Three.js, its type definitions and Vite. The renderer
uses Three.js WebGL2 passes in `src/core/PostFX.ts` without importing `postprocessing`.
Vite uses Rolldown to drop unused
Three modules, uncalled class members and shader branches no material turns on.
The build packs lighting tables and loads `emulator` lazily. Strict TypeScript enables
`noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Use `unknown` with guards
instead of `any`. Use pnpm only. Run Wrangler under Node, never Bun, which hangs after its first
Cloudflare API call.

`Engine` composes `SceneModule`s from `src/core/types.ts`. Physical models share contracts
and `MaterialLibrary`; the interaction layer coordinates their explicit control APIs.
Teardown runs only after a failed boot, where `Engine.dispose()` loses the WebGL context and
so frees all GPU memory at once. A module's `dispose()` undoes what outlives the context:
listeners, timers, DOM and the emulator. The HUD consumes one typed interaction
subscription; do not add a second state store or event-discovery path.

Use the UI SDK skill and the installed core documentation for shortcut changes. Keep the HUD's native controls.
Boot requests shader programs only through `Warmup`, after the last light is registered.
Three links a different program for each set of lights, material features and kind of
target, so an earlier request, or one for the canvas, compiles programs no frame uses.
Check I36 fails when boot links an unused program or misses a needed one. Every program
delays a first visit, so give a new material the features of an existing one.
`tools/shrink.mjs` deletes code by name. A member counts as used only if the bundle or a file
in `tools/` mentions it, so one you call only from a browser console is gone in production.
Before a material turns on another Three feature, take its switch out of
`UNUSED_SHADER_FEATURES`. Check I37 fails until you do: the shader would draw a wrong picture.
The build also minifies shader text. Anchor an `onBeforeCompile` replacement on an
`#include <…>` line, which survives: any other anchor matches in development only.
`yieldToMain` must not use `scheduler.yield()`, which resumes ahead of the timers the
warm-up depends on.
When changing Three or N8AO, check the coefficient round trip during build, confirm the
procedural AO module replaces the upstream table and compare production captures.
Read [the state map](docs/state-machines.md) before changing what drives the tube, boot
recovery or key ownership, and change the TLA+ model in `formal/` with the code.
Compare captures before updating a digest of the SMAA tables. Keep
the first 96 atlas rows intact. Check p99 and frames over budget as well as
the mean when profiling. BASIC must never read pixels back to drive the light.

## Setup and independent checkouts

Use Node 22.19+ and the pnpm version in `packageManager`:

```bash
pnpm install --frozen-lockfile
pnpm setup:hooks                   # install the blocking ast-grep Git hook
pnpm exec playwright install chromium
pnpm dev                           # interactive Vite server on :5173
pnpm verify:all                    # build, formal/guards and offline browser QA against dist/; owns its servers
pnpm verify:formal                 # check all 6 TLA+ models in formal/; needs everystate, as verify:all does
pnpm verify:online                 # separate real CDN emulator/game integration checks
```

`pnpm verify:all` chooses a free port. For a manually started server use
`pnpm dev --host 127.0.0.1 --port 5174 --strictPort`, and point tools at it with
`MSX_URL=http://127.0.0.1:5174`. Each checkout needs its own node_modules and scratch
outputs; share the pnpm store, never a running server. Create a worktree only when the
user asks. Never terminate another checkout's listener to free your preferred port.
`pnpm dev` binds loopback only; `pnpm dev --host` exposes it on the LAN for phone tests.
If the bundled Playwright headless shell is unusable on a host, `MSX_BROWSER_CHANNEL=chrome`
runs every tool on installed Chrome. CI's bundled build remains the authoritative gate.

CI divides the SwiftShader checks into machine and interface jobs. Run
`MSX_SOFTWARE_RENDERER=1 pnpm verify:all` locally for the combined suite.
The machine job also checks starting with power selected. Reproduce that path
with `MSX_SOFTWARE_RENDERER=1 pnpm verify:all --ci-group=machine`.
The interaction checks drive the production build, so they also prove the build-time
shader and table transforms. They retain both CSS viewports and the real rendering
pipeline, but cap the drawing-buffer DPR at 0.1, render the desk mirror only in the
interface job, and wait for actual animation/contact states.
Software startup and transitions each have a two-minute deadline. The CI job has a fifteen-minute cap.
This mode is not evidence of default-resolution visual quality or frame cost; use the
capture and profiling commands below for those questions.

## Agent workflow

Establish the requested outcome, read its callers and choose the smallest supported
change. Delete unused paths before adding abstractions. Batch independent reads, keep
edits targeted, and delegate substantial independent work only with disjoint ownership.
Preserve the objective, decisions and proof paths when context gets compacted.

Run the matching checks below once; repeat affected checks after a change or failure.
Do not invent a new test framework for a check that the browser harness already covers.
Test what a visitor, WebMSX or a release would notice, and plant the fault to see the check
fail. Code with a cognitive complexity of 5 or less in
[cccc](https://github.com/moznion/cccc) needs no test, unless it holds a regular expression.
Separate offline fallback proof from online integration proof: a skipped CDN check is
not a pass. Finish with the result, evidence and actual limitations in concise prose.
Model selection belongs to the agent runtime, not this repository. This workflow follows
the [Fable 5.1 guidance](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-1)
and [GPT-6.2 Astra guidance](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.2-astra),
checked 2026-09-05.

## Verification — pick the tool that matches the question

Source inspection cannot judge this project. Use the tool whose trigger matches:

| You changed / suspect… | Run | It tells you |
|---|---|---|
| HUD sizing, notices or focus | `node tools/layout-audit.mjs` against preview | Cache-disabled shifts and control movement at three widths |
| Transfer size or startup | `node tools/bench-load.mjs --check-page --runs 5` against preview | Cold HTTP bytes, load, painted replica and interactive scene. Every load and opening view must take under 1 s locally. Use `--cold-shaders` to approximate a first visit and `--game --width 390 --height 844` for WebMSX |
| Anything visible | `node tools/shoot.mjs` (15 poses; `--pose x,y` for a subset) | Renders + a lit-subject gate that fails the batch if the CRT is dark when it shouldn't be |
| Interaction logic, power, cartridges, HUD state | `node tools/verify-interactions2.mjs` | Live behavioral checks (online mode requires actual WebMSX promotion) |
| The panel, file picker, sound or gestures on a phone | Mobile Safari in the iOS Simulator, which reaches `127.0.0.1` itself | What Chrome's touch emulation hides: iOS scrolls only a box that takes touches itself, greys out files of unknown types and starts sound only during a gesture |
| Keyboard layout, key mapping, screen route, physics, BASIC | `node tools/verify-keymap.mjs` | Every modeled key against the MSX matrix (incl. `Ç` and `NumpadEqual`), then 12,000 random steps of the screen pipeline and the generated properties. Needs a dev server started after your last edit: Vite serves a file edited since under a second URL, and the check would patch a copy |
| Exposure, lighting, or tone mapping | `node tools/tune-exposure.mjs` and `node tools/tune-case.mjs` | Clean surface RGB and local photo contrast, with the CRT off; screenshots/JSON in `.scratch/calibration/` |
| The deployed site | `node tools/verify-prod.mjs [url]` | Asserts CSP/HSTS/nosniff/X-Frame-Options on the real response, then that the emulator loads under that CSP, the tube warms, and a cartridge inserts — exiting non-zero on any failure |
| Frame cost, draw calls, pass cost, CPU hotspots | `node tools/profile.mjs --label <name> [--width N --height N --dpr N]` | rAF frame times (vsync and the app presentation cap off), effective DPR/drawing buffer, host load, per-pass A/B in interleaved rounds, draw-call counters (with/without frozen shadows), CDP CPU profile → `.scratch/profile/<name>.json`. Compare labels before claiming a perf win |
| The Super Cósmico game ROM, touch pad or key input | `node tools/probe-game.mjs [url]` (the argument beats `MSX_URL`) | Opens the game via the mobile HUD and checks field, movement, wall death, touch restart and turn, keyboard and 3D joystick against WebMSX pixels. Needs the CDN |

The dev server runs on :5173 (`pnpm dev`). The page exposes `window.__msxReady`,
`window.__msxCamera(pose)`, and `window.__msx.{interactions,postFX,cameraRig,…}` — the
capture harness depends on that contract; if you change camera or bootstrap code, keep it.

`SceneModule.update()` returns `false` when settled. `Engine` then skips presentation
once the camera and every module settle. External changes must call
`window.__msx.engine.requestRender(2)`; changed shadow casters also set
`renderer.shadowMap.needsUpdate = true`. Render-coupled work belongs in `beforeRender()`.
`dt` can reach 1/4 s: integrate all of it, in substeps where a solver needs them. A second
clamp inside a module turns a slow frame into slow motion.
Preserve these contracts, and measure active frame cost separately from idle work.

After capturing, open the PNGs beside `reference/raw/`; an unseen change is not done. If
a visual defect resists a material fix, A/B `window.__msx.postFX.passes` first. The
project's costliest visual detour was chasing a bloom artifact through materials.
For desk changes, compare `front`, `raking`, `cartridge` and `keyboard` with the power off.
Use `--pose back-flat --hide monitor-crt,teclado,joystick --fov 16` to check the reflection
under the sockets against `Gradiente_expert_XP-800_back.jpg`.

## Performance targets

Targets: 60 fps at 1440p on Apple silicon and 1080p on mid-range hardware; fewer than 150
scene draw calls, 900k triangles, and 256 MB texture memory. Active presentation is capped
near 60 Hz, the drawing-buffer area at 3,686,400 pixels and the CRT target at 1536×1152.
Keep keycaps instanced. These targets guide design but are not yet CI-enforced.

## Releases

`package.json` owns the version; `CHANGELOG.md` uses US English and Keep a Changelog.
Releases are tagged `v<semver>` and published as GitHub Releases. A release goes through
two entry points, in this order: the commit is pushed to `main`; `scripts/release.sh staging`
builds that commit in a clean checkout, runs the gates (audit, release-guard tests,
`pnpm verify:all`, build, `dist/` leakage scan), deploys it, proves it live with
`scripts/verify-live.sh staging`, and only then pushes `v<semver>-betaN`;
`scripts/release.sh production` promotes the commit staging serves the same way and pushes
`v<semver>`. `--check` prints the plan and `--dry-run` stops before the deploy. One gate is
skipped only with `--waive <gate>=<reason>`, which `release.json` records under the
git-ignored `.scratch/release/`. Run both under Node; set `MSX_BROWSER_CHANNEL=chrome` where
Playwright's headless shell is unusable. The served commit is
`<meta name="app-commit">` (written by `vite.config.ts` from `RELEASE_COMMIT`), because the
site has no `/health`; `verify-live.sh` reads it and refuses a `-dirty` or `unknown` build.

`pnpm deploy:staging` and `pnpm deploy` remain for a manual deploy, but they run no gate or
live proof and tag nothing: a release goes through `scripts/release.sh`.
`MSX_EXPECTED_VERSION=<version> node tools/verify-prod.mjs <url>` still checks the generated
HTML's `application-version`, the strict headers and the emulator under the CSP in a real
browser; run it against staging after the release and compare asset hashes with the candidate
before promotion. Staging tags use `v<semver>-betaN`; production tags use `v<semver>`. Deploy
only with user authorization.

The build writes `dist/_headers` from `public/_headers` with one year of cache for each file it
emitted, never for `/assets/*`: a missing file answers with the page, which must not be kept.

Before a real deploy, follow [the security decision procedure](SECURITY.md#release-decisions).
Keep the independent report and record for the exact target and source tree.
The tag binds the decision digest to the verified release. A build waiver
cannot replace the security decision. Only the owner can accept a named gap there, which the
tag records as `WAIVED`, never as `PASS`. Release production with a login made for that one
release, named in `RELEASE_LOGIN_HOME`, and sign it out afterwards:
[the README has the commands](README.md#deploying-your-own).

Production checks target `https://msx.mvneves.dev`. Keep the custom domain on the
top-level Worker and `env.staging.routes` empty. Keep the old production
`workers.dev` address active for existing links.
The zone configuration rule for this exact host sets `disable_rum` to true.
Keep the browser probe in production checks. A plain HTTP client can miss
analytics injection that violates the script policy in Chrome.

Staging defaults to no public URL. Only the staging release checkout enables
`workers.dev` for live checks. After production proof run
`node node_modules/wrangler/bin/wrangler.js triggers deploy --env staging`
using the unchanged checked-in config. Confirm both URL flags are false and
the schedule list is empty. The command needs a `dist/`. Production reads the commit
from the staging URL, so a closed one stops the promotion at once:
[open it again](README.md#deploying-your-own) just before. Keep `CLAUDE.md` as the single
import of this file.

## Package management

- **Use pnpm exclusively.** Never use `npm install`, `yarn`, or `bun install` — they ignore `pnpm-lock.yaml` and create duplicate physical copies of every dependency.
- Setup / CI: `pnpm install --frozen-lockfile`
- Add dependency: `pnpm add <pkg>` · dev: `pnpm add -D <pkg>` · workspace pkg: `pnpm --filter <name> add <pkg>`
- Run scripts: `pnpm <script>`
- `node_modules/` is disposable: hardlinked views into the shared pnpm store. Deleting it is always safe; reinstall is fast and offline. Never commit or edit it.
- `pnpm-lock.yaml` is the source of truth: commit it, never hand-edit.
