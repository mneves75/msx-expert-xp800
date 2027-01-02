# Playing the Expert on a phone

Reviewed 2026-12-19 against `8b0a918`. The target is a first successful turn with
the game's CRT visible. Visits, downloads, a lit monitor and a title screen all
fall short of that evidence. The app has no ads, no third-party trackers, and no cookies or local storage (production uses first-party cookieless analytics on /_glass for pageviews and Web Vitals: the server derives a daily-rotating visitor hash and 30-minute session bucket from IP and User-Agent without storing raw IPs, logs URL without query, path, page title, origin-only referrer, coarse country/region/city and device/browser/OS metadata, prunes event rows automatically after 90 days, exposes an in-page notice at [`/privacidade.html`](../public/privacidade.html), accepts early erasure requests by email at `contato@mvneves.dev` without a GitHub account, and documents early erasure and Time Travel restore handling in [SECURITY.md](../SECURITY.md)).

## What changed and how to challenge it

| Before | After | Evidence and rejection condition |
| --- | --- | --- |
| At 320 px with doubled root type the cartridge section overflowed by 44 px. | The actual panel width determines when fields stack. | Open both slots, tab to the last control and return. Reject horizontal scrolling, overlap or a trapped close button. |
| Warm-up moved the panel trigger 56 px. A read error moved power 35 px. | The trigger has a fixed status column. Percentage detail stays in the panel. Notices sit outside its flow. | At 390 px the trigger remained at x=238 and power at y=556 during the corresponding replay. Desktop power remained at y=517. |
| Steering depended on hardware or a drag over a small 3D object. | A direct play action uses the existing red cartridge. Touch arrows and Space feed the key bridge. | After a downward turn the probe must find the ship below row 12. A horizontal run alone cannot satisfy that check. |
| Rotating with the panel open kept the landscape close-up. | The camera owns the selected framing until the user moves it. | Open play at 844×390, open the panel, rotate to 390×844. Camera distance changed from 0.826 m to 2.044 m. Reset and rotate again. The camera must stay at the desk. |
| Two quick presses of the same cap could merge or arrive out of order. | A queue preserves stroke order. A held key stays down until its last owner releases it. | Cancel a Space touch and tap A, A, Enter between frames. The replay delivered just A, A, Enter. |
| A renderer exception left a ready but frozen scene. | Readiness drops immediately. A manual reload warns of memory loss. | Brief loss restored silently. A five-second interruption offered reload. A restored frame dismissed it. A forced rendering error offered reload immediately. |

## Reproduction

1. Install with `pnpm install --frozen-lockfile`. Run `pnpm verify:all` with the
   CDN blocked by the harness. Check keyboard, slot, fallback, context and error
   results. Repeat with `MSX_SOFTWARE_RENDERER=1` for the CI rendering path.
2. Run `pnpm verify:online`. The game probe launches the real cartridge via
   **Jogar Super Cósmico**. It samples WebMSX frame pixels to distinguish the
   title, walls, horizontal movement, a stopped field, touch restart, a turn
   and 3D joystick input. The test fails if the CDN cannot promote the display.
3. For layout, disable cache and use 150 ms latency, 200 kB/s download and
   90 kB/s upload. Observe `layout-shift` entries including recent input and
   compare button rectangles through power, an unreadable file and a long
   unbroken label. The isolated HUD replay at 390×844 and 1440×900 produced
   zero shift entries. This is a controlled fixture, not a field Core Web Vital.
4. On a compact screen try tap, drag down, outside click and Escape. Toggle
   reduced motion. The shot should follow the tube, while HUD transitions stop.
   Try a file over 2 MiB and a short file without an AB header. Neither should
   replace the active cartridge. A valid header cannot establish game compatibility.

## Evidence behind the choices

- The [hardware record](https://www.msx.org/wiki/Gradiente_Expert_XP-800) and
  [photographs](../reference/raw/CREDITS.md) anchor the physical layout. The
  virtual pad belongs to the interface. The model and calibrated lighting are unchanged.
- [W3C guidance on target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
  distinguishes size from spacing. We chose a 44 CSS pixel floor for game keys.
  [Dragging alternatives](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html)
  informed the tap route and explicit close control. Check keyboard containment
  and return against the [modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).
- [Layout shift measurement](https://web.dev/articles/cls) can omit shifts soon
  after input. Checking the target itself also catches motion during a tap.
  [Pointer cancellation](https://developer.mozilla.org/en-US/docs/Web/API/Element/pointercancel_event)
  is distinct from a completed tap. A canceled finger loses its pending stroke.
- [Emil Kowalski's sequence](https://aiforui.dev/polish) guided the five passes.
  [Matt Pocock's skills](https://github.com/mattpocock/skills) informed the
  behavior-first slices and separate standards and specification reviews.
  [cccc](https://github.com/moznion/cccc) measured cognitive complexity. New
  coverage targets the existing interaction, render-loop and game boundaries.
- The initial dependency audit included a [Vite development server advisory](https://github.com/advisories/GHSA-p4f5-76q4-ffq7).
  The shipped Worker serves static files. Keep the development server local.
  [Cloudflare routing](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
  explains why a private-by-default staging config needs a temporary proof URL.

## Limits and follow-up

An early exploratory touch run reached the title but missed the start. Since 0.7.0
a key stays down until the machine has read it, and the probe starts the game as
soon as the title shows. Do not queue a blind restart across the splash, which
could start a second game after death.

On 2026-12-23 the page ran in Mobile Safari, on an iPhone 17 simulator with iOS
27.3: the game by touch, both orientations, orbit and pinch, typing on the 3D keys,
a cartridge from the Files app with its sound, and leaving Safari and returning.
That found four faults Chrome's touch emulation hides. The panel did not scroll,
because iOS scrolls only a box that takes touches itself. The file picker greyed
out every cartridge. In landscape, iOS enlarged part of the panel's text, and the
strip it reserves at the bottom pushed the panel button against the red key.
Since 0.8.2 a second finger gives the gesture to the camera, including over the
glass or a key. The first finger may already have typed a key. The second must
never type one.

A simulator cannot settle thumb comfort, speed or sustained thermal performance.
Check a small phone and a tablet with
first-time players before making a usability claim. Watch whether a player can
turn before the first wall and recover after rotating. No frame-rate gain or
photographic equivalence is claimed. The overhead pose still hides the rear
panel behind the monitor in some views, and keyboard tones differ from the
flash photograph. Use the dedicated rear macro captures for connector detail.

If the external emulator changes availability, keep the offline route usable.
Revisit the input probe if a new BIOS changes title timing or a new raster
changes the wall signature. Keep the game evidence independent of WebMSX internals.
