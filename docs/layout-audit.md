# Layout stability

Build with `pnpm build`, run `pnpm preview --host 127.0.0.1 --port 5195 --strictPort`, then run
`MSX_URL=http://127.0.0.1:5195 node tools/layout-audit.mjs`.
Use `MSX_BROWSER_CHANNEL=chrome` for installed Chrome. Set `CAPTURE` to an existing directory
plus a filename prefix to capture each viewport.

The app has one page, `/`. Each viewport gets a fresh Chromium context with cache disabled,
150 ms latency, 1.6 Mbps download and 750 kbps upload. The script records raw Layout Instability
entries including those following input, with source rectangles and the current action.
It also compares the layout coordinates of visible HUD buttons, selectors, readouts and lamps
every animation frame. The native startup checkbox is outside the HUD. It contributes to
the page-wide shift measurement and has a separate functional check in the machine job.
Coordinates are relative to the offset parent, so intentional transforms and scrolling the sheet
are excluded. Any entry or changed control geometry fails the run.

| Viewport | Action | Earlier notice movement | Raw shift score | After |
| --- | --- | ---: | ---: | ---: |
| 1440 × 900 | Replace invalid-ROM error with a 100-character notice | 121.72 px left | 0.002296 | 0 |
| 390 × 844 | Close panel with a notice still visible | 675.63 px down | 0.154945 | 0 |
| 320 × 640 | Close panel with a notice still visible | 454.83 px down | 0.212784 | 0 |

The mobile baseline used the power cycle, long notice and Escape. The expanded audit added
the wireframe button and keyboard shortcut, insertion and ejection with power off, empty file
rejection and replacing that error. This exposed the desktop issue. All three shifts occurred
within the recent-input window and did not count toward CLS. The page already reserves space
for the panel switch and uses tabular readouts, a fixed boot veil and system fonts.

The mobile notice now keeps one anchor above the sheet and game controls. Long messages can
scroll within that space. Desktop notices reserve a consistent width, so text changes do not
move the left edge. The HUD uses UI SDK shortcut formatting and ARIA metadata on native buttons.
Boolean attributes toggle only when the requested state changes.

These are local Chrome results with emulated mobile viewports. They do not cover native file
pickers, physical phones, live game timing or a real mobile network.

On 2026-12-28 the local production preview with the new opening view again
recorded zero shifts and zero control moves at all three widths in Chrome.

## 0.5.0 full interactive flow audit

In 0.5.0, `tools/layout-audit.mjs` exercised these flows at `1440×900`, `390×844`, and `320×640` with cache disabled and slow network (`150 ms` RTT, `1.6 Mbps` down, `750 kbps` up): initial load/boot veil hide, mobile sheet open & scroll, power on/off with warm-up `%` ticks (`tabular-nums`), reset button, wireframe / X-ray / auto-rotate / reset view, Slot A and Slot B insert/eject, invalid ROM alert, 100-character notice, mobile close + focus return, mobile "Jogar Super Cósmico", and `Alt+H` chrome toggle.

Result: **0 layout shifts and 0 control moves** across all 3 widths and all phases. Additional CSS hardening in 0.5.0: `contain: layout style` on `.hud__group` and `.hud__toast`, `clip-path: inset(50%)` (dropping deprecated `clip:`), `text-wrap: balance`/`pretty`, `overscroll-behavior: contain` on `#graphics-recovery:modal` and `::backdrop`, `forced-colors` focus outlines, and `user-select: none` on `canvas`.
