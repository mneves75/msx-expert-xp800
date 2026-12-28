# Regression inventory through 0.8.4

The baseline is `b3ecd69`. It has 83 reachable commits, including 22 subjects
starting with `fix`. The [changelog](../CHANGELOG.md) also records fixes in
feature and refactor commits. Count each of its 79 released **Fixed** bullets
once, including the betas. The numbers below follow the order of those bullets
from 0.8.4 back to 0.1.0. They stay tied to that revision.

**73 of 79 entries (92.4%)** have a CI check for at least one reported failure.
This measures traceability. Compound entries can have untested parts. It does
not establish how many old revisions would have failed or predict future catch
rates. For example, a synthetic audio gesture exercises the forwarding path.
Only Safari can show whether it actually unlocks a particular audio device.

## How to read the checks

- I-numbers are browser assertions in `tools/verify-interactions2.mjs` against
  the built app. CI runs both offline groups. Run `pnpm verify:online` separately
  for real WebMSX, the live keyboard and game restart.
- **Properties** and **routes** are generated inputs against the source modules.
  **Maps** checks dimensions, bytes, temporary storage and contact footprints. See
  [input domains](properties.md). All three run in the machine job.
- **Guards** checks built assets, deployment settings, headers and malformed
  inputs. **Release** is `pnpm test:release` against isolated repositories and
  simulated deployment commands. **Gap** means no direct CI assertion.

| Release | Entries and observed behavior | Checks |
| --- | --- | --- |
| 0.8.4 | 1. Mirror catches the final camera pose | I40 |
| 0.8.3 | 2. Blur follows the closest support | **Gap**. Check the back and keyboard photographs. Footprint tests alone miss an incorrect shader. |
| 0.8.2 | 3–4. A pinch releases a key, keeps zooming after a third touch and does not type | I39, I39b |
| 0.8.1 | 5. Quality on faster displays. 6. Missing assets get no immutable cache header | Properties, guards |
| 0.8.1 | 7. A refused replacement leaves an empty port. 8. Late arrival preserves BASIC | Properties, routes |
| 0.8.1 | 9–11. Command releases held keys, offline feedback advises reload, repeated panel shortcut restores focus | I44, I19, I35, I45 |
| 0.8.1 | 12–13. Lost context before publication, profile change during AO linking | I47, properties |
| 0.8.0 | 14–15. Cords excluded from rotated shadows, ring opens downward | Maps, I48 |
| 0.7.0 | 16–17. Scanned tap bursts, emulator focus theft | Properties |
| 0.7.0 | 18–21. Scroll targets, binary file types, immediate backdrop hit, landscape text sizing | I11a, I43, I11g, I46 |
| 0.7.0 | 22–25. Audio gesture forwarding, disguised archives, stale file reads, control gaps and full signal height | Properties, I19, I46 |
| 0.7.0 | 26–27. Lettering stays above POWER, recursive BASIC returns to the prompt | I48, properties |
| 0.7.0 | 28. Photo download address | **Gap**. A remote wiki change needs a live retrieval. |
| 0.7.0 | 29. Animation integrates the full frame down to 4 Hz | Properties |
| 0.6.0 | 30. Restore render target and dispose intermediate asynchronous SMAA resources | **Gap**. This implementation was removed. |
| 0.5.0 | 31–33. Repeated loss, joystick suspension, replacement in a seated slot | Properties, routes |
| 0.5.0 | 34. Old shader packer lost template boundaries | **Gap**. That packer is gone. I36 and I37 protect different build behavior. |
| 0.4.1 | 35. BASIC drives the light without GPU readback | I3f |
| 0.4.0 | 36–38. Late cartridge changes, cap travel, prototype keys, notice position | Routes, properties, I26b |
| 0.3.0 | 39–40. Tap order, stable controls during power and error changes, reduced motion | I6a, properties, I46 |
| 0.3.0 | 41–43. Staging proof route, top-level Worker, target-specific approval | Release, guards |
| 0.3.0 | 44. Startup deadlines | **Gap**. CI exercises slow graphics but a fast runner can pass with an incorrectly shortened timeout. |
| 0.2.3 | 45–48. Emulator failure, accessible status, typing after a click, long notices | I24, I27, I25, I25b, I26, I26b |
| 0.2.3 | 49–50. Moving contact shadows, effective pixel ratio | I28, I29 |
| 0.2.3 | 51. Retained height fields | Maps. Full-size intermediate float arrays must be collectible while the finished maps remain live. |
| 0.2.3 | 52–53. Startup alert contrast and single live context | I31, I32 |
| 0.2.2 | 54–57. Insertion during exit, offline ROM choice, modifiers, dormant room | I16, routes, properties |
| 0.2.2 | 58–61. Environment recovery, persistent size refusal, safe insets, AO deadline | I22, I20, I46, properties |
| 0.2.1 | 62. Key light and exposure calibration inputs | I49. Output contrast still needs calibration. |
| 0.2.1 | 63. Contaminated photo crops | **Gap**. Inspect the calibration crops against their source photographs. |
| 0.2.0 | 64–68. Cartridge rest and refusal, visible instance bounds, trapped Tab, reset detent | I12b, I12, maps, I11e, I5 |
| 0.2.0 beta7 and beta6 | 69–70. Sticky close target, drag and tap dismissal | I11a, I11c, I11d |
| 0.2.0 beta3 | 71–73. Key repeats, rocker shadow refresh, false capture success | I6, I44, properties, guards |
| 0.2.0 beta1 | 74–75. SMAA failure uses FXAA, CRT reaches both endpoints | Properties, I3e, I3d |
| 0.1.0 | 76–79. Springs, resumed cartridges, ROM validation, input ownership, phosphor decay | Properties, routes, I17 |

The fix commits also include dependency advisories and shortcut discoverability
outside those bullets. CI runs `pnpm audit --audit-level moderate` and I34.
For new bugs, reproduce the failure at the narrowest boundary above and show
that removing the fix turns that check red. Keep the original baseline stable.

## Discrimination trial

On 2026-12-28 a local Vite transform changed one behavior at a time before
the browser imported the module. Every run used a fresh page. The unmodified
controls passed. Eleven of the first twelve changes failed the intended
assertion. Removing the early return from the frame loop during context loss
survived because the test observed only lifecycle flags. The new check advances
the clock by 100 ms and verifies that no scene time elapsed.

The second run detected all 13 changes, counting the additional duplicate
loss case. To repeat, apply one change in a disposable local test session,
restart the development server and run `node tools/verify-keymap.mjs`.
Require the named behavior to fail. An import error is inconclusive.

| Deliberate change | Expected failure |
| --- | --- |
| Send 192 lines without the border | BASIC signal height |
| Enable URL overrides, allow focus, or omit touch-end forwarding | Three separate bridge checks |
| Keep the previous cartridge after a refusal or shorten the key hold to one frame | Port contents or tap sequence |
| Continue ticks during loss or report a loss twice | Elapsed scene time or interruption count |
| Leave the shadow frozen while the CRT switch moves | Rocker shadow |
| Double the idle deadline or reuse high-quality AO after a profile change | AO timeout or low-profile link |
| Remove the healthy mean condition | Quality on a capped display |
| Ignore the new local cartridge bytes | Expected slot contents from an independent map |

A further 15 isolated changes all failed a behavioral check. Fourteen
matched the predicted assertion. Dropping the sleeping emulator on eject
failed the rule for a live cartridge before the download count was checked.
The extra cases covered power-off modifiers, suspended joystick input,
archives and missing signatures, key travel, a 1/15 s time clamp, spurious
restoration, fixed-rate afterglow, SMAA failure in the second profile, CRT
endpoints and five cartridge transitions.

Two focused replays separated those rules. Removing the sleeping room
again failed the live-cartridge assertion. Opening the bridge twice failed
the download count. The unmodified pipeline passed all 12,000 steps.

An offline run against the production build also changed the page temporarily
between probes. The twelve checks below failed and the other 46 passed.
The browser reported no unexpected console errors.

| Temporary fault | Checks that rejected it |
| --- | --- |
| Suppress the last mirror update, set exposure to 1 and hold a second WebGL context | I40, I49, I32 |
| Disable pointer hits on the backdrop, panel and close button, and accept only the ROM extension | I11g, I11a, I11c, I43 |
| Move the toast, prevent wrapping, remove safe padding and let the landscape controls overlap | I26b, I46 |
| Make the announcer inert, lower the error contrast and ignore input suspension during context loss | I27, I31, I47 |

These are 12 failed assertions in one combined trial. Some share a cause.
For example, the disabled backdrop fails both the immediate hit and dismissal.
The unmodified offline Chrome run at `5b6cf2b` passed all 58 assertions.

Holding four intermediate plastic fields in a cache kept 16 MiB reachable
without changing any of the eight hashes. The original check passed. The
new check reported four retained fields in that trial and none with the
cache removed. It uses weak references to the observed arrays because a
heap query by prototype missed even a deliberately retained control array.

A separate browser trial inverted the rear ring and extended the fascia ink
into the POWER strip. Both measurements crossed their I48 limits. A text-only
opening failed the [page budget](performance.md#opening-view). These trials
test specific defects and are separate from the historical count above.
