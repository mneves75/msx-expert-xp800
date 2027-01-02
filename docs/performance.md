# Startup, transfer and frame pacing

## Hot-path and hardware-limit audit in 0.9.2

Measured on 2027-01-02 against `05852bd` (0.9.1) on Apple M5 Pro, Chrome 159 (WebGL2,
ANGLE Metal), tier 0, presentation cap off (`1920 × 1080` DPR 1 for frame/VRAM/raycast;
`1440 × 900` DPR 1 for `tools/bench-load.mjs --paths / --runs 5`).

| Metric | 0.9.1 (`05852bd`) | 0.9.2 candidate | Delta |
| --- | ---: | ---: | ---: |
| Cold boot `__msxReady` (`bench-load` med) | 1,580.2 ms | 754.0 ms | −52.3% (2.10×) |
| Procedural SMAA LUT build (Node med) | 162.1 ms | 1.69 ms | −99.0% (95.9×, exact SHA-256) |
| Hover `Picker.pickAt` over CRT (200 picks mean) | 4.489 ms | 0.020 ms | −99.6% (224.5×) |
| `profile.mjs` `power/on` (mean / p95 / fps) | 8.512 / 16.7 ms (117.5 fps) | 5.098 / 9.8 ms (196.1 fps) | −40.1% (1.67×) |
| Stationary BASIC (300 frames mean / >16.67 ms) | 6.764 ms / 1 | 4.559 ms / 0 | −32.6% (0 over budget) |
| Orbiting BASIC (300 frames mean / >16.67 ms) | 9.268 ms / 0 | 5.655 ms / 0 | −39.0% (1.64×) |
| GPU VRAM total / textures (`1080p` DPR 1) | 564.58 / 465.79 MB (93 tex) | 438.32 / 339.52 MB (81 tex) | −126.26 MB (−22.4%) |
| Draw calls (full / frozen / scene) | 237 / 138 / 111 | 189 / 115 / 93* | −48 / −23 / −18 |
| Layout audit (`1440 / 390 / 320 px`, Slow-3G) | 0 shifts / 0 moves | 0 shifts / 0 moves | preserved |

\*Four small meshes (`crt-poco-energia`, `monitor-entrada-ac`, `teclado-inuse-rebaixo`,
`teclado-sulco`) were split back out in the final review pass to preserve exact per-mesh
shadow flags (`+4` scene draws, still well below the `< 150` SPEC §10 budget).

Root causes addressed:

- **Hover picking (`src/interaction/raycastBvh.ts`):** Replaced brute-force mesh raycasts
  (26k-tri monitor shell + 7k-tri bezel + 9.6k-tri screen) with a flat-array watertight
  Woop/Benthin/Wald Triangle BVH, spatial-median Quickselect fallback on skewed nodes,
  front-to-back AABB sorting, and `InstancedMesh` aggregate bounds, clearing candidate mesh
  references after every pick.
- **Depth-of-field (`src/core/DepthOfFieldPass.ts`):** Replaced six full-resolution passes
  (160 taps/px across `RGBA16F` buffers) for a 0.3-texel bokeh radius with a single
  premultiplied 3×3 sub-texel pass over `RG8` CoC targets, saving `51.4 MB` VRAM and
  preserving exact `I41` stationary depth reuse.
- **CRT composite & halation (`src/emulator/CrtShader.ts`):** Moved 32-tap halation and
  10-tap normalized Gaussian composite chroma filtering into a 272×240 MRT prepass
  (`count: 2`), cutting 1536×1152 tube fragment fetches from 47 to 3 per pixel.
- **BASIC upload & desk reflection (`ProceduralScreen.ts`, `Desk.ts`):** Replaced 2D
  canvas `putImageData` uploads with a direct `DataTexture` upload (`SRGBColorSpace`, no
  mipmaps) and replaced `frame % 240` mirror polling with event-driven dirty tracking.
- **Boot textures & VRAM (`procedural.ts`, `Materials.ts`, `smaaTables.ts`):** Closed-form
  SMAA table generation, cell-column unrolled `worleyField`, sparse 256×256 tileable decal
  wear grain without redundant `roughnessMap` allocations (`-30.7 MB`), and unified
  anisotropy across materials (`-10.7 MB` duplicate textures). All 8 tracked texture hashes
  and both SMAA table SHA-256 digests stay bit-exact; static-pose visual MAE against 0.9.1
  is `0.371–0.736 / 255` (film-grain noise floor).

## Opening view

The HTML contains a native power checkbox and one responsive image. The browser
selects a 47,862-byte landscape view or a 44,676-byte portrait view. Both come
from the same powered-off scene as the first frame. To refresh them, run
`node tools/capture-opening.mjs` against a local production preview and rebuild.
Check both transitions at the normal drawing-buffer resolution.

The offline interface job discovers the built HTML entries and adds a missing
path to exercise the SPA fallback. At 1440 × 900 and 390 × 844, two new browser
contexts per URL must each load the document and paint the replica in under
1,000 ms. Element Timing must report the image in the requested orientation
covering at least half the viewport. A status message, a successful HTTP
response or an image URL that returns HTML cannot satisfy this check.

Local production preview, Chrome 159 on Apple M5 Pro, Metal, DPR 1, 2026-12-28.
Values are median / p95 milliseconds with a cold HTTP cache. The 3D column
waits for `__msxReady` and a healthy renderer. The baseline used a text-only veil.

| Build and viewport | Shaders | Runs | Load | Replica paint | Interactive 3D |
| --- | --- | ---: | ---: | ---: | ---: |
| 0.8.4, 1440 × 900 | warm | 5 | 117 / 141 | — | 2,671 / 2,750 |
| Local candidate, 1440 × 900 | warm | 5 | 98 / 119 | 72 / 156 | 2,365 / 2,395 |
| 0.8.4, 1440 × 900 | cold | 3 | 137 / 154 | — | 5,383 / 5,435 |
| Local candidate, 1440 × 900 | cold | 3 | 106 / 173 | 68 / 152 | 5,328 / 5,435 |
| Local candidate, 390 × 844 | warm | 3 | 109 / 206 | 76 / 192 | 2,269 / 2,367 |

For both desktop builds, run `node tools/bench-load.mjs --paths / --runs 5`
against a local preview. Use `--runs 3 --cold-shaders` for the second series.
Both discard one warm-up. The 390 × 844 series used `--check-page --runs 3
--width 390 --height 844` before the final CSS alignment adjustment and includes
the first navigation. Host load varied between batches (42–63 for the baseline,
287–340 for the final desktop build on 18 logical CPUs). The observed difference
in scene readiness has no isolated cause. The cold p95 was essentially unchanged.

First-party transfer including requests rose from 214,952 to 264,237 bytes on
desktop in this run, before the software-only change below. The full distribution
includes both images and the lazy emulator chunk. Compressed file by file with
gzip, it measured 325,412 bytes before commit and 325,407 at `5b6cf2b`. The
build stamps the revision and dirty status into the HTML.

Each check below used eight fresh navigations across both widths and paths.

| Browser and build | Maximum load | Maximum replica paint |
| --- | ---: | ---: |
| Installed Chrome, final CSS before commit | 262 ms | 500 ms |
| Bundled Chromium, offline interface job | 125 ms | 116 ms |
| Installed Chrome, clean `5b6cf2b` | 209 ms | 204 ms |

The one-second result covers this local page. Full 3D, remote connections,
physical phones and first-time driver compilation remain separate questions.

In a separate same-browser trial, eight alternating pairs ran the old and new
procedural code. Median generation times fell from 53 to 30.5 ms for the desk,
65.5 to 44.5 ms for two sets of cartridge maps and 410 to 341.5 ms for the
plastic maps. All nine output buffers matched byte for byte by SHA-256. The
horizontal interpolation cache keeps double precision until the Float32 write.
These stage measurements cannot be added to predict what a visitor saves.

Five paired captures at 1280 × 720, DPR 1, power off, kept the same camera
and renderer settings. Mean absolute RGB differences were 0.30–0.41 on a scale
of 255 across `hero`, `front`, `raking`, `cartridge` and `keyboard`. The pictures
include time-dependent grain. They differ at individual pixels, so the exact
buffer comparison above applies only to the generated maps. In the separate
`back-flat` view, the reflection below the sockets remains dimmer than in
the rear photograph. The comparison does not resolve that calibration gap.

### Software renderer

An instrumented startup on the same Mac with bundled Chromium and SwiftShader
at 1600 × 900 reached the end of module construction in 32.7 s. It took 145.4 s
to signal readiness, beyond the two-minute test deadline. Five successive waits
for the graphics driver each used their 20 s allowance. Priming all meshes
together brought the number of fences from eight to two, including effects.
The same diagnostic reached readiness in 68.5 s with that change. Both runs
used the normal software profile, enabled shadows and the same startup buffer.

This is one diagnostic pair under contention. The numbers describe startup on
this host, not frame cost or a portable speedup. Hardware still prepares programs
while the next module builds. I36 checks that boot neither misses a required
program nor links an unused one. I41 also reads the frame after restoring
the camera and normal materials. This verifies a nonempty result and lets
the driver finish the wireframe and X-ray draws before the phone resize.

## Depth maps while BASIC runs

The phosphor, screen light, bloom, bokeh colours and grain keep updating. With the
camera and geometry still, the occlusion and focus radii stay the same. Reusing
their existing targets saves three full-screen draws for AO and five for focus on
high quality. Moving the camera bypasses the mesh comparison. The first stationary
frame takes a fresh snapshot. If a new effect changes depth through a shader, add
that input to `DepthState` before allowing reuse.

On 2026-12-27, Chrome 159 on Apple M5 Pro (WebGL2, ANGLE Metal) ran the production
build of `487e8fa` and this change with the internal BASIC prompt, 1920 × 1080 DPR 1,
tier 0, a 1536 × 1152 CRT and all 264 scene nodes. Each row covers 1,800 live frame
intervals per build. Typical time is the median of the six round means. The p99
and counts use all six rounds. The host was under heavy, varying load.

| Camera | Typical ms, before → after | p99 ms | Frames over 16.67 ms |
| --- | --- | --- | --- |
| Opening pose | 10.47 → 8.91 | 31.4 → 25.9 | 273 → 168 |
| Orbit | 11.21 → 11.22 | 38.0 → 33.0 | 359 → 253 |

All six stationary pairs improved. Orbit time was effectively unchanged. These
measurements include the whole active frame loop with presentation limits off,
as in `tools/profile.mjs`. To repeat, alternate the two previews in ABBA order
three times, with only one page rendering. Lock tier 0 and turn off auto-rotation.
For each visit measure 300 intervals at the opening pose, then 300 with azimuth
`38 + 12 * sin(frame * 0.025)` degrees. Allow 40 lead-in frames per segment.
The timed path used solid materials. A subsequent fix invalidates the maps when
switching to wireframe or X-ray, which can change depth without moving any vertex.

<details>
<summary>Round means in milliseconds, in execution order</summary>

| Build | Opening pose | Orbit |
| --- | ---: | ---: |
| Base | 14.193 | 17.967 |
| Candidate | 9.228 | 10.796 |
| Candidate | 8.783 | 11.877 |
| Base | 12.452 | 10.879 |
| Base | 10.117 | 9.682 |
| Candidate | 7.948 | 11.479 |
| Candidate | 7.834 | 9.617 |
| Base | 9.538 | 11.243 |
| Base | 9.669 | 12.240 |
| Candidate | 9.039 | 10.961 |
| Candidate | 9.286 | 12.907 |
| Base | 10.827 | 11.169 |

</details>

Two focus maps now store only the two half-float radii. WebGL at 1280 × 720
allocated seven full-size RGBA16F and two RG16F targets in place of nine RGBA16F.
At 1080p that saves 15.82 MiB of texture payload, before driver overhead.
With fixed simulation time, opening, CRT, typed input and keyboard captures matched
byte for byte at both 1920 × 1080 and 780 × 1688. Checks I40 and I41 exercise
reflection settling, cache invalidation and pixel equality in the built app.

## Desk reflections in 0.8.3

The [Afterlight lighting study](https://developers.openai.com/pt-BR/blog/building-afterlight-with-astra)
uses surface properties to vary reflections. On the XP-800 the camera already sees a
planar reflection. What was missing was a local measure for its blur. In 0.8.2, 10 mm in
front of the console, the shader chose mip level 0.40. The same gap in front of the
keyboard gave 3.45. At roughness 0.8 both now give 0.79. The nearest footprint is a
proxy, so an adjacent object can still affect the blur. The shadow uses the same minimum
distance, with a single exponential after the loop over the six initial footprints.

Measured in Chrome with WebGL2 on 2026-12-27, using the production build.

- The desk used two 1024 × 1024 RGBA8 textures. Its tangent-space normal now occupies RGB
  and roughness occupies alpha. Reading the four channels in that order before and after
  gave the same SHA-256 digest, `72379c9d8f4e169cba791bccb60da38786b53f9947165b887183045e40677c34`.
  The saved array takes 4 MiB. The corresponding mip chain costs about 5.33 MiB including
  the base level, before driver overhead.
- At 1920 × 1080 DPR 1 the 1344 × 756 mirror requested two multisampled renderbuffers,
  RGBA16F and DEPTH_COMPONENT24, each with four samples. With multisampling disabled on
  the mirror, WebGL recorded neither allocation. The resolved color texture, mipmaps,
  depth buffer and scene antialiasing remain. Actual resident memory depends on the GPU.

To compare pictures, run `node tools/shoot.mjs --power off --width 1280 --height 720 --pose front,raking,cartridge,keyboard`
against each preview. Check the rear panel separately as described in AGENTS.md.
These measurements establish allocation changes. Host contention prevented a reliable
frame-time comparison.

## First visits in 0.7.0

A browser and its operating system keep compiled shaders, so the `__msxReady` times in the
older sections below are **repeat visits**. On a first visit the shader compiler decides how
long the page takes. `node tools/bench-load.mjs --cold-shaders` measures that case: it adds
an invisible constant, different on every run, to each shader.

Median and range of five pairs, both builds in turn, a new Chrome process each time, on
2026-12-23. Other work kept the Mac busy (load average 40–66 on 18 cores), so an idle
machine is faster. Under a load of 540–1,000 the ratios were the same or better.

| Until `__msxReady` | 0.6.0 (`95b6559`) | 0.7.0 | Change |
| --- | ---: | ---: | ---: |
| First visit, 1440×900 | 16.7 s (14.3–20.2) | 3.8 s (2.8–4.2) | 4.4× |
| — main thread blocked by GL calls | 15.0 s | 0.5 s | 29× |
| — longest task | 6.1 s | 0.3 s | 18× |
| First visit, 390×844 phone emulation | 18.4 s (16.4–21.4) | 4.1 s (4.0–4.8) | 4.5× |
| Repeat visit, 1440×900 | 2.1 s (2.0–9.7) | 1.7 s (1.6–1.7) | 1.3× |

- The release build, measured again under a load of 517–612, kept the ratio: 34.6 s
  (31.8–36.4) for 0.6.0 and 7.0 s (6.7–12.9) for 0.7.0 at 1440×900, four pairs in turn.
- Boot linked 79 programs, one at a time and after building the scene. No frame used 29 of
  them, because they were for the canvas or for a scene without its last light. It now links
  52, in parallel, while the scene is still being built: 45 for the frames, 5 that draw the
  studio environment once and 2 for meshes that stay hidden until needed.
- The first turn of the camera used to compile 3 programs and upload 176 kB of buffers. Now
  it finds everything in place: 0 programs, 0 uploads. Check I36 keeps it that way.
- Frames right after the reveal are as smooth as before: over four pairs the slowest took
  30–38 ms before and 30–36 ms after.
- 198 of 205 frames stepped on one fake clock are identical to the previous build. The other
  7 differ in a few bytes, by at most 11 of 255, because modules now join the scene in a
  different order, which decides which of two surfaces at equal depth wins.
- Safari gains more, because WebKit compiles more slowly. In the WebKit of macOS 27.4, the
  engine Safari uses, a first visit at 1280×720 took 19.9 s (14.1–23.4) with 0.6.0 and 3.4 s
  (2.8–5.0) with 0.7.0. A repeat visit took 1.9 s and 1.7 s. These are medians of three pairs
  in turn under a load of 22–46, with the page in a small window of its own instead of the
  Safari app. Playwright's build of WebKit is slower still: 13–22 s against more than 90 s.
- In Mobile Safari, on an iPhone 17 simulator with iOS 27.3, a first visit took 31.0 s
  (26.3–31.0) with 0.6.0 and 9.2 s (9.1–10.6) with 0.7.0, three pairs in turn. A simulator
  compares two builds; it does not tell how long a real phone takes.
- Firefox 162, which has no `KHR_parallel_shader_compile`, took 18.7 s (13.1–19.0) with 0.6.0
  and 8.0 s (7.9–8.8) with 0.7.0: three pairs in turn, headless at 1280×800, under a load of
  15–25. The longest time the page could not answer fell from 18.4 s to 1.6 s.

## 0.7.0 on Cloudflare

Both live sites on 2026-12-23, seen from one Mac with Chrome at 1440×900 under a load of about
10. Bytes and repeat visits come from five runs each, first visits from three pairs in turn.

| | 0.6.0, production | 0.7.0, staging | Change |
| --- | ---: | ---: | ---: |
| Cold load, HTTP bytes both ways | 262,153 | 201,171 | −23.3% |
| First visit until `__msxReady` | 13.2 s (13.2–14.0) | 3.1 s (3.0–3.1) | 4.3× |
| Repeat visit until `__msxReady` | 1.59 s | 1.54 s | −4% |

- The live site took 577,800 bytes with 0.3.0, so a cold load is 65% smaller now.
- Staging sent the three hashed files as Brotli, 205,615 bytes, and production sent 278,285
  bytes of zstd. Clients that accept Brotli, only gzip, only zstd or nothing at all each got a
  body that decodes to the built file, and a revalidation answered 304.

## Code size in 0.7.0

Bytes of the built files, packed locally at the levels the edge uses. Browsers got zstd until
0.6.0 and get Brotli since 0.7.0, because of the rule in `public/_headers`:

| | 0.6.0 (`95b6559`) | 0.7.0 | Change |
| --- | ---: | ---: | ---: |
| TypeScript in `src`, lines | 29,044 | 17,048 | −41.3% |
| Entry script, unpacked | 879,332 | 698,507 | −20.6% |
| — zstd | 252,248 | 210,572 | −16.5% |
| — gzip | 243,870 | 204,128 | −16.3% |
| — Brotli 5 | 226,876 | 189,782 | −16.3% |
| Emulator chunk, unpacked | 57,900 | 29,317 | −49.4% |
| — zstd | 20,806 | 12,301 | −40.9% |
| All four files, zstd | 278,795 | 228,686 | −18.0% |
| All four files, Brotli 5 | 250,743 | 206,084 | −17.8% |
| All four files, as browsers get them | 278,795 | 206,084 | −26.1% |

- The bundler cannot tell that nothing calls a class method, nor read the `#if` lines inside a
  shader string, so it kept both. `tools/shrink.mjs` removes them: 6% of the entry script.
- The rest comes from less source. The models are tables that one builder reads, the physics
  keeps the solvers the scene uses, post-processing is one compositor with short passes, and
  the emulator has one route instead of a queue with generations.
- With the desk hidden, 205 of 205 frames stepped on one fake clock were identical before and
  after that rewrite. The desk itself differs by one level of 255 in at most 4 of 576,000
  pixels, in 19 frames. Later changes to BASIC, the front lettering and the Enter key are
  deliberate and listed in the changelog.
- A frame costs the same: 4.55 ms after and 4.69 ms before, medians of five alternating rounds
  at 1280×720 with the tube on and vsync off, with the same draw calls, triangles and programs.
- Two further ideas were measured and dropped because they save little and make production
  errors unreadable: mangling private property names saves 0.5 kB, and shortening names
  inside shaders saves 2.3 kB.

## Keys in 0.7.0

C-BIOS reads the keyboard on every third frame of the emulated machine, and WebMSX runs fewer
frames when the page is slow. A key used to stay down for a fixed 50 ms, too short for that.
`WebMsxBridge` now counts the machine's own frames and passes a change on once the one before
has been read. The shortest possible taps, sent to the real WebMSX on 2026-12-23:

| Taps the machine registered | Fixed 50 ms, as in 0.6.0 | 0.7.0 |
| --- | ---: | ---: |
| Page at full speed | 36 of 48 | 48 of 48 |
| Page slowed 6× | 20 of 48 | 48 of 48 |
| Page slowed 16× | 12 of 24 | 24 of 24 |

- Half of them were two quick taps of one key, which also need a gap between them that the
  machine can read. The rest were single taps of a key and clicks on the joystick's button.
- C-BIOS starts the counter to its next reading at 0, and it goes round through 255. It read no
  key for four seconds, two of them with the game's title already up. The two cartridges now set
  the counter to 1. A tap made as the title appears started the game in 16 of 16 tries, and in
  none of 16 before.

## Graphics memory in 0.7.0

Textures, buffers and render targets the page asks WebGL for, tube on:

| | 0.6.0 (`95b6559`) | 0.7.0 | Change |
| --- | ---: | ---: | ---: |
| 2560×1440, full quality | 1,047 MB | 888 MB | −15% |
| 1920×1080, full quality | 735 MB | 641 MB | −13% |
| 390×844 phone at 3×, full quality | 579 MB | 514 MB | −11% |
| 2560×1440, after dropping to low quality | 741 MB | 552 MB | −25% |
| 390×844 phone at 3×, after dropping to low quality | 469 MB | 395 MB | −16% |

The effects share two full-size targets instead of owning some each, and changing the quality
gives the other chain's targets back. Most of what remains is the 4× multisampled scene, the
half-float targets and the lettering with its mipmaps.

## Verification time in 0.7.0

CI renders with SwiftShader on four shared cores, so frame cost and simulated time per
frame decide how long the interaction checks take. Each row ran both versions back to back
on one GitHub runner (2026-12-22), because runner hardware alone moved the same job by
1.5×.

| `pnpm verify:all --ci-group` | 0.6.0 (`95b6559`) | 0.7.0 | Change |
| --- | ---: | ---: | ---: |
| `machine`, EPYC 7763 | 366 s | 73, 74 s | 5.0× |
| `interface`, Xeon 8370C | 133, 134 s | 76, 78 s | 1.7× |
| `interface`, EPYC 7763 | 137, 149 s | 79, 80 s | 1.8× |

- `Engine` used to pass at most 1/15 s to a frame that took 680 ms, so animation ran about
  ten times slower than real time and the CRT warm-up alone took 45 s. The limit is now
  1/4 s and every module integrates all of it.
- Stepping both builds by hand on one fake clock at 60 Hz gave 205 of 205 identical frames,
  through power-up, all 15 poses, key presses, joystick, insertion, ejection and power-off.
  The change is only visible below 40 fps.
- A drawing-buffer DPR of 0.25 instead of 0.1 cost 23–33 s per job. The desk mirror, whose
  render target has a fixed minimum size, cost 32–33 s in the machine job.
- `playwright install-deps` took 10–67 s per job and installed nothing the runner lacked:
  23 of 23 runs passed without it.

## 0.6.0 compared with 0.5.0, 0.4.1, 0.4.0 and 0.3.0

Local production preview (`pnpm preview`, 1440×900, five cold Chrome runs, gzip):

| Check | 0.3.0 | 0.4.0 | 0.4.1 | 0.5.0 (`8cf1b91`) | 0.6.0 (local) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Desktop HTTP combined (incl. sent) | 577,800 B (live) | 500,537 B (live) / 488,968 B (local) | 409,948 B (live) / 396,481 B (local) | 305,766 B (local) | **253,462 B** |
| Desktop HTTP requests | 7 | 7 | 7 | 4 | **4** |
| Mobile game `firstParty` (excl. WebMSX) | — | — | unsplit (1,056,111 B total) | — | **274,031 B** |
| Median desktop `__msxReady` | 2,942 ms (local) | 1,530 ms (local) | 1,506 ms (live) | 1,366.7 ms (local) | **1,370.4 ms** |
| First contentful paint | 48 ms | 44 ms | 36 ms | 40 ms | **36 ms** |

Versus the `v0.3.0` live desktop baseline (`577,800 B`), cold desktop transfer fell
**56.1%** and first-party mobile game transfer (excluding external WebMSX, `638,145 B`
in the local 3-run sample) fell **52.6%**. Versus `v0.5.0` local (`305,766 B`), desktop
transfer fell **17.1%** (`-52,304 B`); versus `v0.4.1` local (`396,481 B`), **36.1%**;
versus `v0.4.0` live (`500,537 B`), **49.4%**. On the built bundle (`index-0PVyUWvH.js`:
`879,332 B` raw), `gzip -6` is `243,870 B`, `brotli -4` is `243,650 B`, and `brotli -11`
is `201,233 B`.

Visual fidelity and frame pacing (1440×900 locked tier 0, 1,500 frames, local preview):

- `shoot.mjs` subset (`hero`, `front`, `keyboard`) at 1920×1080: hero `115.3 / 202`,
  front `122.6 / 199`, keyboard `0.0 / 0`; `layout-audit.mjs` recorded 0 shifts and 0
  moves across `1440`, `390`, and `320` px.
- Draw calls with frozen shadows dropped from `149` to **`146`** (`111` scene alone,
  `74` programs, `306,604` triangles).
- Powered-on frame intervals: mean `4.464 ms`, p50 `4.5 ms`, p95 `6.2 ms`,
  **p99 `8.6 ms`**, **max `11.5 ms`**, **`0` over `16.67 ms`** (`224 fps`; host load
  `6.55 → 14.38`). CPU top entries are uniform/texture/draw calls with zero readbacks.

What changed over `v0.5.0`:

- Replaced `postprocessing` with direct Three.js WebGL2 passes (`AoPass`, `BloomPass`,
  `DepthOfFieldPass`, `SmaaPass`, `PostFX`) and exception-safe target/progressive
  disposal (`SmaaPass.ts`, `PostFX.ts`).
- Replaced embedded SMAA PNG atlases with procedural `smaaTables.ts` (`2.80 kB` gzip;
  `SearchTex` exact match; `AreaTex` rows 0–95 max diff 1 LSB, rows 96–559 zeroed),
  with table digests in `tools/guards.test.mjs` and the full MIT notice in
  `dist/licenses.md`.
- Re-encoded `RectAreaLightTexturesLib.js` with a 10-bit planar-predicted zigzag ASCII
  codec (`107,701 → 8,957 B` gzip / `7,471 B` br11; error `< 0.001`), beating `v0.5.0`'s
  LEB128 codec (`12,716 B` gzip / `11,012 B` br11).
- Pruned unused `three/src/` modules, `ShaderLib`/`ShaderChunk` entries (keeping
  `aomap_*`, `sheen_*`, and `cube.glsl.js`), `Color._colorKeywords`, `FrustumArray`,
  and `CurvePath`'s full `Curves` import, minifying GLSL templates while preserving
  preprocessor lines.

## 0.5.0 compared with 0.4.1

Cold desktop preview at 1440×900 (Chrome, 5 cold runs after 1 discarded warm-up):

| Metric | 0.4.1 (`944aac4`) | 0.5.0 | Delta |
| --- | ---: | ---: | ---: |
| Combined HTTP wire bytes | 396,481 B | 305,766 B | -90,715 B (-22.9%) |
| Received / sent bytes | 392,156 / 4,325 B | 303,215 / 2,551 B | -88,941 / -1,774 B |
| Initial requests | 7 | 4 | -3 |
| Initial `dist/` Vite gzip (incl. HTML/CSS) | 386.13 kB | 303.44 kB | -82.69 kB |
| First contentful paint (med) | 36 ms | 40 ms | +4 ms |
| `__msxReady` (med / p95) | 1,462.7 / 1,477.5 ms | 1,366.7 / 1,400.7 ms | -96.0 / -76.8 ms |
| `power/on` frame time (mean / p95) | 4.391 / 10.4 ms | 4.401 / 7.4 ms | flat mean, -3.0 ms p95 |
| Offline `pnpm verify:all` (Chrome) | 49.7 s | 46.3 s | -3.4 s (incl. formal + dist smoke) |

Key changes in 0.5.0:
- Named Three.js imports in `main.ts`, duck-type checks in `Picker.ts`, and virtual stubs for unused `n8ao` neural denoise/upsample models.
- Build-time GLSL minification and unused `ShaderLib`/`ShaderChunk` pruning (`tools/pack-shaders.mjs`, now part of `vite.config.ts` and `tools/shrink.mjs`), validated by the `dist/` production shader smoke check in `tools/verify-all.mjs`.
- LTC tables packed with 1/2048-quantized 2D-predicted ZigZag LEB128 varints (omitting zero `LTC_MAT_2` ch2; `three` table chunk `30.10 → 14.42 kB gz`).
- SMAA active rows (`160×96`, R+G) packed with lossless 2D delta + zero-RLE (`6,916 → 6,701 B gz`).
- `src/ui/boot.css` bundled into the hashed CSS asset; single initial JS bundle won an A/B against 2- and 3-chunk splits (`286.8 kB / 4 reqs` vs `288.3 kB / 5 reqs` and `289.0 kB / 6 reqs` pre-shader-fix).
- **Vendor floor note:** In the final `dist/` bundle (`298.24 kB gz` / `~242 kB br`), `three@0.187.0` + LTC accounts for `~176 kB gz`, `postprocessing@6.39.6` + `n8ao@2.1.2` + core for `~64 kB gz`, and app code for `~56 kB gz`. Breaking `< 198 kB gz` (50% of 0.4.1) is not possible without replacing or forking `three`/`postprocessing` and risking calibrated photographic parity (worst MAE vs 0.4.1 across 15 poses: `0.35 / 255`, 9/9 texture hashes identical).

## 0.4.1 compared with 0.4.0

The cold preview at 1440×900 sent 4,325 B and received 392,162 B through
scene readiness in five Chrome runs. Combined HTTP traffic fell from
488,968 B to 396,487 B (19%). The 50% target remains open. For a full cold
game, even the pinned WebMSX download exceeds half the earlier 1,164,625 B
production total. Keep that request in the game benchmark.

- Three's light tables use its own half-float values. The build checks all
  32,768 entries for exact half-float recovery and absolute error below
  0.001 against Float32. The light chunk dropped from 77.07 to 30.10 kB gzip.
- SMAA 1x uses subsample zero. Keep the first 80 rows plus 16 guard rows,
  clear the unused atlas area and preserve all UVs. The shader digest guards
  this assumption. The postprocessing chunk fell from 264.62 to 223.44 kB gzip.
- Remove line comments from tagged shader strings at build time. Across
  15 camera captures the illumination checks passed. Hero mean stayed at
  115.3 and p99 moved from 202 to 201. This permits small lighting differences.

BASIC now samples a 6×6 grid directly from its palette indices when it
draws. WebMSX exposes a canvas and still needs a small 2D read every sixth
CRT frame. Both paths sample before phosphor decay. Reading the procedural
canvas back had merely moved the stall from WebGL to Canvas 2D.

In successive 1,500-frame Chrome runs at 1440×900, high quality locked,
presentation cap and vsync disabled, v0.4.0 production vs candidate preview,
frames over 17 ms fell from 77 to 32. The worst interval fell from 152.6 to
26.6 ms. Median p99 across three 500-frame windows fell from 95.3 to 22.4 ms.
Mean interval rose from 6.03 to 7.03 ms. A separate 235-frame candidate
profile under load measured 15.28 ms mean and 33.4 ms p95. Startup also
varied (1,840 ms local median vs 1,530 ms previously). These runs support a
reduction in large readback stalls, with no general throughput claim.

Use `node tools/profile.mjs --label active --width 1440 --height 900 --frames 1505 --lock-tier 0`
for a full-window p99 and count above 16.67 ms. Check the CPU profile for
readbacks, and compare multiple runs under similar host load.

## 0.4.0 compared with 0.3.0

Compare a production build on loopback with 0.3.0 at `2f91c3e`. Use the same Chrome
channel and viewport, fresh contexts, one discarded warm-up and five cold samples.
A local preview measures gzip. The edge negotiates its own encoding.

```sh
pnpm build
pnpm preview --host 127.0.0.1 --port 4187 --strictPort
# In another shell
export MSX_URL=http://127.0.0.1:4187 MSX_BROWSER_CHANNEL=chrome
node tools/bench-load.mjs --paths / --runs 5 --label desktop
node tools/bench-load.mjs --paths / --width 390 --height 844 --runs 3 --game --label game
node tools/layout-audit.mjs
```

| Check | 0.3.0 | Candidate |
| --- | ---: | ---: |
| Desktop HTTP responses through scene readiness | 555,809 B | 484,643 B |
| Median first contentful paint | 48 ms | 44 ms |
| Median scene readiness | 2,942 ms | 1,530 ms |
| 95th percentile readiness | 3,123 ms | 1,619 ms |
| Cold texture generation in offline suite | 513 ms | 279 ms |
| Local offline suite elapsed | 65.85 s | 53.81 s |

The original byte counter used the first sample. The new counter waits for size
queries, takes medians and reports requests separately. Its desktop sample sent
4,325 B. HTTP figures exclude TLS and transport overhead. The mobile game run
includes the external CDN script. Promotion measures click to WebMSX, before
gameplay. Use the separate game probe to validate actual pixels.

## Decisions

- Upgrading dependencies raised the entry payload. Packing area-light values by
  channel and byte reduced that chunk from 106.09 to 77.07 kB gzip. The build
  requires both Float32 arrays to survive a byte-for-byte round trip.
- Replacing the N8AO table with deterministic high-frequency sampling reduced the
  application chunk from 203.82 to 136.15 kB gzip. The occlusion pattern changes.
  At 1920×1080, hero screen mean was 115.3 in both captures, p99 201 and 202.
  This checks illumination, not photographic identity.
- Tile field borders once, specialize the three-tap blur and reuse column weights.
  All nine reference textures kept their hashes.
- Keep three initial JS chunks. Automatic, single vendor and per-package splits
  used 475,421, 476,021 and 475,635 gzip bytes against 475,254 in the split trial.
- Reject caching CRT brightness by texture version. A six-second BASIC sample
  still requested 61 GPU reads against 60 before. A larger geometry batch also
  failed to separate consistently from timing variation.
- Split software rendering into two jobs with independent browsers. The first
  split run took 3m14s on its longer job. The previous successful PR took 6m07s.
  Two runners can cost more aggregate time. Full verification still runs locally.

Host load varied and the starting benchmark overlapped verification. The timings
are observations, not isolated causal effects. Desktop transfer fell about 13%.
The 50% transfer, 100× latency and test speed, and half-source goals were missed.
The runtime under src excluding check modules shrank by 71 lines. Tests and
documentation grew. Keep the [model limits](state-machines.md) and
[coverage inventory](properties.md) with any performance claim.
