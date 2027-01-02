# Changelog

Notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

Since December 19, 2026, [msx.mvneves.dev](https://msx.mvneves.dev/) serves the XP-800 and is the target for production checks. Existing Workers links still work.

## [Unreleased]

## [0.9.2] — 2027-01-02

### Changed

- Accelerate 3D hover picking with a watertight flat-array AABB Triangle BVH (`src/interaction/raycastBvh.ts`), front-to-back object pruning, spatial-median Quickselect fallback on skewed partitions, and `InstancedMesh` aggregate bounds, cutting hover picking over the CRT screen from 4.489 ms to 0.020 ms mean while preserving Three.js raycast equivalence (layers, drawRange, multi-material groups, equidistant ordering, oblique `far` precision, and dynamic geometry updates).
- Fuse per-frame depth-of-field into a single premultiplied 3×3 sub-texel pass over `RG8` CoC targets, removing six per-frame passes and two full-resolution `RGBA16F` render targets (`-51.4 MB` VRAM at 1080p) while preserving stationary depth caching (`I41`).
- Downsize SMAA intermediate targets to `RG8` edges (`2 B/px`) and `RGBA8` weights (`4 B/px`), and optimize procedural `smaaTables.ts` generation with exact closed-form diagonal/ortho integration (`162.1 ms` → `1.69 ms` in Node, byte-identical SHA-256).
- Move the 32-tap CRT halation and 10-tap composite chroma/dot-crawl filters into a 272×240 MRT prepass (`count: 2`), reducing per-pixel texture fetches at 1536×1152 from 47 to 3 with exact normalized Gaussian chroma weights.
- Replace the procedural BASIC 2D `<canvas>` + `putImageData` upload with a direct `DataTexture` upload (`SRGBColorSpace`, `flipY = true`, no mipmaps) and eliminate per-frame JS allocations in `CrtShader`, `Interactions`, `PostFX`, and `WebMsxBridge`.
- Replace periodic `frame % 240` desk mirror polling with event-driven invalidation keyed on camera pose, viewport size, CRT content/warmth/controls, and display mode, preserving `I40`.
- Optimize procedural boot textures (`worleyField` cell-column unrolling, branchless interior blur/normal fast paths, tileable 256×256 silkscreen wear grain with sparse row skipping, and scalar decal roughness) and align `Materials.ts` anisotropy with `MainUnit.ts`/`Desk.ts` to eliminate duplicate 1024×1024 GPU textures (`-10.7 MB` VRAM) and cut cold 3D boot (`__msxReady`) from `1,580 ms` to `754 ms` median while keeping all 8 tracked texture hashes bit-exact.
- Merge static same-material, same-shadow-flag sub-meshes across `Cartridge`, `CrtMonitor`, `Joystick`, `Keyboard`, and `MainUnit` (preserving exact `docs/SPEC.md` finishes, shadow flags, and `joystick-bola` origin), cutting total GPU VRAM at 1080p from `564.58 MB` to `438.32 MB` (`-126.26 MB`).

### Fixed

- Disconnect `RaycastPicker`'s `ResizeObserver`, clear tooltip timers/DOM, and dispose its internal box geometry/material when `signal` aborts.
- Release strong mesh references from `raycastBvh.ts`'s scratch candidate pool on every `pickNearest` return so disposed scenes can be garbage-collected.

## [0.9.1] — 2027-01-01

### Added

- Add first-party cookieless Dataflare analytics (`msx-expert-xp800`) gated strictly to `https://msx.mvneves.dev` for pageviews and Web Vitals only (clicks, error autocapture, replay, and flags disabled), with no cookies, no `localStorage`/`sessionStorage`, query/hash stripping, origin-only external referrers, and `no-referrer` transport guards.
- Add offline VM guard tests for `public/glass-boot.js` in `tools/guards.test.mjs` and runtime `/_glass/*`, storage, and referrer assertions in `tools/verify-prod.mjs`.

### Changed

- Update Three.js and its type definitions to 0.188.0 and Vite to 8.4.6.
- Align `public/llms.txt`, `docs/MOBILE-PLAY.md`, and `SECURITY.md` with both client behavior and server-side Dataflare daily visitor hashing (`GLASS_SALT_SECRET`), 30-minute session buckets, URL/path/title/referrer and coarse geo/device/browser/OS metadata, 90-day automatic event retention (`GLASS_RETENTION_DAYS=90`), early erasure procedure (`deletePerson`), and D1 Time Travel restore handling.

### Security

- Override transitive devDependency `ws` to `^8.23.4` (`wrangler > miniflare > ws`) in `pnpm-workspace.yaml` to patch four high DoS advisories (`GHSA-rx28-c24h-x234`, `GHSA-w7p6-25gg-jppr`, `GHSA-8862-65x6-997w`, `GHSA-25qv-j4h4-x525`).

## [0.9.0] — 2026-12-28

### Added

- Show the powered-off replica while the 3D scene loads. Visitors can select **Ligar o Expert ao iniciar** to start BASIC as soon as the first live frame appears.
- Check the load event and the first painted replica on both desktop and phone layouts in CI. Keep reporting WebGL readiness separately.
- Exercise late cartridge reads, keyboard focus and modifiers, emulator gestures, adaptive quality, graphics recovery, contact shadows and retained texture memory in offline checks.

### Changed

- Prime the complete scene in one pass on software renderers to avoid a separate driver wait per model. Hardware still primes each module as it becomes available.
- Reuse horizontal noise samples across scanlines and fill the procedural grids directly. The desk, cartridge paper and plastic surfaces keep their original texture bytes.

## [0.8.4] — 2026-12-27

### Fixed

- Let the desk reflection catch up to the final camera position before the scene goes to sleep.

### Changed

- Reuse ambient occlusion and focus maps while the CRT picture changes and the camera and parts stay still. Moving a key, changing the view or switching display modes refreshes the maps.
- Store only the two focus radii in each map, saving 15.82 MiB of texture data at 1080p.

## [0.8.3] — 2026-12-27

### Fixed

- Keep the desk reflection in focus near the keyboard, joystick and cartridges. Blur used to depend on distance from the center of the table, even right under an object.

### Changed

- Share the nearest footprint between the contact shadow and the reflection. Store roughness in the spare channel of the desk normal map, saving one 1024 × 1024 texture.
- Let the filtered desk reflection use the scene's antialiasing. The mirror no longer needs its own pair of four-sample buffers.

## [0.8.2] — 2026-12-25

### Fixed

- Zoom with two fingers wherever they land. A pinch that began on a key, a knob or a cartridge did nothing, and one whose second finger landed on a key typed it. The part now lets go and the camera takes both fingers. A first finger on a key still types it once.
- Go on with a pinch after a third finger touches the screen and leaves. The camera used to stay still until every finger was up.

### Changed

- Draw the BASIC screen only when the tube shows it. A 120 or 144 Hz display used to draw it at its own rate during the opening and the demo, for a tube that shows 60 pictures a second.

## [0.8.1] — 2026-12-24

The first version since 0.6.0 to reach production, together with the changes of 0.7.0 and 0.8.0.

### Changed

- Redraw the shadows only while a key moves. Holding one down used to redraw them in every frame.
- Send each stroke of Caps Lock on a Mac. The browser reports the light, not the key, so the key stayed down on screen and the machine missed every second stroke.
- Let the release gate record a gap that the owner accepts, with its reason and an end date. The reviewer has to agree on a line of the report, and the tag then says `WAIVED` with the name of the gap, never `PASS`.
- Require `everystate` for `pnpm verify:all` outside CI, and run the release script's own tests in CI.
- Update Vite to 8.4.5 and Wrangler to 4.177.0, and drop `pngjs` and five version overrides that no advisory needs any more.
- Drop checks that could not fail or that repeated another.

### Fixed

- Keep full quality on 75 to 90 Hz screens. The 60 fps cap alternates one and two refreshes there, which the quality controller took for a slow machine, so it lowered the resolution step by step.
- Stop caching the page under the address of a missing script. For a year, a browser that asked for a file between two releases would have kept the page's HTML in its place. Only files that exist are now cached that long.
- Say in Portuguese that WebMSX does not know a cartridge file, such as one with an odd size. The emulator stopped the page with a dialog in English and left the previous cartridge running.
- Leave a BASIC program alone when WebMSX finishes downloading, or breaks, after its cartridge has gone out.
- Release the keys held down when Cmd is pressed. macOS never reports that they came up, so they stayed stuck.
- Say what to do when WebMSX or the screen could not load: reload the page.
- Return the focus to where it was after pressing Alt+P twice, and move it to Eject when a cartridge goes in while the focus is on its selector.
- Stop taking keys while the graphics context is lost during startup.
- Keep ambient occlusion off until its shaders are ready, also when the quality drops meanwhile.

### Security

- Remove `blob:` images and workers from the content security policy. Nothing on the page uses them.
- Turn off the extra preview address that Cloudflare gives each uploaded version.

## [0.8.0] — 2026-12-24

Only staging served this version.

### Changed

- Match the machine to the reference photographs. The keyboard is a mid-gray metallic case with gray keys, dark sloping key sides and white legends at the lower left of each key, instead of an almost white one with legends that were hard to read. Enter is dark, with a low step at its upper left, the space bar is darker than the letters, the MSX badge has the slanted logotype, the arrow keys are teal, and slot B has its teal label. The console is a darker brown graphite.
- Bring the keys together. Their bases almost touch, as in the photograph, instead of standing apart over black gaps.
- Give the console its orange-brown service sticker, dark front buttons and, on the back, a small brass volume shaft.
- Light a real table. The machine used to float over a black void; it now stands on a graphite desk in front of a dark gray backdrop.
- Give the plastics a finer grain, with soft wear and a few scratches (new `case.normalMap` and `case.roughnessMap` textures). The console's lid no longer shows a quilted pattern or rows of painted dashes, nor the monitor and joystick a leathery or marbled one.
- Dim the studio light's reflection on the tube, and let the picture fall off a little toward its corners.

### Fixed

- Stop the power cord and the joystick cable from stretching the black contact shadow beside the machine, and turn each shadow with its object.
- Turn the printed ring around the volume control the right way up.

## [0.7.0] — 2026-12-23

### Changed

- Open the page about four times sooner in Chrome, almost six times sooner in Safari's engine and more than twice as soon in Firefox on a first visit, when the browser has compiled none of its shaders yet. Boot used to compile many programs that no frame used, one at a time, after building the scene. It now asks for exactly the ones frames need while the scene is still being built. Turning the camera afterwards no longer compiles anything.
- Download 26% less. The page's own files fell from 278,795 to 206,084 bytes as browsers receive them. Less code accounts for 18%: the build now drops class members that nothing calls and shader branches that no material turns on, and the source shrank from 29,044 to 17,048 lines without changing the picture. The rest is Brotli, which Cloudflare now sends for hashed assets. It packs the same script about 10% smaller than the zstd its edge picks alone.
- Use 11 to 25% less graphics memory, depending on the screen and the quality level.
- Restart the machine when a second cartridge goes in while a game runs, as ejecting one already did. The emulator no longer starts by itself while it is out of sight, and the tube stops drawing once it is off and cold.
- Clear the BASIC program when the power goes off, and accept `let` in lowercase.
- Add `--cold-shaders` to `tools/bench-load.mjs`, which measures a first visit. The `__msxReady` times published so far are repeat visits.
- Run the interaction checks against the production build instead of the dev server, at a smaller drawing buffer, and stop reinstalling system libraries the CI runner already has. The machine checks fell from 366 s to 74 s and the interface checks from 134 s to 77 s, each pair measured on one runner.
- Drop checks that repeated another, read private state or could not fail. The offline interaction suite went from 64 checks to 46, and each rewritten one was seen to fail on a planted fault. It now also notices a held slot cover that resets more than once, a click that sinks the wrong cap and a key WebMSX does not know. `pnpm verify:all` checks the TLA+ models itself.

### Fixed

- Hear every key. The emulated machine reads its keyboard on every third frame, and a quick tap could fall in between: it missed 52 of 120 in one measured run. A key now stays down, and then up, until the machine has read it. The game also starts from the moment its title shows, instead of two seconds later.
- Leave the keyboard focus where it was when a cartridge starts. The hidden emulator used to take it and answered to function keys of its own.
- Scroll the control panel by touch on an iPhone or iPad. It stayed still, so slot B, "Carregar ROM…" and everything below them could not be reached.
- Let an iPhone or iPad visitor choose a cartridge of their own. The file picker greyed out every one, because iOS does not know their extensions.
- Close the control panel on a phone with a tap outside it from the first instant. Right after it opened, that tap could reach the computer behind it.
- Keep the panel's text at one size on an iPhone held sideways. iOS enlarged some of it, up to 1.6 times, and left the rest.
- Let a visitor's own cartridge be heard in Safari, which lets sound start only during a click, a touch or a key press. None of them reached the emulator, so a cartridge that took a while to load stayed silent.
- Refuse ZIP and GZIP files as cartridges. When two files are chosen in a row, load the last one, even if the first is slower to read.
- Leave a gap between "Carregar ROM…" and the buttons above it, between the list of gestures and "Redefinir vista" and, on an iPhone held sideways, between the red "Espaço" key and "Painel". They touched.
- Show BASIC text sharply. The picture has 240 lines and was squeezed into 192 before it reached the tube.
- Print the front lettering in its real proportions. The wordmark was 1.3 times too tall, ran into the POWER strip and crossed the CARTRIDGE label. The arrow on the Enter key is now the slim one of the photographs, and its tip no longer falls off the key.
- Bring the BASIC prompt back after a program that runs itself or a string that keeps doubling, and always on a line of its own.
- Fix the download command for the reference photographs, whose old address stopped working.
- Keep animation in real time down to 4 fps. Frames slower than 1/15 s used to drop the rest of their time, so slow devices saw the CRT warm-up, cartridges, joystick and camera in slow motion. Rendering at 60 fps is bit-identical.

## [0.6.0] — 2026-12-19

### Changed

- Replace the `postprocessing` dependency with direct Three.js WebGL2 passes for N8AO, HDR bloom, depth of field, SMAA 1x, chromatic aberration, film grain, vignette and AgX tone mapping (`253,462 B` local cold desktop across 4 requests vs `305,766 B` in v0.5.0, `396,481 B` in v0.4.1 and `577,800 B` live in v0.3.0; `274,031 B` first-party in the mobile game run excluding WebMSX).
- Generate SMAA 1x `AreaTex` (first 96 rows populated, tail zeroed) and `SearchTex` procedurally instead of embedding PNG atlases, freeze `subsampleIndices` and `AREATEX_PIXEL_SIZE` in `tools/guards.test.mjs`, and include the full SMAA MIT copyright and permission notice in `dist/licenses.md`.
- Re-encode Three's area-light tables with a 10-bit planar-predicted zigzag ASCII codec (`RectAreaLightTexturesLib`: 107.7 kB → 8.96 kB gzip, error < 0.001, beating the v0.5.0 LEB128 codec).
- Prune unused `three/src/` modules, shader libraries, shader chunks, `Color._colorKeywords`, `FrustumArray` and unused curve classes at build time, and minify GLSL templates while preserving preprocessor lines.
- Track `firstParty` and `external` wire bytes separately in `tools/bench-load.mjs`.

### Fixed

- Restore the previous render target inside `finally` in `SmaaPass.ts` and register progressive disposal before the first yield in `PostFX.ts`.

### Removed

- Remove the `postprocessing` package, `tools/pack-smaa.mjs` and `tools/pack-shaders.mjs`.

## [0.5.0] — 2026-12-19

### Added

- Five new TLA+ state-machine models (`EngineLifecycle`, `InteractionLifecycle`, `InputOwnership`, `HudState`, `AdaptiveQuality`) verified with `everystate` via `pnpm verify:formal` and `tools/guards.test.mjs`, each validated with a negative-control mutation.
- Expanded deterministic property tests in `tools/properties.mjs` covering joystick input suspension, `LocalRom` header/size boundaries and stale reload rejection, `Spring` damping regimes, `HingeFlap` frame rates and stall handling, `catenary` degenerate endpoints, and `aoNoise` uniform histograms.
- Shared geometry, canvas, texture, and disposal helpers in `src/models/geom.ts`.
- Production `dist/` shader smoke gate inside `tools/verify-all.mjs` so build-time shader and lookup-table transforms are always browser-verified.
- Playwright Chromium caching (`actions/cache@v6.1.0`, SHA-pinned) in `.github/workflows/ci.yml`.

### Changed

- Narrowed `main.ts` Three.js imports, replaced `instanceof` checks in `Picker.ts` with duck-type flags, stubbed unused `n8ao` neural modules, added build-time GLSL minification and `ShaderLib`/`ShaderChunk` pruning (`tools/pack-shaders.mjs`), quantized LTC tables with 1/2048 2D-delta ZigZag LEB128 varints (`tools/pack-lights.mjs`), compressed SMAA active rows with lossless 2D-delta + zero-RLE (`tools/pack-smaa.mjs`), bundled `src/ui/boot.css` into the hashed stylesheet, and dropped `manualChunks` after A/B benchmarking (single initial bundle: `396,481 → 305,766 B` combined cold HTTP, `-22.9%`, `7 → 4` requests).
- Reduced startup main-thread pauses with 32-row yields and bbox-culled scratch wrapping in `src/textures/procedural.ts`, single-rAF `afterFirstPaint()`, O(N) `warmSceneBuffers()`, and budget-checked yields in `main.ts` and `PostFX.ts` (`__msxReady` `1,462.7 → 1,366.7 ms` median).
- Reused `geom.ts` across `MainUnit`, `CrtMonitor`, `Cartridge`, and `Joystick`, and reused abort helpers exported from `WebMsxBridge.ts` inside `src/emulator/index.ts`.
- Applied `@ui-sdk/core` `formatShortcut` (via `fmtKey` stripping bidi isolates), modern web standards (`<main id="app">`, native `<dialog>` without redundant `role="dialog"` + `closedby="none"` + `<h1>` + `overscroll-behavior: contain`, `aria-describedby` hints, `clip-path: inset(50%)`, `contain: layout style`, opt-in spatial transitions via `prefers-reduced-motion: no-preference`), and Vercel Web Interface Guidelines (`text-wrap: balance/pretty`, `forced-colors` focus outline, `user-select: none` on `canvas`).
- Expanded `tools/layout-audit.mjs` across all main interactive flows at 1440×900, 390×844, and 320×640 under slow network with cache disabled (`0` shifts, `0` moves).
- Consolidated `verify-keymap`, `verify-textures`, and `verify-physics` into one shared browser instance, ran `lint` and `build` in parallel, eliminated the duplicate mobile 3D WebGL boot and blind sleeps in `verify-interactions2.mjs`, and replaced blind sleeps in `verify-prod.mjs` with state predicates.

### Fixed

- Guarded `Engine` context loss/restoration against `disposed`, `renderFailed`, and spurious restores; exposed `engine.lifecycle`; and deduplicated recovery `onReady` callbacks with `recoveryArmed` in `main.ts`.
- Guarded `Interactions` joystick button A press/release and `syncJoystickKeys` against `inputSuspended` so `joystickKeys` never desyncs from `msxKeyOwners`.
- Routed `loadLocalRom` reloads on a seated generic cartridge through generation-checked `applyCartridge`.
- Fixed `tools/pack-shaders.mjs` to match `const` Three.js `ShaderLib` strings, keep chunks referenced outside `#include`, preserve trailing chunk newlines, and keep whitespace boundaries around template interpolations.

## [0.4.1] — 2026-12-19

### Changed

- Pack Three's half-precision area light coefficients, omit unused SMAA subsamples and strip shader comments in production.
- Report p99 and frames over the 60 Hz budget alongside average frame times.

### Fixed

- Derive reflected light from the procedural palette or WebMSX canvas before rendering, removing the CRT's WebGL readback stalls.

## [0.4.0] — 2026-12-19

### Added

- A TLA+ model for cartridge promotion, browser interleavings and generated checks for input, motion, quality and texture caching.
- A throttled layout audit and HTTP request and response accounting through optional mobile game startup.

### Changed

- Reuse noise interpolation and wrapped field boundaries. Pack the area-light tables losslessly and generate AO sampling noise at runtime.
- Split CI across two software-rendering jobs. Wait for delivered keystrokes and keep the complete release suite.
- Update all direct packages and CI actions, adopt UI SDK shortcut metadata, and publish bundled licenses. Require Node 22.19+ and pnpm 12.30.1.

### Fixed

- Reconcile slot changes during emulator startup and cancellation before exposing a cartridge.
- Keep keycaps within their physical travel and reject inherited names as key codes.
- Keep notices anchored during panel dismissal and message changes.

## [0.3.0] — 2026-12-19

### Added

- A **Jogar Super Cósmico** shortcut on compact screens, touch arrows and Space, and a CRT view that stays framed through rotation.
- A recovery dialog for persistent WebGL loss or a failed render. Reloading is always an explicit choice.
- A machine-readable security contact and a touch-to-pixels check in the real WebMSX game probe.
- Agent enforcement in `.claude/settings.json`: agents cannot edit a vendored WebMSX script (`wmsx*.js`) or the lockfile, or run npm, Yarn or Bun installs; a deploy or `scripts/release.sh` asks first; a Stop gate runs `pnpm verify:all` when the tree changed. No instruction lines needed correcting.

### Fixed

- Preserve input order when two taps arrive between frames. A physical key and a virtual key can hold the same cap independently.
- Stop mobile controls from shifting during power-up and file errors. Reflow narrow panels, reset stale modal state and respect reduced motion throughout the HUD.
- Keep the staging verification route reachable during promotion while leaving previews and scheduled jobs disabled.
- Use the top-level Worker for production deployment, status and rollback. Ignore an inherited Cloudflare environment.
- Validate an independent, target-specific security decision before deployment and record its digest on the release tag.
- Allow two minutes for software-renderer startup on both browser viewports. Hardware startup retains the one-minute deadline.

### Security

- Patch Vite, source-map-js, sharp, semver, undici and ws in the development dependency graph.

## [0.2.4] — 2026-10-05

### Added

- `scripts/release.sh <staging|production>` runs a whole release: it builds the pushed commit in a clean checkout, runs the gates, deploys, proves the deployment live and only then pushes the `v<version>-betaN` or `v<version>` tag. Production promotes only the commit staging is serving, and a failed proof leaves no tag and prints the rollback command.
- `scripts/verify-live.sh <staging|production>` reads a deployment and checks the served commit and version, the real page, the entry script, the security headers and a refused request.
- `pnpm test:release` proves the release guards against a fake Wrangler, with no network or Cloudflare login.
- The built page names its commit in `<meta name="app-commit">`, so a deployment shows which commit it serves.

### Changed

- `pnpm deploy` and `pnpm deploy:staging` stay as manual deploys; a release goes through `scripts/release.sh`.

## [0.2.3] — 2026-10-04

### Fixed

- Show external-emulator failures (offline CDN, SRI refusal, timeout, unreadable canvas) as HUD notes; an inserted cartridge no longer falls back to the internal BASIC without a reason.
- Keep the screen-reader status region outside the hidden control console, so notes and state are announced with the mobile sheet closed and after Alt+H; a compact notice above the "Painel" button shows notes while the sheet is closed.
- Stop HUD buttons from swallowing MSX typing: a mouse click no longer leaves any HUD control focused, and a keyboard-focused button keeps only Space, Enter, Tab and Escape, so letters and digits still reach the machine.
- Long unbroken notes (such as ROM file names) wrap inside the HUD instead of running off screen.
- Refresh the desk's contact shadows while shadow casters move, so a cartridge inserted or ejected with the machine off no longer leaves a dark footprint behind.
- Adaptive quality no longer resizes the renderer on steps that leave the effective pixel ratio unchanged (steps 0–2, or steps held by a lower ceiling), which erased its best-cadence reference.
- Release about 24 MiB of intermediate texture height fields once the surface maps are built.
- Raise the boot message to 6.2:1 contrast and announce it; the WebGL2 failure uses an alert role.
- Release the WebGL2 support-probe context immediately instead of holding a second live context.

### Added

- `Alt+P` moves keyboard focus to the control panel and `Esc` returns typing to the MSX. Tab belongs to the MSX, so the cartridge picker and "Carregar ROM…" were previously unreachable without a pointer.
- A procedural SVG favicon; browsers previously received the HTML shell for `/favicon.ico`.

### Changed

- `pnpm dev` binds loopback only; use `pnpm dev --host` to test on a phone over the LAN.
- Verification tools use Playwright's own user agent instead of impersonating third-party crawlers.
- `MSX_BROWSER_CHANNEL=chrome` runs the browser tools on installed Chrome when the bundled headless shell is unusable; CI keeps the bundled build.
- `tools/probe-game.mjs <url>` now targets the given URL even when `MSX_URL` is exported, and prints the resolved target.
- `tools/verify-prod.mjs` asserts that the declared icon is served as `image/svg+xml`.
- Corrected SPEC §10: WebMSX is fetched on cartridge insertion, not on power-on.

### Security

- Overrode transitive `undici` to 7.29.1 (wrangler → miniflare, development tooling only), clearing ten advisories that turned `pnpm audit` red.

## [0.2.2] — 2026-09-23

### Fixed

- Refuse a second insertion while the previous cartridge is still leaving its slot, instead of stranding the old shell in the slot mouth.
- Reapply a local ROM chosen while the machine was off or restarting, so the next power-on runs the new file rather than the previous one.
- Clear held Shift/Control in the built-in BASIC when the machine powers off, and keep a key held while either of its aliases (Shift left/right) is still down.
- Keep the WebMSX room dormant after the last cartridge is ejected; reinserting no longer reloads `wmsx.js` or retains about 2 MB of heap per cycle.
- Regenerate the studio environment lighting after a WebGL context restore.
- Keep oversized or unreadable ROM refusals visible across state updates and announce HUD notes to screen readers.
- Respect side and bottom safe-area insets, prefer `svh` for the mobile sheet, and use the centered control sheet on short windows instead of overlapping docks.
- Warm deferred ambient occlusion within one second even when the main thread stays busy.

### Changed

- Replaced the deprecated `THREE.Clock` with `THREE.Timer`; `ModuleContext` no longer carries an unused clock.
- The game probe waits for a stable splash plus two seconds before pressing Space: C-BIOS ignores a tap in roughly the first second after the splash appears, which the former "boot race" retry masked on every run.
- Deployment header checks reject unexpected CSP directives and verify HSTS `includeSubDomains`, Referrer-Policy, COOP, CORP and the exact Permissions-Policy value.

### Security

- Moved the pinned pnpm from the deprecated 11.13.0 release to 11.27.0 and overrode transitive `sharp` to 0.35.4 (GHSA-rgj7-g3m4-5g8c, development tooling only).

## [0.2.1] — 2026-09-05

### Fixed

- Restore the console's dark graphite contrast with a closer softbox and weaker directional light, preserving geometry, material colors, and exposure.
- Replace contaminated calibration crops with clean surface samples, keep the CRT off during measurements, and save photographic provenance and captures instead of treating material RGB as an output target.

## [0.2.0] — 2026-09-05

### Fixed

- Let seated cartridges settle at their physical detent so a powered-off scene can stop rendering without changing the insertion animation.
- Keep HUD slot state authoritative when an insertion is rejected, and release owned instanced GPU buffers during teardown.
- Derive desk contact shadows from visible geometry and actual instance transforms, removing an invisible quad that enlarged the console's shadow.
- Keep Tab and Shift+Tab focus inside the mobile control panel while it is open.
- Complete the reset cover's physical press before releasing it, so stalled frames cannot swallow the reset action.

### Removed

- Deleted HUD compatibility/discovery scaffolding, duplicate CRT processing paths, unused texture generators and cartridge variants, and superseded incident probes.

### Changed

- Added portable managed offline/online browser verification, observed animation and input assertions, failing-control tests for capture/security guards, and a reproducible SwiftShader CI gate.
- Consolidated agent instructions in AGENTS.md, documented isolated checkout setup, and embedded the package version in deployed HTML.

### Security

- Disabled WebMSX query-string configuration overrides, patched transitive nanoid to 3.3.18, and made deployment checks reject missing or broadened CSP directives.

## [0.2.0-beta7] — 2026-08-10

### Fixed

- Restored pointer hit testing on the sticky mobile sheet header, keeping its close button and pull-down grip usable above scrolled controls.

## [0.2.0-beta6] — 2026-08-10

### Fixed

- Kept the mobile control panel's close action visible while scrolling and added backdrop-tap dismissal.

### Security

- Pinned transitive `nanoid` to 3.3.17, clearing the high-severity advisory in the Vite/PostCSS build chain.

## [0.2.0-beta5] — 2026-08-10

### Removed

- The beta4 parallel shader compilation (`compileAsync` under `KHR_parallel_shader_compile`) — a controlled cold-cache A/B on the iOS simulator measured it as a net regression (24.6 s vs 19.9 s baseline to scene-ready): the programs it links are not the ones the real warm-up renders use, because light and shadow specializations recompile, so boot paid program generation twice. The sliced warm-up path is the boot compiler again.

### Changed

- The mobile AO deferral from beta4 is retained — it measured as the only net win (18.9 s cold vs 19.9 s baseline on the same device and load window, with warm visits around 2.2 s) and the AO fade-in lands about a second after the scene reveals.

## [0.2.0-beta4] — 2026-08-10

### Changed

- Scene shader programs now compile in parallel with the rest of the boot through `KHR_parallel_shader_compile`: each module's subtree is submitted in its own slice right after registration and the driver links while textures upload and post-processing warms, with the previous sliced warm-up unchanged as the fallback when the extension is absent.
- On coarse-pointer (mobile) devices the n8ao ambient-occlusion pass — the largest shader in the app — no longer compiles before the first frame: the scene reveals without AO and the pass warms and re-enables during idle time right after readiness, skipped permanently once the adaptive ladder reaches the AO-off tier. Capture and automation (`navigator.webdriver`) keep the previous frame-one-with-AO behavior.

## [0.2.0-beta3] — 2026-08-07

### Added

- Real ambient-occlusion toggle (`PostFX.setAOEnabled`, `QualityProfile.ao`) and a new adaptive-quality rung that switches AO off before any resolution drop, expanding the ladder to five monotone-down tiers.
- `--lock-tier` flag and a dedicated interleaved AO on/off pair measurement in the profiling tool.

### Changed

- Replaced the normal-pass SSAO with depth-only ambient occlusion (n8ao), eliminating a full second scene submission at every tier: 120 fewer desktop and 66 fewer mobile draw calls, with the AO cost falling from 2.40 ms to 1.72 ms on desktop and from 2.18 ms to 1.28 ms on mobile.

- Reframed desktop and portrait defaults against the CRT's full projected bounds and made required scene, interaction, HUD, and post-processing components fail boot closed.
- Made capture artifacts record requested and effective DPR, drawing-buffer dimensions, and robust p99 screen luminance instead of a single-pixel peak.

### Fixed

- Prevented physical-key repeats from escaping to browser/WebMSX handlers, preserved uncaptured Ctrl/Meta chords, and stopped canceled pointer gestures from triggering click-only hardware actions.
- Made keyboard rebuilds release cached GPU state, refreshed frozen shadows while the CRT rocker moves, and completed procedural texture cache identities.
- Hardened interaction, game, deployment, and JavaScript syntax probes so off-screen targets, partial scenes, render-pipeline failures, and unexpected CSP violations cannot report false success.

## [0.2.0-beta2] — 2026-08-07

### Changed

- Increased the CRT scale exactly 40%, from 1.16 to 1.624 (about 15.3 to 21.4 inches), while preserving its table and console-gap anchors for easier viewing.
- Reframed the default desktop and portrait cameras around the larger screen.
- Made performance checks validate the app-selected responsive camera and made structural lint reproducible in clean clones.

## [0.2.0-beta1] — 2026-08-07

### Added

- Added an isolated Cloudflare staging Worker and `pnpm deploy:staging`; production deployment remains a separate command.
- Added DPR-aware performance profiles with actual renderer pixel ratio, drawing-buffer dimensions, host CPU data, and load averages.

### Changed

- Capped presentation at approximately 60 Hz and the physical drawing buffer at 2560×1440 pixels, while preserving uncapped raw-cost profiling.
- Disabled idle auto-rotation by default for coarse pointers and reduced-motion users, and made the mobile control sheet opaque without canvas blur.
- Updated Wrangler to 4.119.0 and pinned transitive `undici` 7.29.0.

### Fixed

- Added an SMAA runtime shader probe that falls back to FXAA only on incompatible renderers, restoring the complete scene on Safari/iOS without lowering quality elsewhere.
- Published the CRT's ready and fully-off state at exact endpoints so the HUD cannot remain at “Aquecendo · 99%”.

### Performance

- Reduced the 1080p scene from 258 to 137 draw calls and 677,173 to 507,817 triangles; full/frozen submissions fell from 523/429 to 402/308.
- Reduced the 390×844 mobile scene from 129 to 71 draw calls and 584,617 to 445,825 triangles; full/frozen submissions fell from 328/234 to 270/176.
- Removed transmission from two tiny indicator lenses, scheduled desk reflections by elapsed presentation time, and sized the 60 Hz CRT target to the active drawing buffer with a 1536×1152 ceiling.

### Security

- Added a blocking moderate-severity dependency audit to CI and expanded local secret/private-key ignore patterns.
- Completed a source, dependency, runtime-boundary, SRI, response-header, and generated-artifact review with no exploitable critical, high, or medium application finding.

## [0.1.0] — 2026-08-02

First public release.

### Added

- Interactive, procedurally generated Three.js reconstruction of the Gradiente Expert XP-800: main unit, detached 89-key Brazilian keyboard, period CRT, joystick, cartridges, studio set, materials, wear, and textures.
- Authentic power, cartridge, slot-cover soft-reset, 3D keyboard, physical-keyboard, joystick, wireframe, X-ray, camera-reset, and auto-rotation controls.
- Authorial Z80 game **Super Cósmico**, executed by WebMSX, plus browser-only loading of user-owned `.rom` files up to 2 MB; ROM bytes remain in memory and are never uploaded.
- Procedural TMS9918 screen with a working BASIC prompt when both slots are empty or the emulator CDN is unavailable.
- CRT simulation with curvature, phosphor mask, scanlines, persistence, composite artifacts, halation, reflections, warm-up, shutdown decay, and emitted screen light.
- Capture, interaction, key-map, deployment, game, calibration, load, texture, and rendering-performance verification tools.

### Changed

- WebMSX loads only when a cartridge requires it, from a commit-pinned, SRI-verified jsDelivr URL. The project never redistributes WebMSX or proprietary BIOS or game ROMs.
- The specification matches photograph-derived geometry and materials, including the 31/61 mm shell/fascia split, 5.5 mm shell fillet, 2×5 button cluster, vent counts, calibrated colors, and POWER indicator position.
- Cable spans use the shared catenary solver, and the fill light uses the specified 6000 K temperature.
- Emulator routing follows cartridge state: empty slots use the procedural BASIC screen, insertion promotes to WebMSX, and ejecting the last cartridge returns to BASIC.

### Fixed

- Spring integration remains stable below 51 fps without corrupting the instanced keyboard, while preserving the measured 2.6 mm key travel.
- Cartridge state is reconciled when a dormant screen resumes, preventing stale cartridges and boot/ejection races.
- Local ROM validation, deferred loading while powered off, input ownership, held-key release, and game restart behavior match the live emulator flow.
- The CRT completes phosphor decay after power-off; lifecycle timers and input sources are released during disposal.

### Performance

- Render-on-demand skips presentation while the scene is settled; the frozen shadow atlas redraws only when shadow-casting geometry changes.
- Cooperative procedural generation, staged GPU warm-up, seeded texture caches, and a measured degrade-only quality ladder reduce startup and rendering cost without changing generated texture bytes.

### Security

- Cloudflare response headers enforce CSP, HSTS, `nosniff`, frame denial, and immutable caching for hashed assets; CI actions are commit-pinned.
- Reference photographs without redistribution licenses are excluded from the repository and fetched only for local comparison.

[Unreleased]: https://github.com/mneves75/msx-expert-xp800/compare/v0.9.0...HEAD
[0.9.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.8.4...v0.9.0
[0.8.4]: https://github.com/mneves75/msx-expert-xp800/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/mneves75/msx-expert-xp800/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/mneves75/msx-expert-xp800/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/mneves75/msx-expert-xp800/compare/v0.8.0-beta1...v0.8.1
[0.8.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.7.0-beta1...v0.8.0-beta1
[0.7.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.6.0...v0.7.0-beta1
[0.6.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/mneves75/msx-expert-xp800/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta7...v0.2.0
[0.2.0-beta7]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta6...v0.2.0-beta7
[0.2.0-beta6]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta5...v0.2.0-beta6
[0.2.0-beta5]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta4...v0.2.0-beta5
[0.2.0-beta4]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta3...v0.2.0-beta4
[0.2.0-beta3]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta2...v0.2.0-beta3
[0.2.0-beta2]: https://github.com/mneves75/msx-expert-xp800/compare/v0.2.0-beta1...v0.2.0-beta2
[0.2.0-beta1]: https://github.com/mneves75/msx-expert-xp800/compare/v0.1.0...v0.2.0-beta1
[0.1.0]: https://github.com/mneves75/msx-expert-xp800/releases/tag/v0.1.0
