# XP-800 field notes · 2026-12-27

## Desk reflections · v0.8.3

- The nearest support now sets both the shadow and the reflection blur. The four channels of the packed grain map matched the two original maps. [Allocation measurements](docs/performance.md#desk-reflections-in-083) and [verification ledger](tests.json).
- The reflection beneath the rear sockets remains fainter than in the photograph. The desk and lighting keep their calibrated values. An oblique reflection can pick up blur from a neighboring support.

## Pinch and BASIC · v0.8.2

- A second finger gives the gesture to the camera even over a key. BASIC draws at the tube's cadence while key handling continues on every tick.

## Review of everything since 0.6.0 · v0.8.1

- Four fresh reviewers read the code, the documents, the tests and the release path. Each finding was reproduced before its fix, and the fixes were then seen working on the built site.
- Quality ladder: a simulation of the frame cap and the controller put a machine that needs 4 ms per frame on the lowest level at 75, 80, 85 and 90 Hz. With a mean of at least 19 ms also required, it stays at full quality, and the 60 other cases tried end where they did before.
- Missing files: `/assets/anything.js` answered with the page and `immutable` for a year, on production too. The build now writes one cache rule for each file it emitted.
- Cartridge files: the pinned WebMSX refuses files whose size fits no known cartridge, such as 70,000 bytes, with a dialog that stops the page. The page now says so in Portuguese and empties the slot.
- The route check gained a rule for a download that arrives when nobody wants it any more. The old code fails it.

## Matched to the photographs · v0.8.0

- The render was about a stop brighter than the photographs, which the ratio checks could not show. On clean faces the keys went from about rgb(204,200,188) to rgb(131,126,113), against rgb(122–138,125–141,109–124) in the keyboard photograph. The console/keyboard ratio is 0.516/0.424/0.397, inside the photograph's range.
- The desk receives light, wear is centimeters wide instead of sharing the grain's density, and each contact shadow follows its own object.
- Cost at 1920×1080: 111 scene draw calls and 307 thousand triangles. The files total about 220 KB gzipped.
- The monitor and the joystick have no reference photograph, so their finish is a judgement.

## First visits, one screen route and fewer checks · v0.7.0

[Measurements](docs/performance.md) · [State machines](docs/state-machines.md) · [Verification ledger](tests.json)

- PR #28 (`72dada6`): the interaction checks drive the production build on a smaller drawing buffer. CI's machine job fell from 366 s to 74 s and its interface job from 134 s to 77 s, each pair on one runner. Animation now keeps real time down to 4 fps instead of 15.
- PR #29 (`32c4cf2`): boot links the 52 shader programs that frames use instead of 79, while the scene is still being built. A first visit fell from 16.7 s to 3.8 s. The times published before were repeat visits, which hid this. `--cold-shaders` measures a first one.
- PR #30 (`3f7f981`): the game probe judges a turn by where the ship ends up, not by one picture taken in between.
- PR #31 (`e77520f`): `tools/shrink.mjs` drops class members that nothing calls and shader branches that no material turns on. `public/_headers` asks Cloudflare for Brotli on hashed assets.
- PR #32 (`cb2675d`): 41% less source and one route from BASIC or WebMSX to the tube. Fixed the blurred BASIC text, the stretched front lettering, the arrow on the Enter key and a BASIC prompt that did not come back. The rewritten picture was compared frame by frame with the old one.
- PR #33 (`68244d5`): 64 interaction checks became 46 and the physics tool went away. Each rewritten check had to fail on a planted fault first. Two of the first rewrites did not, and were corrected. A fault in the `HudState` model showed that no invariant looked at the keyboard focus. One does now.
- PR #35: every key reaches the emulated machine. The pre-release review and a game probe that failed once under load led here. The machine reads its keys on every third frame of its own, so a fixed 50 ms lost 52 of 120 quick taps, and the game's title was deaf for two seconds. The same change keeps the focus in place when a cartridge starts, refuses archives as cartridges and loads the file chosen last. Running the page in Safari's own engine for the first time then showed that a visitor's cartridge could stay silent there, which is fixed, and that a first visit fell from 19.9 s to 3.4 s.
- PR #36: the first run in the real Mobile Safari, on a simulator, showed that the control panel did not scroll by touch and that the file picker refused every cartridge. In landscape iOS enlarged part of the text, and the red key touched the panel button. All four are fixed. A check that failed now and then led to one more: right after the panel opened, a tap outside it could reach the scene. A first visit on the simulator fell from 31.0 s to 9.2 s.
- Staging release `v0.7.0-beta1` (`cc3f215`): every gate ran again in a clean checkout and the live checks passed at the first attempt. Chrome, Firefox, the WebKit of macOS and Mobile Safari in the simulator ran the game there, and each hashed file reached six kinds of client intact.
- Goals of half the transfer and half the source, set while 0.3.0 was live: a cold load of the live page takes 65% fewer bytes, 201,171 instead of 577,800, so the first is met. The source went from 26,622 to 17,048 lines, 36% less, so the second is not. Three.js is 57% of the script that remains and the models are 18%.
- Version 0.6.0 has no entry here. Its changes are in the [changelog](CHANGELOG.md).

## Optimization, formal verification & modern web · v0.5.0

- PR #24 (`411d97d`): wire bytes **396,481 → 305,766 B (-22.9%, 7 → 4 reqs)**, `__msxReady` **1,462.7 → 1,366.7 ms**, 9/9 texture hashes identical, 15/15 poses pixel-checked (`worst MAE 0.35 / 255`). Documented the irreducible ~240 kB gz vendor floor (`three` + `postprocessing` + `n8ao`).
- PR #25 (`ec3f093`): 5 new `everystate` TLA+ models (`6/6` pass, `6/6` negative controls fail on expected invariants), fixed 3 real state-machine bugs (`Engine`/`main.ts` recovery dedup & restore guards, `Interactions` joystick `inputSuspended` guard, `loadLocalRom` generation-checked reload), expanded `tools/properties.mjs`.
- PR #26 (`66c89c7`): extracted `src/models/geom.ts`, reused `WebMsxBridge.ts` abort helpers, preserved all provenance comments, applied `@ui-sdk/core` `fmtKey`, `modern-web-guidance` & Vercel guidelines fixes, expanded `tools/layout-audit.mjs` (`0` shifts / `0` moves at 1440, 390, 320).
- PR 4 (`0.5.0`): parallel `lint`/`build`, single-browser non-WebGL checks, `dist/` production shader smoke gate in `tools/verify-all.mjs`, removed duplicate `mobilePage` 3D boot & blind sleeps in `verify-interactions2.mjs` / `verify-prod.mjs`, added SHA-pinned `actions/cache@v6.1.0` for Playwright Chromium in CI.

## Production domain · v0.4.0

- Connected [msx.mvneves.dev](https://msx.mvneves.dev/) to the existing production Worker. Confirmed all 12 public files match the release and the previous URL still works.
- Chrome caught an analytics script that a plain HTTP request missed. Disabled injection only for this hostname using a [Cloudflare configuration rule](https://developers.cloudflare.com/rules/configuration-rules/settings/#disable-real-user-monitoring-rum). Retested with the original CSP and checked the main site's response stayed unchanged.
- Verified that the staging release opens only its temporary URL. Unmodified staging stays offline. The release guard now rejects a missed staging edit even when production has `workers_dev` enabled.

## Mobile play · v0.3.0

[Plan and decision criteria](plans/006-mobile-play.md) · [Verification ledger](tests.json)

- Fetched origin and fast-forward checked main at 8b0a918. Baseline version 0.2.4.
- Counted 1,157 functions with cccc 1.8.0. The highest complexity was bootstrap (53).
- Frozen install succeeded. The initial audit reported 18 advisories in development tools.
- Matched package advisories against the resolved paths. Patched Vite and five transitive tools through pnpm. Frozen reinstall and the moderate audit passed.
- Reproduced a 44 px cartridge group overrun with enlarged type at 320 px. Container reflow removed horizontal overflow. Reset stale dialog state at layout transitions.
- At 390 px, disabled cache, 150 ms latency and 200 kB/s, the initial warm-up moved the panel button 56 px and a read error displaced the power button 35 px. Separated coarse status from the percentage and moved notices out of the panel flow.
- Reproduced stale readiness after a rendering exception. Chrome verified recovery after brief loss, prolonged loss, and an explicit reload after a fatal error.
- Replayed the isolated HUD with the same connection and inputs. Both tested widths produced zero layout shift entries. Replaced hover assumptions with capability checks and added a direct touch path to the original cartridge.
- Reduced-motion now suppresses the whole interface transition. Keyboard panel entry and exit are instant. Touch entry takes 280 ms and dismissal takes 220 ms. Inspected the game and panel in both orientations.
- The standards and spec reviews found out-of-order input, a canceled tap reaching the emulator, and stale framing. Reproduced all three in Chrome, then replayed the same sequence successfully. The camera now owns screen framing. ROM notices describe file selection without promising that the emulator accepted it.
- Pruned I11b, which only checked for a DOM node. I11c now always clicks outside the panel and requires both dismissal and focus return. The online probe uses real touch events and checks directional motion in the raster. The keyboard and joystick routes remain covered.
- Production candidate 0.3.0 uses the existing release entry points. Check live metadata and release tags for the deployed identity. The evidence ledger records pre-release observations separately.
- Independent review rejected stale verification and a tag annotation controlled by a public tree hash. Reproduced the false approval against a local bare remote. The release now validates a target-specific decision and records a digest. All 102 release checks passed.
- A local software boot took 69.4 seconds under contention. A timer could also mistake a GPU stall for a resting frame. The software-only startup limit now matches its transition budget. The idle check requires two seconds of advancing engine time with no submissions.
- Replaced a fixed-delay turn sample after a missed observation. The final probe waits for horizontal motion, sends one touch and requires two vertically separated positions. A right-arrow control failed exactly the turn assertion. The online and offline runs each passed 62 interactions on b62092e. The Linux CI result is recorded against the PR head.
- Wrangler 4.119.0 rejected a named production environment. Explicit top-level selection resolved the correct Worker even with staging inherited. Both dry runs and 103 release checks passed. The runtime and browser probes are unchanged since b62092e. The final ledger follows a987612, which includes the production selector fix.
- Released 2f91c3e as v0.3.0-beta1 and v0.3.0 without waivers. All eleven public files matched the candidate on both targets. Both real game probes passed. Staging was disabled after production verification.
- The post-merge Linux run missed Space after mobile panel dismissal. A 1.1 s frame pause reproduced the failure with focus correctly restored. The I35 probe now waits for release before inspecting the captured press. Normal and delayed strokes passed. Withholding Space still failed. This follow-up changes only the harness and evidence.
