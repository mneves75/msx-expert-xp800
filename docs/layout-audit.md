# Layout stability

Build with `pnpm build`, run `pnpm preview --host 127.0.0.1 --port 5195 --strictPort`, then run
`MSX_URL=http://127.0.0.1:5195 node tools/layout-audit.mjs`.
Use `MSX_BROWSER_CHANNEL=chrome` for installed Chrome. Set `CAPTURE` to an existing directory
plus a filename prefix to capture each viewport.

The app has one page, `/`. Each viewport gets a fresh Chromium context with cache disabled,
150 ms latency, 1.6 Mbps download and 750 kbps upload. The script records raw Layout Instability
entries including those following input, with source rectangles and the current action.
It also compares the layout coordinates of visible controls and readouts every animation frame.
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
