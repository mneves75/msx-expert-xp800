# Third-party notices

The MIT license in [`LICENSE`](LICENSE) covers the code in this repository only. The
following third-party components are **not** covered by it:

- Vite emits `/licenses.md` with the notices for Three.js (MIT), N8AO (CC0-1.0) and
  UI SDK Core (Apache-2.0). The app supplies its own procedural noise for the ambient
  occlusion pass and its own WebGL2 post-processing passes.
- The procedural SMAA 1x lookup table formulas (`src/core/smaaTables.ts`) and shaders
  (`src/core/SmaaPass.ts`) derive from [SMAA](https://github.com/iryoku/smaa),
  © Jorge Jimenez, Jose I. Echevarria, Belen Masia, Fernando Navarro, and Diego Gutierrez
  (MIT License).
- [WebMSX](https://github.com/ppeccin/WebMSX), © Paulo Augusto Peccin, declares no
  license and is therefore NOT included, bundled, or redistributed in this repository
  or its deployments. It is loaded by the end user's browser at runtime from a
  commit-pinned public CDN URL with Subresource Integrity verification.
- [C-BIOS](https://cbios.sourceforge.net/) is loaded as part of the WebMSX C-BIOS build
  under its own permissive license; no MSX ROMs are shipped by this project.
- Reference photographs are third-party works; only CC BY 3.0 images are committed, with
  attribution in [`reference/raw/CREDITS.md`](reference/raw/CREDITS.md).
- MSX, Gradiente, and Expert are trademarks of their respective owners. This project is
  an unofficial tribute.
