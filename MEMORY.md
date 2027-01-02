# MEMORY — Gradiente Expert XP-800 3D

Curated project decisions and measurements. Read this with the newest
`memory/YYYY-MM-DD.md`; implementation details belong in code and current rules belong in
`AGENTS.md`.

## Release history

For the live version, read the page's `application-version` and `app-commit` metadata.
The [mobile play audit](docs/MOBILE-PLAY.md) records the 0.3.0 design and replay steps.
See [memory/2026-12-19.md](memory/2026-12-19.md) for the `v0.5.0` wire/startup hillclimb,
formal `everystate` models, `dist/` shader smoke gate, and expanded layout audit.
Version **0.9.2** eliminates hot-path bottlenecks across raycasting, DoF, CRT filtering,
procedural boot textures, SMAA LUT generation, and VRAM duplication: cold boot drops from
1,580 ms to 754 ms median, hover picking from 4.489 ms to 0.020 ms via a flat-array
Triangle BVH, powered-on 1080p frame time from 8.51 ms to 5.10 ms, and GPU VRAM from
564.58 MB to 438.32 MB (`-126.26 MB`) with all 8 tracked texture hashes and SMAA digests
unchanged. See [the 0.9.2 audit](docs/performance.md#hot-path-and-hardware-limit-audit-in-092)
and [memory/2027-01-02.md](memory/2027-01-02.md).
Version **0.8.4** reuses depth maps during stationary CRT updates and finishes the
last reflection before settling. See [the paired measurements](docs/performance.md#depth-maps-while-basic-runs).

Version **0.8.3** ties desk blur to the closest support. See the
[texture and reflection measurements](docs/performance.md#desk-reflections-in-083).
Version **0.8.2** gives a pinch to the camera wherever its fingers land. Three stays at 0.187: the
reasons are in [memory/2026-12-25.md](memory/2026-12-25.md).
Version **0.8.1** reviews everything since 0.6.0: the quality ladder on 75–90 Hz screens, the
cache rule for missing files, refused cartridge files and keys that stayed down.
Version **0.8.0** matches the keyboard, console, desk and plastics to the reference
photographs, from samples measured at full resolution. Values are in SPEC §3.2, §4 and §6,
the lessons in [memory/2026-12-24.md](memory/2026-12-24.md).
Version **0.7.0** links only the shader programs that frames use, while the scene is still
being built, so a first visit is about four times sooner. It drops code that the bundler
keeps and nothing runs (`tools/shrink.mjs`), gives the tube one route, and has 41% less
source and only the checks that guard behaviour. The proofs and traps are in
[memory/2026-12-22.md](memory/2026-12-22.md) and [memory/2026-12-23.md](memory/2026-12-23.md).
Version **0.6.0** replaced `postprocessing` with direct Three.js WebGL2 passes, procedural
SMAA 1x lookup tables (`src/core/smaaTables.ts` + MIT notice in `dist/licenses.md`), a
10-bit planar-predicted area-light codec, and build-time `three/src/` pruning on top of
`v0.5.0`, cutting cold desktop preview traffic to `253,462 B` across 4 requests
(`-56.1%` vs `v0.3.0`, `-17.1%` vs `v0.5.0`; `p99 8.6 ms`, `0` frames over `16.67 ms`).

Version **0.2.3** was deployed to production. Staging tag `v0.2.3-beta1` and
production tag `v0.2.3` identify the same verified application commit,
`cee63c8e0a10ba779361a96af2da749357cf5654`. Linux CI and both live deployments passed;
all ten public files match the final build byte for byte. Release evidence is in
`memory/2026-10-04.md`.

## Product and architecture decisions

- The project is a product-photography-grade Three.js replica of the 1985 Gradiente
  Expert XP-800: a stereo-style main unit and detached keyboard, not a wedge computer.
- WebMSX has no declared license and is runtime-hotlinked only from the pinned,
  SRI-verified jsDelivr URL. Never vendor or proxy it.
- All geometry and textures are procedural; the gzipped project budget is below 3 MB,
  excluding WebMSX.
- Empty cartridge slots use the procedural BASIC screen. A cartridge in a machine that is on
  hands the tube to WebMSX, and ejecting the last one gives it back to BASIC. WebMSX allows
  one machine a page, so it is downloaded once, sleeps when it has no work and is never
  injected again. Every event stores the wish and calls the same `sync()`.
- Pushing either slot cover performs soft reset; the real machine has no reset key.
- The red cartridge runs the authorial Z80 game **Super Cósmico**. The black cartridge
  runs a user-selected ROM of at most 2 MB; bytes remain in browser memory.
- Narrow (≤ 56rem) or short (≤ 42rem) viewports use a modal bottom sheet, at most 40rem
  wide, with a sticky close control, backdrop-tap, and downward-grip-swipe dismissal.
  Closing restores focus to the launcher or the previous Alt+P focus. `verify-interactions2.mjs` owns the
  visibility and hit-target regression checks.
- Modules return `false` from `update()` when settled; render-coupled work belongs in
  `beforeRender()`. External mutations call `engine.requestRender(2)`, and moved or hidden
  shadow casters also invalidate the frozen shadow map.
- `wrangler.jsonc` keeps production and `msx-expert-xp800-staging` as separate Cloudflare
  Worker targets. A release goes through
  `scripts/release.sh`; the `deploy` package scripts are manual and run no gate.
- Active presentation is capped near 60 Hz, the drawing buffer at 2560×1440 physical
  pixels, and the CRT target at 1536×1152. Profiling explicitly disables the presentation
  cap when measuring raw frame cost.
- Coarse pointers and reduced-motion users start without idle auto-rotation. SMAA remains
  the preferred antialiaser, with FXAA selected only after a real renderer probe fails.

## Measured calibrations

- AgX exposure: **0.72**, retained after the clean-surface lighting calibration.
  Keycap material RGB is not a target for illuminated output pixels; the former mixed
  crop included dark gaps. See SPEC §6 for the corrected measurement provenance.
- Key light **5**, screen light **2.6**, desk `#2B2927`: lowered with the keyboard and
  console albedos on 2026-12-24. A contrast ratio inside the photograph's range does not
  show that every surface is a stop too bright; compare absolute clean samples too.
- Wear, dust and smudge maps tile at about **0.2 m**, grain at 1–2 cm. Sharing one density
  makes plastic look like leather or a quilt.
- Bloom: **threshold 1.45, intensity 0.6**. A/B showed that threshold 1.0 admitted the
  light keycaps and washed out the QWERTY block.
- Keycap roughness: **0.55 fresh / 0.36 worn**. The former 0.42/0.28 values produced
  excessive softbox glare; the 1985 ABS reference is more matte.
- CRT: **scale 1.624** (exactly 40% above 1.16), `position.z = −0.465`. Its
  table-level/front-face origin keeps the feet and console gap anchored while making the
  ~21.4-inch monitor easier to view.
- Key travel: **2.6 mm**, confirmed numerically across all nine key classes.
- Black keyboard panel: `#141414`, roughness **0.90**, specular intensity **0.08**. The
  reference remains black under flash; the former `#232323` and 0.80/0.30 response lifted
  and shifted blue under IBL.

## Audit evidence — 2026-09-05

- At the same desktop profile pose, scene submissions fell from **112 to 110**,
  frozen/full submissions from **151/245 to 149/243**, and shader programs from
  **78 to 74**. These are work counters, not a claimed frame-time improvement;
  interleaved timing samples remained noisy. Mobile simulation measured **108**
  scene submissions at 390×844, requested DPR 3, effective DPR 2.
- A seated cartridge formerly kept the powered-off scene rendering because its
  detent equilibrium differed from the commanded endpoint. The corrected rest
  predicate preserves the trajectory and yields **zero** renderer submissions
  during the one-second settled check. The physics regression covers 30/60/144 Hz.
- The nine retained procedural texture hashes are unchanged.
- The managed offline verification passes build, lint, guard controls, key mapping,
  textures, physics and **43/43** interaction checks. Online verification also plays
  the real WebMSX game through movement, wall death, restart and joystick input.
- Detailed decisions and release evidence are in `memory/2026-09-05.md` and the
  audit plan. Physical mobile hardware and non-Apple GPUs remain unverified.

## Performance evidence — 2026-08-07

- At 1920×1080 DPR 1, scene draw calls fell from **258 to 137**, full/frozen submissions
  from **523/429 to 402/308**, and triangles from **677,173 to 507,817**.
- At 390×844 DPR 1, scene calls fell from **129 to 71**, full/frozen submissions from
  **328/234 to 270/176**, and triangles from **584,617 to 445,825**.
- A requested mobile DPR 3 resolves to renderer DPR 2 and a 780×1688 drawing buffer. The
  artifact records viewport, effective DPR, drawing buffer, CPU count, and load average.
- With full projected-screen framing, the scene-only counts then were **112** / **467,609**
  triangles at 1920×1080 DPR 1 and **110** / **477,637** at 390×844 requested DPR 3;
  both remain under the <150 budget. The counts are frustum-dependent, so compare
  performance only at an identical pose.
- Depth-only AO (n8ao 2.0.0) replaced NormalPass+SSAO in v0.2.0-beta3: PostFX
  submissions fell from **159 to 39** desktop and **105 to 39** mobile, and the paired
  AO cost from **2.40 to 1.72 ms** desktop / **2.18 to 1.28 ms** mobile. The adaptive
  ladder is five tiers; AO-off is tier 2, before any DPR cap, because the submission
  saving holds at any resolution while resolution drops are the most visible loss on a
  text-bearing CRT. Full spec and after-numbers: `docs/PERF-SPEC.md`.

## Lighting calibration — 2026-09-05

- Clean console/keyboard samples replaced ROIs crossing the reference logo and rendered
  keys. A smaller, closer key and weaker directional light restore the reference's
  relative console darkness. Geometry, material colors, bloom and exposure stay intact.
- The earlier claim of twice the keyboard's illumination was unsupported: tonemapped
  RGB ratios do not isolate lighting. Likewise, a mixed keycap crop below the material's
  RGB did not show underexposed key faces. The corrected tools preserve screenshots and
  sample coordinates so those assumptions can be checked.
- The photographs have different flash, exposure and color casts. The measured contrast
  ranges are local visual anchors, not proof of photographic identity at every angle.

## Expensive lessons

- The keycap spring became unstable below about **51 fps** because the clamped
  semi-implicit Euler step exceeded `h < 0.828/ω` (**19.7 ms at ω = 42**). One NaN
  corrupted the shared `InstancedMesh`. Subdivide long frames; do not clamp to 1/30 s.
- A frame-time clamp is also slow motion. With the former 1/15 s limit, a 680 ms software
  frame advanced the scene by 66 ms, so CI waited 45 s for a 4.5 s tube warm-up. `Engine`
  owns the only limit (1/4 s) and modules integrate everything they receive.
- A cold HTTP cache is not a first visit. Shader caches outlive the browser context, so every
  startup time published up to 0.6.0 described a repeat visit. First visits took several times
  longer, and 29 of the 79 programs they compiled were never used. Measure them with
  `bench-load --cold-shaders`; `memory/2026-12-22.md` explains what makes them slow.
- A stubborn surface defect may come from post-processing. The QWERTY glare survived
  material changes because bloom, not roughness, caused it. Isolate effects before
  changing calibrated materials.
- Four texture workers reduced isolated generation from **750 ms to 227 ms (3.4×)** with
  identical bytes but delayed real-page `__msxReady` by **5–7%**. The cooperative
  generator was already off the critical path; worker startup made the product slower.
- Sequential graphics benchmarks drift. `gl.finish()` under headless ANGLE/Metal did not
  provide a trustworthy completion barrier. Use interleaved rAF A/B rounds with vsync
  disabled, and reject performance gains below the measured noise floor.
- A tiny `MeshPhysicalMaterial.transmission` can create a scene-wide prepass. Reserve
  transmission for optics whose refraction is visible; clearcoat/opacity is enough for
  indicator lenses.
- Coarse state publication needs semantic endpoints in addition to numeric deltas. A 2%
  threshold could leave the HUD cached at 99%; publish the ready and zero crossings
  explicitly.
- Geometry fit and luminance sampling need different ROIs. A 14%-inset phosphor sample
  can prove the tube is lit but cannot prove that its full projected bounds fit the
  viewport; record both, and gate fit on the uninset box.
- Physical input ownership starts at accepted keydown and ends at its matching keyup.
  Forced hardware release keeps a tombstone until keyup or a fresh non-repeat keydown;
  handle owned events before any later text-entry exclusion, swallow repeats, pass
  through chords never accepted, and treat pointer cancellation as release without
  click-only side effects.
- A required render pipeline must fail closed. Silent direct-render fallbacks can publish
  a partial visual result as ready and make capture/deployment probes approve the wrong
  product.
- A check can measure the wrong instance or the wrong mode. An import without Vite's
  HMR `?t=` query loaded a second, empty texture module and reported 0 bytes; a resize
  check passed on hardware but would fail under CI's reduced software DPR. Plant the
  defect back and run the software mode before trusting a new check.
- Rewriting Git history does not immediately remove an orphaned object from GitHub's API.
  Sensitive material must never enter a published repository in the first place.
