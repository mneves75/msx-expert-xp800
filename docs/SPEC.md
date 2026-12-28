# Gradiente Expert XP-800 — Master Reconstruction Spec

Single source of truth. Do not invent dimensions, colors, or labels not documented here
or visible in `reference/raw/`.

## 0. Subject

**Gradiente Expert XP-800**, Brazil, launched 1 December 1985. MSX1 machine, an
unauthorized redraw of the National CF-3000 (bigger case, redrawn boards, non-standard
connectors). Two physical pieces:

1. **Main unit** ("CONSOLE MOD. C-1") — styled like a hi-fi stereo component.
2. **Detached keyboard** ("PERSONAL KEYBOARD") — 89 keys, mechanical, numeric keypad.

Hardware: Z80A @ 3.58 MHz · TMS9918 VDP · 64 KB RAM · 16 KB VRAM · 32 KB ROM · AY-3-8910.

`reference/raw/CREDITS.md` records each photograph's author, source, license, and local
fetch command. Only CC BY 3.0 files are committed; every derived value is recorded below.
- `CF3000_and_XP800.jpg` — XP-800 on the right, next to its National CF-3000 donor. Top + front. *(fetch)*
- `Gradiente_expert_XP-800_back.jpg` — full back panel, all ports, all silkscreen.
- `Gradiente_expert_XP-800_keyboard_correct.jpg` — top-down keyboard, full legend detail. *(fetch)*
- `Gradiente_Logo_Detail.jpg` — the `⊚gradiente` badge. *(fetch)*
- `Expert_Box.jpg`, `Expert_Extras.jpg` — packaging and peripherals.
- `Xp800easter.png` — the ROM easter egg screen (544×480). *(fetch)*

## 1. Units and scene scale

Scene units are **meters**: 1 unit = 1 m. The main unit is ~0.40 m wide. Coordinates are
Y-up and right-handed; the desk center is the origin and its surface is `y = 0`.

## 2. Main unit — geometry

Low, wide, flat slab with a stepped two-tone split. Proportions from `CF3000_and_XP800.jpg`.

| Part | Dimensions (m) | Notes |
|---|---|---|
| Body overall | 0.400 W × 0.092 H × 0.305 D | wide flat slab |
| Upper shell | 0.400 W × 0.031 H × 0.305 D | graphite, near-flat top *(31 mm shell + 61 mm fascia = the measured 92 mm overall; the former 58/34 mm rows were effectively transposed. Recalibrated from `reference/raw/CF3000_and_XP800.jpg`.)* |
| Front fascia band | 0.400 W × 0.061 H | darker, recessed 3 mm from upper shell *(same front-elevation measurement; the dark band occupies ~68 % of the 92 mm height)* |
| Feet | 4 × ⌀0.018 × 0.006 H | soft black rubber, inset 0.025 from corners |

The top is **flat**, not wedged, with a ~1.5° rear rise. Outer vertical edges use a
**5.5 mm fillet** *(~14–16 px across a ~1,050 px / 400 mm front elevation in
`reference/raw/CF3000_and_XP800.jpg`, or ~5–6 mm; recalibrated 2026-07-31)*; the fascia lip
uses **1 mm**. Preserve the upper-shell overhang and its thin contact-shadow line.

### 2.1 Front fascia layout (left → right)

1. **Button cluster** — 10 dark gray landscape buttons (`#4A4844`) in a 2×5 grid, far left,
   4.5 × 2.5 mm each, on 5.6 mm horizontal / 6.8 mm vertical pitch, very low profile
   (0.8 mm proud). *(Traced in `reference/raw/CF3000_and_XP800.jpg`; the former 2×3
   cluster of square buttons contradicted the photograph. The buttons were a light
   `#8A877F` until 2026-12-24, and are only a little lighter than the fascia there.)*
2. **`⊚gradiente`** badge + `PERSONAL COMPUTER` in small caps, white silkscreen.
3. **`POWER`** legend on a glossy recessed strip, with a pin-head indicator at the
   strip's right end, nearly invisible when off. *(Position verified in
   `reference/raw/CF3000_and_XP800.jpg`; it is not below the legend.)*
4. **Cartridge slot A** — recessed bay with a hinged dust cover. Cover face carries a
   **label strip**, blue on A and teal on B, reading `CARTRIDGE`, the `MSX` wordmark centered, and a boxed
   **`A`** at the right end.
5. **Cartridge slot B** — identical, boxed **`B`**.

Slot covers are spring-loaded flaps that push inward. **Pushing either cover in performs
the soft reset** — the machine has no reset key. This must be the actual reset interaction.

### 2.2 Back panel

Flat recessed plate, lighter gray than the shell, dense white silkscreen with
rounded-rectangle group outlines. Left → right:

- Vent slot bank — two stacked left banks, 42 slots above and 28 below *(counted in
  `reference/raw/Gradiente_expert_XP-800_back.jpg`; the right bank has 19)*
- `SPEAKER LEVEL` — small splined brass shaft inside a printed white ring that opens at the
  bottom, between the `−` and `+` legends
- `AUDIO` — white RCA jack
- `VIDEO MONOC` — yellow RCA jack
- `DATA CORDER` — 8-pin DIN
- `RGB` — 8-pin DIN
- `GND` — brass thumbscrew post
- `BUS EXPANSION` — wide edge-connector slot, with warning silkscreen:
  `ATENÇÃO  CONECTE APENAS A EQUIPAMENTOS GRADIENTE. / CONSULTE O MANUAL DE INSTRUÇÕES.`
- `⊚gradiente` / `CONSOLE MOD.` / `C-1` and
  `INDÚSTRIA BRASILEIRA / PRODUZIDO NA ZONA FRANCA DE MANAUS`
- `KEYBOARD INPUT` — 13-pin DIN, two screw posts
- Circular `FINAL INSPECTION` sticker
- `PARALLEL PRINTER` — 25-pin ribbon connector
- `FUSE` — table: `120V | 1A`, `240V | 0.5A`, plus fuse holder
- `SWITCHED OUTLET` — two AC sockets, `MAX. 100W`
- `AC INPUT` — `120V` / `240V` slider selector
- Molded AC cord exiting bottom-right
- Vent slot bank (right)
- An aged amber/orange service sticker, bottom-center — include it, it sells the realism

## 3. Keyboard — geometry

| Part | Dimensions (m) | Notes |
|---|---|---|
| Overall | 0.435 W × 0.030 H × 0.175 D | thin slab, slight forward wedge |
| Outer shell | warm silver-gray | |
| Inset panel | matte black, recessed 3 mm | holds the key field |

The black inset panel has a signature **angled notch** between the function and STOP
groups: a diagonal chamfer, not a straight step.

### 3.1 Key field

Brazilian ABNT-adjacent, post-recall v1.1 layout (nine keys differ from the GPC-1). The
`Ç` key is essential.

Row structure, main block:
- `ESC 1 2 3 4 5 6 7 8 9 0 − = \ BS`
- `TAB Q W E R T Y U I O P [ ] ⏎` (enter is tall, spans two rows, with a lower step at its upper left)
- `CONTROL A S D F G H J K L Ç ; ' ⏎`
- `SHIFT Z X C V B N M , . / ~ SHIFT`
- `CAPS LOCK | L GRA | ⎵ spacebar | R GRA`

Upper strip: `F1/F6  F2/F7  F3/F8  F4/F9  F5/F10` (gray, in the black recess), then
`STOP  HOME/CLS  SELECT  INSERT  DELETE`, then an `IN USE` indicator strip with a small LED.

Right block: numeric keypad `7 8 9 /` `4 5 6 *` `1 2 3 −` `0 . = +`, and below it the
**cursor cluster**: four blue keys in a chevron/diamond arrangement inside a black bezel.

### 3.2 Keycap colors — the accent palette

This machine's color identity comes from five accents against graphite and silver:

| Element | Color | Hex (linear-corrected sRGB) |
|---|---|---|
| Main keycaps | mid warm gray | `#696760` *(formerly `#B8B5AC`, which rendered at rgb(205,201,189) with unreadable legends. In `Gradiente_expert_XP-800_keyboard_correct.jpg` the clean faces of G, H and J measure rgb(122–138,125–141,109–124); J, K and L now render at rgb(124–131,119–126,105–113), 1.13–1.19× the shell against 1.11× in the photograph. Recalibrated 2026-12-24.)* |
| Modifier keys, Enter | dark gray | `#4B4C48` *(formerly `#8A887F`; same measurement. Enter is as dark as the modifiers in both photographs, and the space bar is not.)* |
| **STOP** | **red** | `#C4342A` |
| **L GRA / R GRA** | **aged green** | `#5A9E5C`, multiplied in linear space by `[0.22, 0.16, 0.14]` and varied ±6 % per key *(target rgb(62,93,56) in `Gradiente_expert_XP-800_keyboard_correct.jpg`)* |
| **Cursor keys** | **teal blue** | `#3E7FA8`, multiplied in linear space by `[0.2, 0.2, 0.14]` *(rgb(70,119,126) under flash and rgb(30,45,58) without it; renders at rgb(36,73,83))* |
| **MSX badge** | **red box, white type** | `#7A2210` *(input compensation: direct `#CC2229` returns pink through AgX; the darker input returns the orange-red of the reference. `#6F1215` until 2026-12-24.)* |
| Keyboard shell | metallic gray paint | `#706E67`, metalness **0.45**, modulated by a deterministic 0.88–1.00 grime map *(formerly `#8D8981` and non-metallic, which rendered at rgb(175,167,157). The photographs measure rgb(93,93,92) and rgb(132,136,130), show a speckled paint, and put the key tops at the brightness of the shell, not above it.)* |
| Black inset panel | matte near-black | `#141414` *(formerly `#232323`; at 15% albedo the panel rendered gray under the softbox and made the keycaps appear to float. Real black ABS reflects 4–6%. Recalibrated 2026-07-28 from `shots/probe/sem-capas-topo.png`.)* |
| Main unit shell | warm brown graphite | `#433630` *(formerly `#4A3B33`, resampled in `reference/raw/CF3000_and_XP800.jpg` at rgb(42.8,33.5,30.0), then white-balanced against the tile to rgb(42.8,34.9,33.4). Darkened 2026-12-24 with the keyboard: `tune-case` gives a console/keyboard ratio of 0.516/0.424/0.397, inside the photograph's range.)* |
| Front fascia | near-black graphite | `#232120` *(formerly `#2E2C29`; resampled from the same photograph to preserve the light-shell/dark-panel separation)* |

Badges: `⊚gradiente  PERSONAL KEYBOARD` top-left, stylised `EXPERT` top-right, both in white
silkscreen, and a red `MSX` box far top-right. `IN USE` is white too. *(`EXPERT` and `IN USE`
were dark until 2026-12-24, to stay legible on a shell that was too light.)*

Keycaps are **cylindrical-dish sculpted**, not flat — a subtle concave top. The top is inset
**3.1 mm** from the base on each side, because in the keyboard photograph the bases almost
touch and the top takes 68 % of the 20.1 mm pitch. The wide walls read darker than it: rgb(87,86,68) against rgb(138,141,124) at J. Legends are
pad-printed, slightly worn: letters and digits sit at the **lower left** of the face, shifted
symbols at the upper right; only the modifiers and the numeric keypad are centered.
F1…F5 and STOP…DELETE sit edge to edge, the second group over a black plate. Enter is a tall
rectangle 1.25 pitches wide with a lower step at its upper left, not a flush L. The spacebar is
darker than the letters: 0.76–0.82× in both photographs, `#53524B`. The MSX badge carries the
slanted logotype on orange-red, rgb(108,38,22), beside a dark strip of the same height. Spacebar and Enter get a faint sheen from finger wear.

## 4. Materials — PBR targets

The plastic materials use a normal map and a shared map whose red channel carries
ambient occlusion and green carries roughness. The desk packs its roughness into
the alpha channel of its normal map. The albedo contains no baked lighting.

- **Case plastic (graphite/silver)** — ABS with a fine *pebble/orange-peel* grain.
  Roughness 0.55–0.72, varying with a noise map. Clearcoat 0. Slight edge wear on
  corners: roughness drops and albedo lifts where hands touch.
- **Keycaps** — ABS, roughness **0.55** on fresh caps, **0.36 on the spacebar**
  (finger-polished). Enter shares the modifiers' plastic and gets its sheen from the
  per-key polish, which takes 0.16 off at the center of a worn face. Very subtle normal-map grain.
  *Calibrated 2026-07-28, superseding the original 0.42/0.28 guess: under the 1.2 m key
  softbox, 0.42 washed the QWERTY block into a specular glare (critic r1 finding,
  reproduced in `shots/pos-ajuste`). 1985-vintage keyboard ABS is more matte than fresh
  ABS. Do not lower these without re-running the keyboard poses and comparing against
  `reference/raw/Gradiente_expert_XP-800_keyboard_correct.jpg`.*
- **Wear, dust and smudges** — centimeters wide, so their maps tile at about 0.2 m while the
  grain tiles at 1–2 cm. *(Sharing the grain's density made the lid read as a quilt, the
  joystick as marble and the monitor as leather. The monitor has no reference photograph; its
  finish follows the console's.)*
- **Black inset panel** — matte, roughness **0.90**, specular intensity **0.08**.
  *Recalibrated 2026-07-31: in the keyboard photograph the recess remains black under
  flash, without a broad highlight; IBL over the former 0.80/0.30 values lifted and
  shifted the panel blue. Provenance: comparison with
  `reference/raw/Gradiente_expert_XP-800_keyboard_correct.jpg` and the measurement in
  `Keyboard.ts`.*
- **Silkscreen legends** — separate decal layer, slightly *raised* (normal map),
  roughness 0.35, marginally glossier than the substrate it sits on.
- **Metal (thumbscrew, connector shells)** — metalness 1.0 and tinted, with per-part
  roughness: brass GND thumbscrew **0.30**, chrome screws/pins **0.32**, edge-connector
  shells **0.42**, DIN shells **0.46**. *(The former single 0.35 was the library default;
  the shipped spread is recorded at the `MainUnit.ts` call sites and preserves distinct
  aged brass, chrome and connector finishes.)*
- **Rubber feet** — roughness 0.95, metalness 0.
- **Aged stickers** — slightly yellowed, with a soft peeling edge on one corner.
- **CRT glass** — see §5.

At grazing angles, show micro-scratches, light top scuffs, and dust in vents and the
shell/fascia seam. The machine is 41 years old, not showroom-fresh.

## 5. CRT monitor + screen

Period composite monitor, **~21.4"**: scale **1.624**, exactly 40% above the previous
1.16 calibration, per the 2026-08-07 easy-viewing request. The table-level/front-face
origin and `z = −0.465` keep the feet and console gap anchored while the cabinet grows
upward, sideways, and rearward. Use deeply curved glass, a heavy bezel, and visible shadow
mask around the emulator framebuffer.

Conceptual screen pipeline, in optical order:
1. Source framebuffer uses its native logical size, borders included: **272×208** for
   the classic WebMSX MSX1 signal, **272×240** for the internal screen, whose picture is
   256×192. These are the dimensions reported by `ScreenSource.width/height`, independent
   of backing-canvas supersampling. The phosphor target has the same size, so that each
   pixel of the source gets one of its own. (Corrected 2026-12-23: the internal screen
   reported 256×192, which squeezed its 240 lines into 192 and smeared the text.)
2. **Barrel distortion** matching the physical glass curvature.
3. **Aperture-grille / shadow-mask** phosphor pattern, RGB triads.
4. **Scanlines** with correct duty cycle, slight bloom between lines.
5. **Phosphor persistence** — short trail on bright transitions.
6. **Chroma bleed / composite artifacts** — NTSC dot crawl on high-contrast edges.
7. **Bloom + halation** — light spill into the glass, strongest on white text.
8. **Glass reflection** — the room reflects in the curved glass. Non-negotiable; a CRT
   with no reflection reads as a flat texture immediately.
9. **Vignette + corner geometry pincushion**.
10. Screen emits real light onto the desk and the machine (see §6).

Implementation order differs deliberately: source → native-resolution persistence → tube
pass (barrel/pincushion, chroma bleed/dot crawl, halation, vignette) → screen material
(scanlines, shadow mask) → additive glass reflection → scene bloom and emitted light.
Persistence cannot blur the phosphor mask, and `gl_FragCoord` derivatives preserve the
physical pitch. Provenance: `CrtShader.ts` / `CrtMonitor.ts`, documented 2026-07-31.

TMS9918 palette (the authentic 15 colors + transparent) must be exact.

## 6. Lighting

A photographic set, not a lit room: one graphite table under a seamless backdrop.

- **Procedural IBL** — low intensity, neutral; no downloaded HDRI.
- **Key light** — 0.8 × 0.4 m soft area light, 4500 K, intensity 5,
  at (−0.15, 0.40, 0.55) m, aimed at the keyboard at (0, 0.03, 0.265) m.
  A co-directional shadow light at intensity 1.0 supplies the cast shadow.
- **Fill** — dim, opposite side, cooler, ~6000 K.
- **Rim/kicker** — hard, behind and above, separating the graphite from the dark void.
  This is what makes the silhouette read.
- **Screen light** — the CRT is a real emissive area light spilling blue-green onto the
  keyboard and desk, intensity 2.6 for a level of 1. The tube multiplies the mean color of its
  picture by 6 (`SCREEN_LIGHT_GAIN`), so a bright screen spills more than a dark one. Must respond when the machine powers
  on/off.
- **Desk** — graphite studio table, `#2B2927`, under a dark gray seamless that is lighter near
  the horizon. *(Until 2026-12-24 both were almost black: with no surface to receive light, the
  machine floated and its shadows were black cut-outs.)*
- **Desk reflections** — keep a soft image close to each support, as under the sockets in
  `reference/raw/Gradiente_expert_XP-800_back.jpg`. Broaden it with local roughness and
  distance from the nearest footprint. In units of the 11 mm contact falloff, use
  `min(log2(1 + distance × roughness), 6)` for the mip level. This approximates the reflected
  path and avoids a second depth texture. Only the fade into the backdrop is radial.
- **Contact shadows** — high-quality soft shadows, plus screen-space AO in the seams,
  vents, and under the shell overhang. The desk's analytic contact term follows the footprint
  of each object in that object's own axes. Cables are left out: their bounding boxes are
  almost empty and used to stretch the console's shadow by 22 cm.

Tone mapping: **AgX**, exposure **0.72**. Physical lighting, color management on,
output sRGB.

*Recalibrated 2026-09-05 with clean surface samples. The former console/keyboard
reference ratio included the white Gradiente logo; the old keycap crop included dark
gaps and bevels. Neither supported the inferred illumination deficit. In
`CF3000_and_XP800.jpg`, console ROI [1550,420,550,210] divided by clean keyboard-shell
ROIs [1600,960,140,20] and [1740,965,180,15] gives observed RGB ratio ranges
0.497–0.582 / 0.394–0.467 / 0.358–0.434. The old rig measured
0.655 / 0.569 / 0.528 with the clean render ROIs in `tools/tune-case.mjs`.
Moving the key closer to the keyboard and reducing the constant directional contribution
corrects that contrast while preserving material colors and exposure.*

These ratios describe displayed appearance at the recorded poses, not illumination or
albedo: AgX, camera response, flash, and local reflections do not cancel in an RGB ratio.
The contrast above was right, but every surface was about a stop too bright, which a ratio
cannot show. On 2026-12-24 the key light and the keyboard and console albedos went down
together, and the clean render samples now land near the photographs' own values (§3.2).
The keycap hex values in §3.2 are material inputs, not required output pixels.
`tools/tune-exposure.mjs` reports clean J/K/L faces and shell contrast separately from
the historical mixed crop. Both tools keep the CRT off to exclude changing screen spill
and save their screenshots and measurements
under `.scratch/calibration/`; inspect those surfaces and the full pose batch before
changing the rig, exposure, or calibrated materials.

## 7. Post-processing chain

Render (4× MSAA on the high profile) → depth-only ambient occlusion (n8ao, normals
reconstructed from depth — no normal pass) → bloom → depth of field (subtle, focus on
the machine) → chromatic aberration (very slight, edges only) + film grain (very fine) +
vignette + AgX tone map → SMAA.

SMAA runs last because raw HDR CRT/graphite contrast saturates its color-edge detector;
tone mapping preserves useful discontinuities. Input MSAA handles geometry, while final
SMAA catches shader, specular, and normal-map edges. The implementation compiles and
links an SMAA probe against the active renderer; only a failed probe substitutes FXAA,
which preserves the scene on incompatible Safari/Metal paths without lowering capable
browsers. Provenance: `PostFX.ts`, verified on Chromium and Safari/iOS 26.5/27 on
2026-08-07.

On coarse-pointer devices the AO pass — the largest shader program in the app — is not
compiled during boot: the scene reveals without AO, its programs link in the background
from the first idle moment, and the pass joins the chain once they are ready, unless the
adaptive ladder has already reached its AO-off tier (the ladder stays authoritative and
monotone-down). Automation (`navigator.webdriver`) and fine-pointer devices keep AO from
the first frame so captures stay deterministic. See `deferAmbientOcclusion` in
`src/core/warmup.ts`. Shader compilation was 73–85% of the cold boot on the iOS 27 simulator on
2026-08-10.

Boot prepares every other program behind the veil (`src/core/warmup.ts`). Three links a
different program for each set of lights, material features and kind of render target. So
the lights come first (studio rig, then the monitor with its LED). On hardware the
renderer requests programs as each module finishes building and primes each group
separately. Software renderers prime the whole scene in one draw to avoid a driver wait
per model. Both paths use the HDR target of the real frame and include meshes outside
the opening view. Metals carry an ambient-occlusion map at intensity 0 and the keyboard
LED lens uses a physical material so they share the plastics' programs.

Restraint is the rule: if a viewer can *name* the effect, it is turned up too high.

Bloom is **threshold 1.45, intensity 0.6**; only CRT phosphor and metal speculars glow.
*A/B in `shots/probe/bloom-{on,off}.png` showed threshold 1.0 admitting the softbox-lit
keycaps and washing out the keyboard. If a non-emissive surface glows, test this threshold
before changing materials.*

## 8. Interaction

- Orbit / pan / zoom, damped, with sensible limits (never below the desk plane).
- Auto-rotate idle mode, disengages on user input. It starts disabled for coarse pointers
  and `prefers-reduced-motion: reduce`, and remains manually toggleable.
- Before the first frame, the native **Ligar o Expert ao iniciar** checkbox selects
  whether to switch on when the scene is ready. It starts unchecked. A startup failure
  removes it and announces the error.
- **Power switch** — real toggle, boots the emulator, screen warms up (CRT warm-up is a
  visible ramp, not an instant on).
- **Cartridge insert/eject** on both slots A and B, with physical slide animation and the
  dust-cover flap lifting.
- **Push a slot cover in → soft reset.** Authentic, no reset key exists.
- **Keyboard keys are individually pressable** and drive real emulator input.
- Wireframe and X-ray modes (reference-site parity).
- View reset.
- Tapping the glass frames the screen and disables automatic orbit. Recompute
  this framing on aspect changes even during insertion or with the panel open.
  A manual camera gesture, another pose or auto-rotation ends the framing.
- With the compact panel closed and both slots empty, **Jogar Super Cósmico**
  seats the red cartridge in A and powers on. The directional pad and Space
  appear for powered cartridges using WebMSX. They share the key bridge with
  the physical and modeled keyboards. Each finger releases only its own key.
  A canceled, unactuated tap must never start the game.
- A lost graphics context suspends input. Offer an explicit reload after five
  seconds without recovery, immediately on a fatal render error. Never discard
  the user's in-memory cartridge by automatically reloading.
- Keyboard shortcuts. All UI copy in **pt-BR**.

Physics: keycap travel with proper damping, cartridge insertion resistance, dust-cover
flap swing with gravity, cable catenary sag on the keyboard cable and AC cord.

## 9. Emulator integration

- **Primary**: WebMSX, hotlinked, pinned to commit `4f4009e`, with SRI.
  `https://cdn.jsdelivr.net/gh/ppeccin/WebMSX@4f4009e86d3e0bb9be7dcd7f0a582b0cd411d660/release/stable/6.0/cbios/embedded/wmsx.js`
  `integrity="sha384-ZrKfFA57c2hR6DHPG3q0c55xd7wx70ZQLpoWj87znFJaebQcxkKRDJQxZFh+B49S"`
  Verified byte-identical to upstream, `access-control-allow-origin: *`, immutable.
  **We redistribute nothing** — WebMSX has no declared license, so we never self-host it.
- **Fallback**: procedural TMS9918 renderer, same CRT pipeline, engages if the CDN fails,
  is blocked, or the canvas turns out to be tainted. The visual bar must not drop.
- C-BIOS build only. Never ship copyrighted MSX BIOS ROMs.
- **Routing follows the cartridge because C-BIOS has no BASIC.** MSX BASIC is proprietary
  and will not ship; C-BIOS can only start cartridges, so empty WebMSX slots produce a
  dead end. The route mirrors the real machine:
  - both slots empty → procedural BASIC prompt, with no third-party request;
  - switched on with a cartridge in → WebMSX is fetched once, gets the cartridges and drives
    the tube. BASIC stands in until it arrives;
  - last cartridge ejected → WebMSX sleeps and the BASIC prompt returns.
  [The state map](state-machines.md) has every transition. WebMSX-always would restore the
  initial dead end.

## 10. Performance budget

60 fps at 1440p on an M-series Mac; 60 fps at 1080p on a 2020 mid-range laptop.
- Draw calls < 150. Instance the keycaps.
- Triangles < 900 k.
- Texture memory < 256 MB. Procedural/canvas-generated maps preferred over downloads.
- Lazy-load the app's emulator chunk on first power-on; fetch WebMSX only when a
  cartridge is inserted (§9).
- Full asset budget < 3 MB gzipped, excluding the hotlinked emulator. The build includes
  two opening views captured from the local scene. The browser loads one per orientation.
- On a local production preview, both document load and painting the opening view must
  take less than one second with an empty HTTP cache. Time the first interactive
  WebGL frame separately, including shader work. See [measurements](performance.md#opening-view).

Presentation is capped at approximately **60 Hz**, independent of 120/144 Hz display
refresh. The drawing buffer is capped by area at **2560 × 1440 physical pixels**.
The CRT processor follows the drawing-buffer width, clamped to **544–1536** pixels,
with a 4:3 target. It runs at up to **60 Hz** while powered or fading, and on resize.

Measured 2026-08-07: at 1920×1080 DPR 1, scene draw calls fell from **258 to 137** and
triangles from **677,173 to 507,817**; at 390×844 DPR 1, scene calls fell from **129 to
71** and triangles from **584,617 to 445,825**. A requested mobile DPR 3 is capped to an
effective DPR 2 and a 780×1688 drawing buffer. `tools/profile.mjs` records viewport,
effective DPR, buffer dimensions, CPU count, and load average with every artifact.
Measured 2026-12-24 for 0.8.0: **111** scene-only calls and **306,604** triangles at desktop
DPR 1. With the corrected full-screen framing, 0.3.0 measured **112** scene-only calls and
**467,609** triangles at desktop DPR 1, and **110** calls /
**477,637** triangles at mobile DPR 3. Both full projected CRT bounds fit their viewport;
these counters are frustum-dependent, so use an identical pose for A/B claims.

## 11. Quality bar

Acceptance is a blind side-by-side against `reference/raw/`. A critic must not reliably
identify the render; the target is product photography, not a game asset.
