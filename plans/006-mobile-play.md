# Plan 006 — Play a cartridge without losing the desk

Baseline 8b0a918, 2026-12-19. Priority P1. Medium implementation risk, high release risk.
Check drift with `git diff --stat 8b0a918..HEAD -- src tools scripts wrangler.jsonc`.
Use the existing pnpm and Playwright commands and a loopback server. Keep work in this checkout.

## Problem and product decisions

A visitor opening the replica on a phone should be able to inspect the desk, switch on,
start Super Cósmico, change direction while watching the CRT, restart and return to the desk.
Opening a panel, downloading WebMSX and seeing the title are three different events.
None proves the game responded. Inspect the actual frame after an input. No tracking.
A cartridge is a physical slot occupant. An emulator is the current display source.
A file selection is intent, never evidence that a cartridge loaded.

Start with the unmodified photos and scene, Pointer Events, both display sources, raw frame
pixels, browser focus, computed hit boxes, lockfile, response headers and deployed HTML.
A professional usability study would also time first useful input with first-time players,
record accidental exits and repeat on actual iOS and Android hardware. Automation cannot
measure that. Treat playability as a hypothesis and keep the physical controls available.

## Ordered work and rejection criteria

1. Reproduce the dependency audit and check the deployment path. Patch vulnerable tooling
   within compatible releases. Require a frozen install and clean moderate audit. Check that
   temporary staging exposure can work despite disabled routes in the checked-in config.
2. Break the real panel at 320 CSS pixels, landscape, desktop, enlarged type, with empty
   slots, long file names and invalid files. Check scroll reachability, inert elements,
   Escape, focus return and cancellation. Fix clipping or unreachable controls first.
3. Measure button positions through cold power, startup, note and slot changes. Observe
   shifts including recent input. Reserve only the space actual content requires.
4. Prove a touch-only route to the game with the CRT in view. Reuse the interaction
   subscription and the existing input path. Release held input on cancellation, exit,
   blur and disposal. No overlay on the tube, no surprise network before insertion.
5. Inspect entry, exit, interruption, rotation, hidden focus and reduced motion. Retain
   the calibrated CRT response. Then refine hierarchy, contrast and touch feedback in
   the existing industrial design. Compare full-screen renders with local originals.
6. Run cccc on the production path before adding regression coverage. Respect the >5
   cognitive threshold and regex exception. Prefer the highest existing browser seam.
   Check invalid cases as well as the happy path. Audit for redundant test coverage.
7. Check runtime ownership, render scheduling, performance budget, offline fallback,
   online game pixels, guards and live proof independently. Require pnpm verify:all,
   pnpm verify:online, pnpm test:release and a review of the release diff. A failed
   online run cannot be replaced with an offline pass.
8. Update documentation and version. Commit, push, integrate only the reviewed changes
   on current main. Stage using scripts/release.sh, compare version, SHA and asset bytes,
   then promote the staged commit. Verify tags, GitHub releases and production. Close
   staging routes and schedules after success. Never waive a failed gate.

## Long-term choices

Preserve a single input owner, executable proof against the public page and a reproducible
fallback when external hosting changes. Revisit if frame sampling stops distinguishing
a title from a running game, browser focus rules change, or play tests show accidental
activation. Reject a second emulator, new graphics dependencies, recreated commercial
games, analytics and new hosting services. Each would widen the failure surface without
answering whether the first turn works.
