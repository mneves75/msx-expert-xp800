# State transitions and verification scope

## Cartridge routing

The production screen requires a cartridge to start WebMSX. The discriminated
`Route` in [the router](../src/emulator/index.ts) owns the bridge. Power is
independent because switching off retains an already mounted machine.

| State | Event and destination | Resource rule |
| --- | --- | --- |
| procedural | Powered with a cartridge → loading unless forced offline | May retain a stopped room after ejection |
| loading | Finish all queued changes → webmsx | Only this candidate can publish the screen |
| loading, signal aborted | Power off or last ejection → cancelling → procedural | Let the pending operation settle before a new attempt |
| webmsx | Last ejection → procedural | Stop the room, restore the internal slots and BASIC |
| loading or webmsx | Startup or runtime failure → failed | Dispose the bridge and keep the internal screen |
| any | Dispose → disposed | Stop, release, refuse subsequent starts |

Cancelling is the aborted signal of a loading attempt. The first usable screen
resolves readiness once. Expiring the grace timer can expose the procedural
screen while loading continues. Source availability and power do not require
a second copy of the active screen reference.

### Why reconciliation happens before publication

1. A starts loading. Insert B and eject A while A is pending. A single pass
   over the slots published both cartridges. Each change now queues its slot.
2. B arrives after A resolves but before the promotion continuation. Queuing
   B after awaiting procedural insertion missed it. Queue it synchronously.
3. A reaches the room just before power off. Restart, eject A and insert B.
   The dormant room retained A. Requeue occupied slots on cancellation so
   waking the room also reconciles ejections that happened while asleep.

Delete a slot from the set **before** awaiting its ROM. A later change to
the same slot adds it back. Iteration visits these additions before finishing.
The room is eligible for publication only after draining the set.

## Reproduce

From the repository root, run either checker against the same model and
configuration. TLC needs the official tools JAR on the specified path.

```sh
everystate formal/ScreenRoute.tla
java -cp "$TLA2TOOLS" tlc2.TLC -workers 1 formal/ScreenRoute.tla
```

[Everystate](https://github.com/mattzcarey/everystate) 0.4.13 and
[TLC](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) 1.8.0 explored
1,318 generated states, 301 distinct, depth 16, zero queued. The four
[safety invariants](../formal/ScreenRoute.tla) require matching nonempty
slots at publication, work and power for an uncancelled load, released
candidate state after failure or disposal, and power off after disposal.
Removing the requeue on power cancellation (leaving `pending` unchanged
in `Switch`) gave a 15-state counterexample to `PublishedMatches`.
The restart case above reproduces that result in the browser.

Run `pnpm verify:all` or, with Vite running, `node tools/verify-keymap.mjs`.
[The regression check](../tools/state-check.mjs) holds the bridge's ROM
promise, exercises seven schedules for each initial slot and asserts the
resulting source and published ROM IDs. `pnpm verify:online` separately
checks the real external emulator.

The model covers two slots and successful supported ROMs abstracted to
occupancy. It allows arbitrary order when choosing a pending slot and models
active bridge edits atomically. It excludes byte contents, provider errors
during active edits, display timing, the ungated configuration, and network
liveness. The finite search is a safety check of this abstraction. The browser
checks sample the implementation and do not establish full refinement.

## Verified models (0.5.0)

Run `pnpm verify:formal` (`node tools/state-check.mjs --models`) or `node --test tools/guards.test.mjs` to check every `formal/*.tla` specification with `everystate` 0.4.13 (the guard test skips only when the `everystate` binary is absent on the host). Each model also passed a negative-control mutation confirming its invariant detects the injected bug.

| Model | States generated / distinct | Invariants verified | Code fix uncovered |
| --- | ---: | --- | --- |
| `ScreenRoute.tla` | 1,318 / 301 | `PublishedMatches`, `CandidateHasWork`, `Released`, `TerminalOff` | Queue pending slots across async promotion and power cancellation |
| `EngineLifecycle.tla` | 28 / 10 | `TypeOK`, `SingleRecoveryCallback`, `ReadyImpliesClean`, `TerminalClean`, `NoStaleRecoveryWhenDisposed` | Guard `onContextLost`/`onContextRestored` against `disposed`/`renderFailed`/`!contextLost`; deduplicate recovery `onReady` via `recoveryArmed`; expose `engine.lifecycle` |
| `InteractionLifecycle.tla` | 738 / 199 | `AppliedRequiresSeated`, `AppliedRequiresReady`, `EmptyClearsRom`, `OffClearsApplied` | Route `loadLocalRom` reload on seated `preto-generico` through generation-checked `applyCartridge` |
| `InputOwnership.tla` | 34 / 9 | `SuspendedClearsAll`, `SentMatchesOwners` | Guard joystick button A press/release and `syncJoystickKeys` against `inputSuspended` |
| `HudState.tla` | 41 / 11 | `NoStuckTouchWhenHidden`, `DesktopNoSheet`, `HiddenChromeInert`, `OpenSheetNotInert`, `ClosedMobileInert` | Confirmed sheet/chrome/focus/pad transitions |
| `AdaptiveQuality.tla` | 208 / 32 | `TypeOK`, `AoOffAtTier2Plus`, `BaseMatchesHighTier`, `ScaleMatchesTier` | Confirmed monotonic tier/DPR cap and deferred AO gating |

## Other runtime state boundaries

This is a manual inventory of observable transitions. Everystate checks
the specified model. The remaining rows describe code contracts outside that
proof, including existing typed states and independent flags.

| Owner | States and transitions | Invariant or check |
| --- | --- | --- |
| main / Engine | prepare → warm up → ready → interrupted or disposed | A lost context or failed render interrupts presentation |
| Engine modules | registering → attached → disposed, or registration fails | A module owns its resources, teardown runs in reverse order |
| Frame scheduler | requested → presenting → settled → requested on invalidation | Render-coupled work runs only on presented frames |
| AdaptiveQuality | sampling → tier 0…4 → cooldown, with lock and disposal | Count fresh presentations only, set resolution caps from the effective ratio |
| CameraRig / Picker | hover → capture → orbit, pan, gesture or target drag → release or cancel | A captured control must not also orbit |
| Interactions power | off → booting → running → stopped or discarded | Generation and abort checks reject stale continuations |
| Slot rig / flap | vazio → entrando → inserido → saindo → vazio, flap free, driven or blocked | Only one slot can own a physical cartridge |
| Key travel / cables | released → held → released, awake → settled | Held controls must release on suspension |
| WebMsxBridge | cold → mounting → powered ↔ stopped → disposed | Mounted room reused, outstanding key releases cleared on stop |
| ProceduralScreen | off → splash → basic ↔ attract, reset → splash | Input follows mode, modifiers clear on stop |
| CRT / PostFX | cold → warming → lit → cooling, dirty → processed | Keep output texture identity stable across source changes |
| Super Cósmico | init → main tick → move or eat → game over → restart | WebMSX pixel checks cover movement, collision and restart |
| HUD / touch | sheet closed ↔ open, pad hidden ↔ visible, pointer idle ↔ held | Restore focus and release controls when hidden |
| Local ROM | selected → rejected or installed → replaced or released | Bytes remain in browser memory |
