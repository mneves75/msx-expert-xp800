# Regression properties

The inventory began with the Fixed entries through 0.3.0 and the 17 fix commits reachable from
`2f91c3e`. Later fixes added rows. The checks run in the existing `pnpm verify:all` harness. To isolate the
generated cases on a running Vite server, run `node tools/verify-keymap.mjs` and
`node tools/verify-textures.mjs`. The generators enumerate finite inputs in a stable order.
A failed assertion reports the input needed to replay it.

| Historical defect | Property and input domain |
| --- | --- |
| Aliases released too early, modifier stuck after power cycle | BASIC receives every pair of four-bit Shift/Control masks, including repeats. The typed letter reflects the final mask. Stopping from each mask clears every modifier. |
| Lost, reordered or cancelled taps, competing owners | All 27 three-event bursts of A, Enter and cancelled A fit between scans. Down edges preserve order, alternate with up edges per key and leave no holds. Either physical or virtual Space can release first. Suspension clears both. |
| Missing or invalid key mappings | Every modeled cap maps to a key of the MSX matrix, and online the real WebMSX takes each of them (I38). Ç and keypad equals, which no other MSX has, type what their caps show with and without Shift. |
| BASIC without a way back: a program that runs itself, a string that keeps doubling, a prompt glued to the output | After each of 20,000 random lines, joined from 27 pieces of BASIC, and after doubling a string 40 times, the prompt is on a line of its own. |
| Diverging key springs, CRT stuck below ready, detent keeping the scene awake | At 13 rates from 5 to 240 Hz, check every frame of press and release. The real keyboard matrix stays within the 2.6 mm stroke and settles. CRT warmth moves monotonically to exact endpoints. Insertion stays in range, fires one seating edge and rests at its depth. A knock wakes it without moving it. |
| Slow motion below 15 fps | At 4, 8, 15 and 60 Hz, the same simulated time brings the power lamp, joystick cable, CRT warm-up and afterglow, camera, joystick, keycap and BASIC screen to the same expected state, and the screen keeps no tick backlog. Left alone, the camera turns by itself after eight seconds, and stops when touched or told to. `Engine` passes on the full time of 250, 100 and 16 ms frames and cuts one 10 s stall to 0.25 s. |
| Repeated DPR scaling | Every ordered pair of five quality tiers at four starting pixel ratios preserves the original base. Invalid numeric locks leave the tier unchanged. I29 checks actual renderer resizes. |
| Wrong cached decals, changed texture bytes | Decals are no longer cached: each is drawn once, for the surface that shows it. Seven image hashes guard the bytes of the generated textures. |
| Stale ROMs or a second machine after a late download | 400 random histories of 30 steps mix power, slots, a visitor's file, reset, keys and a download that arrives late, fails or breaks in use. After each step the tube, the fake machine and its cartridges are what the visitor wants, and there was at most one download. The live emulator path remains a separate online check. |
| Joystick press/drag while suspended | Pressing button A or dragging the stick under `inputSuspended` leaves `joystickKeys` empty and emits no key events on resume. |
| Local ROM validation & stale reload | Empty, missing-`AB`, and >2 MB files are rejected; valid `AB` headers at `0`, `0x4000`, and `0x8000` are accepted. A file that replaces a seated one is one of the steps in the histories above. |
| Spring regimes, HingeFlap stall & catenary bounds | The two damping regimes the scene uses settle across 12/60/240 Hz; `HingeFlap` releases cleanly across 13 rates and stays bounded on a 5 s stalled frame; `catenary` keeps finite points and exact endpoints on low slack and reversed points. |
| AO blue-noise histogram uniformity | Every byte `0..255` appears exactly 64 times per channel in the `128×128×4` procedural N8AO texture. |

The matrices exposed two additional counterexamples. At 55 Hz a cap moved to
2.603708 mm before settling. The spring now stops at each physical limit and loses its
outward velocity. A keyboard code of `constructor` returned the Object function through
prototype lookup. Both the matrix and the printable characters are now looked up in a `Map`.

## Remaining evidence and limits

- The browser interaction suite exercises a held slot cover, cancelled gestures, keyboard
  ownership and shortcut focus, sticky sheet controls, notices, slot refusal, ROM size,
  shadow refresh, startup failure, WebGL restoration and fallback. These are selected
  scenarios. Layout and timing checks do not exhaust devices or event schedules.
- A new or rewritten check counts once a planted fault has made it fail. Code with a cognitive
  complexity of 5 or less in [cccc](https://github.com/moznion/cccc) has no test of its own,
  unless it holds a regular expression.
- Header and capture guard tests use malformed inputs. Release guard tests exercise
  environment selection, preview routing and decision validation. Dependency advisories
  require a current audit. CI deadlines require a software-rendered run.
- Game restart and real WebMSX reuse require `pnpm verify:online`. AO warm-up under
  contention and photographic contrast still need platform-specific measurements. Lighting
  requires the calibration tools and references.
- Two rare paths were checked by hand in Chrome on 2026-12-23. With one SMAA program made to
  fail, the page switched to FXAA. After a boot made to fail, the WebGL context was lost, the
  canvas gone and no frame left running.

These are bounded checks. A passing run does not establish a property for arbitrary
streams, all historical revisions, GPU drivers or browser implementations.
