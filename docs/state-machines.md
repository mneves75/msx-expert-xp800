# State transitions and verification scope

Six TLA+ models in [`formal/`](../formal) describe the states that several events can change
at once. [Everystate](https://github.com/mattzcarey/everystate) 0.4.14 visits every state each
one can reach. Models describe a design. The [checks of the code](#what-ties-the-models-to-the-code)
say how closely the code follows it.

## Which screen the tube shows

C-BIOS has no BASIC, so WebMSX has work only while the machine is on with a cartridge in.
The internal screen has the prompt, and stands in while WebMSX loads or after it fails.
[The pipeline](../src/emulator/index.ts) keeps one `Route`:

| Phase | Next | When |
| --- | --- | --- |
| `unloaded` | `loading` | The machine is on with a cartridge in, for the first time |
| `loading` | `live` or `asleep` | The download ends, and there is still work or not |
| `loading` | `failed` | The download fails. BASIC was already running and goes on undisturbed |
| `live` | `asleep` | The power goes off or the last cartridge comes out |
| `asleep` | `live` | There is work again |
| `live` | `failed` | A WebMSX operation throws. If powered, the internal screen takes over or keeps its existing program |

WebMSX makes one machine a page, so nothing leaves `failed` and there is no second download.
A sleeping machine keeps its cartridges.

Every event stores what the visitor wants and then calls the same `sync()`, which compares it
with the route. A download that ends calls it too, so what happened meanwhile needs no queue,
cancellation or generation number. An earlier version had all three, and its bugs were in the
orders nobody had tried.

## What the desk tells the pipeline

[The coordinator](../src/interaction/Interactions.ts) moves the switch, the slots and the
visitor's file. A slot goes `vazio` → `entrando` → `inserido` → `saindo` → `vazio`, and only
`inserido` counts as a cartridge. The emulator's code arrives with the first power-on, is told
everything on arrival, and then each change as it happens. If it does not arrive, the next
power-on asks again.

## A lost graphics context

[The engine](../src/core/Engine.ts) goes `idle` → `running-warming` → `ready`. The context can
be lost in any of them, also during the boot. It comes back to where the boot was, and only a
new frame on screen ends the interruption. Until then the machine takes no keys, and after five
seconds the page offers to reload. A frame that fails offers at once. A boot that fails shows
its own message, and withdraws the offer.

## The models

`pnpm verify:formal` and `pnpm verify:all` check all six, and fail without `everystate`. Only
CI, which has none, goes on without them. TLC reads the same files:
`java -cp "$TLA2TOOLS" tlc2.TLC -workers 1 formal/ScreenRoute.tla`.

| Model | States generated / distinct | Invariants |
| --- | ---: | --- |
| `ScreenRoute` | 7,129 / 1,074 | `RunsExactlyWithWork`, `HoldsTheSlots`, `OneScreen`, `NothingBeforeTheDownload`, `OneDownload` |
| `InteractionLifecycle` | 2,929 / 558 | `ScreenKnows`, `OneSlotEach`, `EmptyHoldsNothing` |
| `EngineLifecycle` | 51 / 19 | `StartIsKept`, `ReadyIsClean`, `LossEndsInAnOffer`, `FatalOffers`, `FailedBootIsQuiet` |
| `InputOwnership` | 34 / 9 | `SuspendedClearsAll`, `SentMatchesOwners` |
| `HudState` | 41 / 11 | `NoStuckTouchWhenHidden`, `DesktopNoSheet`, `HiddenChromeInert`, `OpenSheetNotInert`, `ClosedMobileInert`, `FocusNotInInertPanel` |
| `AdaptiveQuality` | 132 / 22 | `TypeOK`, `AoOffAtTier2Plus`, `AoWaitsForItsPrograms`, `BaseMatchesHighTier`, `ScaleMatchesTier` |

Each invariant was seen to fail with a fault planted in its model.

## What ties the models to the code

- [`tools/state-check.mjs`](../tools/state-check.mjs) plays 400 random histories of 30 steps on
  the real pipeline, over a fake WebMSX that can take long, fail to download or break in use.
  After each step it checks what `ScreenRoute` proves. It fails if a history never reaches a
  phase, and it caught 13 of 13 faults planted in the pipeline. While being written it found
  that a reset with the machine off started BASIC.
- [`tools/properties.mjs`](../tools/properties.mjs) covers key ownership, the quality steps and
  the clocks at 4 to 240 frames a second. Both screens have to type every burst of quick taps,
  also with a WebMSX that runs fewer frames than the page.
- [`tools/verify-interactions2.mjs`](../tools/verify-interactions2.mjs) drives the production
  build. `pnpm verify:online` repeats it with the real WebMSX.

These are samples of the code, not a proof that it refines the models. The models leave out
time, the bytes of a ROM, and whether the network ever answers.

## Other states

These have no model. The last column says what must hold.

| Owner | States | Rule |
| --- | --- | --- |
| Boot (`main.ts`) | opening view → building and linking → first frame → ready | A module that fails to build stops the boot. Only a presented frame commits the visitor's power choice |
| Frame loop | wanted → presented → settled | A settled scene presents nothing. Render-coupled work runs only with a frame |
| `CameraRig` and `Picker` | hover → press → orbit, pan, pinch or a part's own drag → release or cancel | A part that is dragged does not also orbit. A second finger lets go of the part and gives both to the camera. A cancelled press is not a click |
| Slot cover | free, driven or blocked | A seated cartridge holds it open. The reset fires at the bottom of a push |
| Keys and cables | held → released, moving → at rest | A suspended machine holds no key |
| `WebMsxBridge` | awake ↔ asleep | It never wakes by itself. Asleep it holds no key |
| Internal screen | off → splash → BASIC ↔ demo | Off or reset clears the program. Every line ends in a new `Ok` |
| Tube | cold → warming → lit → cooling | Its texture stays the same for life. Cold and off, it draws nothing |
| Super Cósmico | title → play → crash → play | `tools/probe-game.mjs` reads it from the pixels of WebMSX |
| Panel and touch pad | closed ↔ open, hidden ↔ shown | Hiding either releases its keys and gives the focus back |
| Visitor's ROM | refused, or in the black cartridge | It stays in the browser's memory |
