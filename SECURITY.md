# Security Policy

## Supported versions

Only the latest deployed version is supported. The application is a static site with no
backend, authentication, or server-side user-data storage.

## Reporting a vulnerability

Report vulnerabilities privately by email at
[`contato@mvneves.dev`](mailto:contato@mvneves.dev) (no GitHub account required) or
through
[GitHub Security Advisories](https://github.com/mneves75/msx-expert-xp800/security/advisories/new).
Do not open a public issue. Expect an initial response within seven days.
The [security contact](public/.well-known/security.txt) lists the same private
channels. Renew its expiry before the date it lists.

## If a maintainer device or credential is compromised

From a trusted device, revoke affected sessions, keys and deploy tokens at the
issuer. Rotate the credentials available to that device. Review repository and
deployment audit logs from the earliest possible exposure, including tag changes
and staging routes. Preserve redacted evidence, compare served assets with the
last verified release and restore the known-good version if necessary. Verify
headers, emulator integrity and staging shutdown before restoring access.
Use disk encryption and a screen lock on devices with deployment access.

## Release decisions

Review the release with an independent reviewer. Check dependency advisories,
secrets, untrusted input, browser policy, deployment scope and rollback before
approving each target. Keep the report and decision in the **invoking checkout**
under `.scratch/security-gate/<full-commit>/`. Use `staging` or `production` as the
basename. The Markdown report must identify the full commit and target.

The matching JSON record uses schema 1 with `unit` set to `.`, the exact
`target`, `commit` and Git `tree`, and a UTC `created_at` in
`YYYY-MM-DDTHH:MM:SSZ` format within 90 days. `independent_acceptance` must be
`pass`, with `open_blockers` set to 0 and `blockers` to an empty string. The
`verdict` is `pass` with an empty `waivers` array. Record the reviewer's evidence
privately. Recheck advisories and the staging deployment before approving production.

The owner can accept a named gap for a release. The `verdict` is then `waived`,
never `pass`, and each entry in `waivers` gives the finding's `id`, the `owner`, the
`reason` and a future `expires` time in the same format. The report must discuss every
waived ID and carry the reviewer's agreement on a line of its own, `Waiver accepted: <id>`.
The independent reviewer must still accept the release. The tag then reads `security gate: WAIVED <id>` instead of `security gate: PASS`.

[The validator](scripts/security-decision.mjs) checks this operator-supplied
record before deployment. The annotated tag records the SHA-256 digest of the
JSON, a zero byte and the Markdown report, in that order. This identifies the
reviewed files. It cannot authenticate their author. Protect write access to
the release checkout and retain both files unchanged with the release evidence.

## Scope

- WebMSX is the only third-party script loaded from another origin. It loads from a commit-pinned
  jsDelivr URL with Subresource Integrity; a modified response is rejected and the app
  falls back to its procedural screen.
- `public/_headers` limits scripts to `'self'` and the exact pinned WebMSX URL, and sets CSP,
  HSTS, `nosniff`, and frame-denial headers. Practical bypass reports are welcome.
- User-selected ROM bytes stay in browser memory and are never persisted or uploaded.
- First-party cookieless analytics (`/glass-boot.js` and `/_glass/*`) runs only on
  `https://msx.mvneves.dev`.
  - Browser: `public/glass-boot.js` initializes `persistence: "cookieless"`,
    `replay: false`, `flags: false`, and
    `autocapture: { pageviews: true, clicks: false, errors: false, webVitals: true }`
    (clicks and error autocapture are disabled so local ROM filenames and stack traces
    are never sent), strips queries and hashes, collapses cross-origin referrers to
    origin only, nulls client event identifiers, writes zero cookies or
    `localStorage`/`sessionStorage` keys, and guards `fetch` and `sendBeacon` (the only
    transports used by `/_glass/s.js`) with `referrerPolicy: "no-referrer"`. Local,
    `workers.dev`, and staging builds make no `/_glass/*` requests and leave
    `window.fetch` unpatched.
  - Server: routes `msx.mvneves.dev/_glass/{s.js,e,f}` live on the maintainer's
    Cloudflare zone (`mvneves.dev`) and point to the maintainer's own first-party
    Dataflare Worker (`dataflare`, D1-backed, cookieless mode). On ingestion, the
    Worker derives a daily-rotating pseudonymous visitor hash (`SHA-256` over the
    dedicated `GLASS_SALT_SECRET`, UTC day, project, IP, and User-Agent — raw IPs are
    not stored) and a 30-minute session bucket, stores the page URL without query,
    path, page title, origin-only referrer, coarse Cloudflare edge location (country,
    region, city), and device/browser/OS class per event.
  - Retention & erasure: `GLASS_RETENTION_DAYS` is set to `90` on `dataflare`, so the
    hourly cron (`17 * * * *`) automatically deletes event rows older than 90 days.
    Visitors can read the in-page privacy notice at `/privacidade.html` (linked from the
    HUD Créditos section). For an earlier erasure request, email
    `contato@mvneves.dev` (no GitHub account required) or use the GitHub Security
    Advisories channel above (supplying the UTC date(s), IP address, and User-Agent
    enables recomputing the daily `c_<hash>` with the server secret and running
    Dataflare's `deletePerson` API to remove matching rows and links; without those
    details, date-scoped cleanup may be used). Cloudflare D1 Time Travel point-in-time
    copies expire automatically on Cloudflare's schedule, and any restore from Time
    Travel must re-apply logged erasures (and re-run retention pruning) before serving
    traffic.
- WebMSX URL-parameter configuration is disabled, so page query strings cannot replace
  the application's fixed emulator configuration. ROM files are limited to 2 MB before
  their contents are read, and archives are refused.
- What WebMSX adds to the page is inert. It takes no focus, keys or clicks, and only
  `WebMsxBridge` speaks to the emulated machine, apart from a connected gamepad, which
  WebMSX reads itself. Safari starts sound only during a gesture, so the bridge tells it
  that one happened, but not which.

## Verification

- CI runs `pnpm audit --audit-level moderate` before lint, type checking, and build.
- Deployment verification checks CSP, HSTS, `nosniff`, frame denial, emulator loading,
  CRT warm-up, and cartridge insertion against the real response.
- Staging uses a separate Worker name, so validation cannot overwrite production.
- Header checks parse each required directive and reject broadened script/connect
  sources and unsafe inline/eval grants. Positive and negative controls test the guards.
- An override pins a transitive package only while an advisory needs it. The previous five
  were removed on 2026-12-24 after their consumers moved past the patched versions. On
  2027-01-01, `pnpm-workspace.yaml` added `ws: '^8.23.4'` for the four high DoS advisories
  in `wrangler > miniflare > ws` (`GHSA-rx28-c24h-x234`, `GHSA-w7p6-25gg-jppr`,
  `GHSA-8862-65x6-997w`, `GHSA-25qv-j4h4-x525`); remove it once `miniflare` depends on
  `ws >=8.23.4`.
