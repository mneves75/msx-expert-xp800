# Startup, transfer and frame pacing

## 0.5.0 compared with 0.4.1, 0.4.0, 0.3.0 and main (`411d97d`)

Local production preview (`pnpm preview`, 1440×900, five cold Chrome runs, gzip):

| Check | 0.3.0 | 0.4.0 | 0.4.1 | `411d97d` (PR #24) | 0.5.0 (local) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Desktop HTTP combined (incl. sent) | 577,800 B (live) | 500,537 B (live) / 488,968 B (local) | 409,948 B (live) / 396,481 B (local) | 305,766 B (local) | **253,391 B** |
| Desktop HTTP requests | 7 | 7 | 7 | 4 | **4** |
| Mobile game `firstParty` (excl. WebMSX) | — | — | unsplit (1,056,111 B total) | — | **274,006 B** |
| Median desktop `__msxReady` | 2,942 ms (local) | 1,530 ms (local) | 1,506 ms (live) | 1,366.7 ms (local) | **1,319.7 ms** |
| First contentful paint | 48 ms | 44 ms | — | — | **36 ms** |

Versus the `v0.3.0` live desktop baseline (`577,800 B`), cold desktop transfer fell
**56.1%** and first-party mobile game transfer (excluding external WebMSX, `638,145 B`
in the local 3-run sample) fell **52.6%**. Versus `main` (`411d97d`, `305,766 B`),
desktop transfer fell **17.1%** (`-52,375 B`). Versus `v0.4.0` live (`500,537 B`), local
gzip transfer fell **49.4%**; versus `v0.4.1` local (`396,481 B`), it fell **36.1%**.
On the built bundle (`index-DGsaFkAj.js`: `879,053 B` raw), `gzip -6` is `243,929 B`,
`brotli -4` is `243,431 B`, and `brotli -11` is `200,976 B`. Edge transfer is measured
separately after deployment because Cloudflare chooses the negotiated Brotli level.

What moved the bytes and startup:

- Narrowing `window.__msx.three` to `{ Vector3, Matrix4, Box3 }` and replacing `instanceof`
  checks in `Picker.ts` unlocked `three/src/Three.js` tree-shaking.
- Replacing `postprocessing` with direct Three.js WebGL2 passes (`AoPass`, `BloomPass`,
  `DepthOfFieldPass`, `SmaaPass`, `PostFX`) removed unused effects, blend modes, and
  base64 SMAA PNGs. Procedural `smaaTables.ts` is `2.80 kB` gzip (`SearchTex` exact
  match; `AreaTex` rows 0–95 max diff 1 LSB, rows 96–559 zeroed).
- Re-encoding `RectAreaLightTexturesLib.js` with a 10-bit planar-predicted zigzag ASCII
  codec cut it from `107,701 B` to `8,957 B` gzip (`7,471 B` br11; error `< 0.001`),
  beating PR #24's LEB128 codec (`12,716 B` gzip / `11,012 B` br11).
- Pruning unused `three/src/` modules (`WebXRManager`, `WebGLClipping`,
  `WebGLMorphtargets`, `WebGLCubeMaps`, `WebGLUniformsGroups`, `MeshDistanceMaterial`,
  `ArrayCamera`, `FrustumArray`, `ImageUtils`, `Loader`, `LoadingManager`), unused
  `ShaderLib`/`ShaderChunk` entries (keeping `aomap_*`, `sheen_*`, and `cube.glsl.js`),
  `Color._colorKeywords`, and `CurvePath`'s full `Curves` import kept the single initial
  JS chunk at `245.82 kB` gzip (Vite report).
- Bundling `src/ui/boot.css` into the single hashed CSS asset and removing `manualChunks`
  reduced cold desktop requests from 7 to 4; integrating `411d97d`'s 32-row yields,
  single-rAF `afterFirstPaint`, O(N) warmup visibility toggling, and 8 ms budget-checked
  `PostFX` yields trimmed median desktop `__msxReady` to `1,319.7 ms` (FCP `36 ms`).

Visual fidelity and frame pacing (1440×900 locked tier 0, 1,500 frames, local preview):

- Pre-merge 15-pose check at 1920×1080: hero screen mean `115.3` / p99 `202` (pixel-diff
  vs `v0.4.1`: mean RGB `1.13/255`, `0.01%` above 10, `0.00%` above 30). Post-merge
  subset (`hero`, `front`, `keyboard`): hero `115.3` / p99 `201`.
- Draw calls with frozen shadows dropped from `149` to **`146`** (`111` scene alone,
  `74` programs, `306,604` triangles).
- Powered-on frame intervals: pre-merge `mean 3.741 ms`, `p99 8.7 ms`, `max 10.4 ms`,
  `0` over 16.67 ms (load `8.64 → 5.07`); post-merge `mean 4.105 ms`, `p50 3.8 ms`,
  `p95 8.2 ms`, `p99 9.2 ms`, `1` over 16.67 ms (`max 97.1 ms`, load spiked
  `6.24 → 11.09`). CPU top entries are uniform/texture/draw calls with zero readbacks.

Limits: the 50% target relative to `v0.4.1` alone (`~205 KB` live desktop) depends on
edge Brotli compression and is not guaranteed in gzip; WebMSX remains external and
unmodified (`> 638 KB` compressed). Mobile viewports were emulated in Chrome.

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
