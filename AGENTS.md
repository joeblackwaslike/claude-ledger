# Claude Ledger

macOS menu bar app that shows how much Claude Code quota is left and where the rest went. Pre-release and private.

## Layout

- `src/app/` is the SwiftPM menu bar app (`ClaudeLedger`). It talks to the service over a unix socket (`ServiceClient.swift`).
- `src/service/` is the Bun/TypeScript service that ingests Claude Code transcripts into SQLite and polls the rate-limit meter. Its package name is still `quota-ledger`, which is why root scripts use `pnpm --filter quota-ledger`.
- `src/service/web/` is the startup-breakdown dashboard page (HTML, CSS, TypeScript). `src/service/scripts/build-web.sh` bundles it, and `scripts/build-app.sh` runs that. The app loads it through `ledger://app/`.
- `scripts/` builds, signs, notarizes and installs the app bundle. `entitlements/` holds the two signing plists.
- `docs/` holds dated design specs, plans, verification notes and UI mockups. Their `app/` and `service/` paths predate the move under `src/`; leave them as written.
- `site/` is the Docusaurus site (template placeholder content, not yet written for this project).

## Commands

- Service checks: `pnpm check` (tsc plus `biome ci`). Tests: `pnpm test` (`bun test`). Both run from the repo root.
- ESLint strict is wired up (`pnpm --filter quota-ledger lint:eslint`) but not part of `check` or CI. It reports about 500 findings in the existing service code, tracked as a follow-up. Do not disable rules to get it green.
- Page: `pnpm --filter quota-ledger build:web` bundles `src/service/web/` into `src/service/dist/web`. `bun src/service/bin/web-dev.ts` serves a dev preview on a loopback port; it must never ship, because shipped code opens no TCP port.
- App: `swift build --package-path src/app`, `swift test --package-path src/app`.
- Bundle: `bash scripts/build-app.sh` (dev ids) or `CL_RELEASE=1` for release ids. `bash scripts/test-build-ids.sh` checks the ids.
- Release: `scripts/sign-notarize.sh` builds, signs with the Developer ID identity, and notarizes with the `claude-ledger-notary` keychain profile. `scripts/install-local.sh` swaps a signed build into `/Applications` and restarts the app and service. The service restart is SIGHUP: the service shuts down and exits 75, and launchd (KeepAlive SuccessfulExit=false) respawns it. SIGTERM exits 0 and stays stopped.
- Docs site: `pnpm docs:build`.

## Constraints

- Bun is pinned exactly in two places: `src/service/.bun-version` (CI) and the version check in `src/service/scripts/compile.sh` (release build). Bump both together.
- The release service binary is compiled with `bun build --compile` and signed separately from the app, with `entitlements/service.plist`. A change to what the service does at runtime may need an entitlement change.
- Dev and release builds use different bundle ids, so they can run side by side. Keep the id logic in `scripts/lib/bundle-ids.sh`.
- The service reads other tools' databases (`~/.claude-mem`, `~/.mistake-mining`) and `~/.claude/projects` transcripts. Treat all of them as read-only.
- `PRIVACY.md` describes what the app reads. Update it when the service starts reading a new location.

## Workflow

- Conventional Commits are enforced by commitlint, and lint-staged runs Biome on staged service files.
- Release-please owns `CHANGELOG.md` and version bumps; do not edit them by hand.
