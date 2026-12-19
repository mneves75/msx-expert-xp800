# Startup and transfer experiments for 0.4.0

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
