# Contributing

Contributions are welcome when they preserve the project's photographic and legal
constraints.

## Ground rules

1. Read [`AGENTS.md`](AGENTS.md) first. WebMSX must never be vendored, bundled, proxied,
   or self-hosted; it has no declared license and is loaded only from the pinned,
   SRI-verified URL. Every visual asset must be generated procedurally in code.
2. Read [`docs/SPEC.md`](docs/SPEC.md) before changing geometry, materials, lighting, or
   interaction. If a reference photograph contradicts the spec, the photograph wins and
   the spec must change in the same contribution.
3. Preserve ownership: physical models implement `SceneModule`. Losing the WebGL context frees
   all GPU memory at once, so a module's `dispose()` undoes only what outlives it: listeners,
   timers, DOM and the emulator. Interaction code coordinates the models through explicit
   control APIs.
4. Keep TypeScript strict. Do not use `any`; use `unknown` with type guards.
5. Keep user-facing copy in Brazilian Portuguese with correct diacritics. Code,
   identifiers, and documentation use English.

## Workflow

Use Node 22.19 or later, the pnpm version in `package.json` and
[Everystate](https://github.com/mattzcarey/everystate) on your PATH for the formal checks.

```bash
pnpm install --frozen-lockfile
pnpm setup:hooks
pnpm exec playwright install chromium
pnpm dev                               # http://localhost:5173 (loopback only)
pnpm dev --host                        # reachable from a phone on your LAN
pnpm verify:all                         # owned server, build and offline browser QA
pnpm verify:online                      # requires the real CDN emulator/game
node tools/verify-interactions2.mjs   # live hardware, input and HUD behavior
node tools/verify-keymap.mjs          # every modeled key and screen source
node tools/shoot.mjs --pose hero      # inspect the result before submitting
```

Run the checks whose trigger matches your change; the complete table is in `AGENTS.md`.
Visual changes must include reviewed before/after captures from `tools/shoot.mjs`.
If the initial view changes, run `pnpm build` and `pnpm preview`. From a second
terminal run `node tools/capture-opening.mjs` against that local preview, rebuild
and compare the two generated views with the first live frame.
For a version bump, refresh [the verification ledger](tests.json) from the run logs
and date any historical comparisons. Check that its version matches the package with
`node -e "require('node:assert/strict').equal(require('./tests.json').version, require('./package.json').version)"`.

Use [Conventional Commits](https://www.conventionalcommits.org/) with
`feat|fix|refactor|build|ci|chore|docs|style|perf|test`. The setup command enables the
blocking ast-grep hook. For parallel checkouts use separate server ports and `MSX_URL`;
never share a running server or terminate another contributor's process.
