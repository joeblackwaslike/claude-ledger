# Claude Ledger Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed, notarized Claude Ledger menu bar app that Joe runs daily: live quota from the usage endpoint in the title, a phase-1 dropdown, and the ported ledger service running on its own data folder with Joe's existing history imported.

**Architecture:** The existing Bun service in `service/` is ported in place: the usage-endpoint poll replaces the one-token meter, the Keychain read moves to `Claude Code-credentials`, the TCP API moves to the Unix socket, and `gh` calls go away. A new Swift package in `app/` replaces `spike/app`, reads `/status` over the socket, and owns the title, dropdown, sign-in and login items. Packaging scripts move from `spike/scripts` to `scripts/`, and `spike/` is deleted once they have.

**Tech Stack:** Bun 1.4.4 (pinned), TypeScript, `bun:sqlite`, Biome, pnpm 11.0.8; Swift 5 language mode, SwiftUI `MenuBarExtra`, `ServiceManagement`, macOS 13+.

**Spec:** `docs/specs/2026-12-01-claude-ledger-design.md`. Phase 0 results that bind this plan: `docs/spike/2026-12-phase0-results.md`.

**Scaffold:** not a new project. `service/` exists and gets `spinup-ts:update` (Task 1), as the spec's "Repo and migration" section says. `app/` is promoted from the spike's Swift package.

**Phase 1 scope (builder's call, per "Left to the builder": menu bar and quota first, every phase usable).** In: quota poll and title, a reduced dropdown, socket API, data folder and legacy import, packaging, and live install on Joe's Mac. Out, for later phases: dashboard window and pages, incidents and Pause, findings, config measurement, process watcher, hooks, first-run setup screens, Homebrew cask, the red badge's sources (the badge field exists and is always 0).

## Global Constraints

- Network: two outbound calls only, both to Anthropic with the user's token. Phase 1 makes only the quota call: `GET https://api.anthropic.com/api/oauth/usage` with header `anthropic-beta: oauth-2025-04-20`, every 5 minutes. No `gh`, no update checks, no crash reports.
- Credentials: read only via `/usr/bin/security find-generic-password -s "Claude Code-credentials" -w`, parse `claudeAiOauth.accessToken`. Never refresh, write, log or cache the token on disk; never use the refresh token.
- Sign in runs `claude auth login` as a child of the app, only on the user's click.
- Permissions: notifications only. No admin password, Full Disk Access, Accessibility, Automation or Screen Recording.
- Local transport: Unix socket `~/Library/Application Support/Claude Ledger/ledger.sock`, socket mode 0600, folder 0700. No TCP port.
- The service never writes outside its data folder. It opens `~/.claude/quota-ledger/ledger.db` read-only, once, for the import.
- macOS 13 or later. Bundle id `com.joeblackwaslike.ClaudeLedger`; service launchd label `com.joeblackwaslike.ClaudeLedger.service`; signing identity `Developer ID Application: Joseph Black (67884GXE6F)`; notary profile `claude-ledger-notary`.
- Service binary: `bun build --compile` with Bun 1.4.4, hardened runtime, timestamp, empty entitlements (phase 0 finding; Task 8 re-tests under real ingest).
- Title: the window that runs out first at the current pace, as `5h 38%` or `wk 62%` (percent **left**). Amber below 25% left, red below 10% left. Ultra (no 5-hour window) shows the weekly window. Pace is the trailing 6-hour burn rate.
- JS/TS: pnpm for dependencies, Bun as runtime; never npm/npx/yarn/tsx. No inline comments, no banner comments.
- AGENT SAFETY BANS (every task): never run `sfltool` (any subcommand), `sudo`, `launchctl` writes, Keychain-modifying `security` commands, `SMAppService` register/unregister on Joe's account, or `claude auth login`/`logout` on Joe's account. Reading the Keychain item with `/usr/bin/security find-generic-password` is allowed only inside the service's own tests via an injected runner, never as an ad hoc command.

## Review Focus

1. Anthropic returns HTTP 429 (seen in phase 0 after 30 minutes of 30-second polling). Expect: the service backs off, honors `Retry-After`, keeps showing the last good reading marked stale, and never polls faster than every 5 minutes. Pinned in Task 3.
2. The token expires or is deleted between polls. Expect: title becomes "Sign-in expired" or "Sign in" while the last good numbers stay visible in the dropdown; after sign-in the next refresh recovers without restarting anything. Pinned in Task 3 and Task 7.
3. The old service is writing `ledger.db` in WAL mode during the import. Expect: every committed row is in the copy and the source files are byte-identical afterwards. Pinned in Task 6.
4. A stale socket file left by a crashed service. Expect: the next service start removes it and serves; a second live service exits without touching the first one's socket. Pinned in Task 5.
5. The app is launched from an App Translocation path. Expect: it does not register the login agent from there and asks the user to move it to Applications. Pinned in Task 7.

---

### Task 1: Service tooling and cleanup

**Files:**
- Modify: `service/package.json`, `service/biome.json`, `service/tsconfig.json` (whatever `spinup-ts:update` changes)
- Delete: `service/src/pr.ts`; Modify: `service/src/ingest.ts`, `service/src/main.ts` (drop `prLookup`)
- Modify: `docs/specs/2026-11-30-startup-tab-design.md` (stale `ops/quota-ledger` paths, if the file exists under `docs/specs/`)
- Modify: whichever test triggers mistake-mining stderr noise

**Interfaces:**
- Produces: `pnpm --dir service check` and `pnpm --dir service test` as the commands every later task runs. `UsageRow.pr` stays in the type and is always `null`.

- [ ] **Step 1:** Run `spinup-ts:update` against `service/` (invoke the skill). Keep Biome and strict TypeScript; set `"packageManager": "pnpm@11.0.8"` and `"engines": { "bun": "1.4.4" }`. Do not add a framework.
- [ ] **Step 2:** Delete `src/pr.ts` and every use of `ghPrLookup`, `cachedPr`, `refreshPr`, `prLookup`. Delete their tests.
- [ ] **Step 3:** Verify no GitHub path remains. Run: `rg -n "gh pr|ghPrLookup|prLookup|\"gh\"" service/src service/bin`. Expected: no output.
- [ ] **Step 4:** Replace stale `ops/quota-ledger` paths in the startup spec with `service/`. Silence the mistake-mining stderr noise in the test that produces it by injecting a no-op logger, not by redirecting stderr globally.
- [ ] **Step 5:** Run `pnpm --dir service check && pnpm --dir service test`. Expected: check clean, all tests pass, no mistake-mining stderr lines.
- [ ] **Step 6:** Commit `chore(service): apply spinup-ts update, drop gh PR lookup`.

### Task 2: Credentials and usage fetch

**Files:**
- Create: `service/src/quota.ts`, `service/test/quota.test.ts`, `service/test/fixtures/usage-max.json`, `service/test/fixtures/usage-ultra.json` (copy both from `spike/service/fixtures/`)
- Delete: `service/src/token.ts`, `service/test/token.test.ts`

**Interfaces:**
- Produces:
  - `type Run = (cmd: string[], timeoutMs: number) => { exitCode: number | null; stdout: string; timedOut: boolean }`
  - `type TokenRead = { ok: true; token: string } | { ok: false; state: "no-credentials" } | { ok: false; state: "unavailable"; reason: string }`
  - `readAccessToken(run?: Run): TokenRead` with `KEYCHAIN_TIMEOUT_MS = 5000`
  - `type Window = { usedPct: number; resetsAt: number }` (`resetsAt` in epoch seconds)
  - `type UsageResult = { kind: "ok"; fiveHour: Window | null; weekly: Window } | { kind: "expired" } | { kind: "rate-limited"; retryAfterS: number | null } | { kind: "unavailable"; reason: string }`
  - `fetchUsage(token: string, fetchFn?: typeof fetch): Promise<UsageResult>` with `FETCH_TIMEOUT_MS = 20000`

- [ ] **Step 1: Write the failing tests** in `test/quota.test.ts`:
  - `reads the access token from the Claude Code item`: runner returns exit 0 and `{"claudeAiOauth":{"accessToken":"t1"}}`; expect `{ ok: true, token: "t1" }`; assert the command was exactly `["/usr/bin/security","find-generic-password","-s","Claude Code-credentials","-w"]`.
  - `exit 44 means no credentials`: expect `{ ok: false, state: "no-credentials" }`.
  - `any other exit is unavailable with the exit code`: exit 51 → `{ ok: false, state: "unavailable", reason: "security exit 51" }`.
  - `a timed-out read is unavailable`: `timedOut: true` → reason `"keychain read timed out"`.
  - `malformed JSON or missing token is unavailable`: reason `"credentials unreadable"`.
  - `parses the Max response`: fixture `usage-max.json` → `fiveHour.usedPct === 11`, `weekly.usedPct === 21`, `weekly.resetsAt === Date.parse("2026-12-01T19:00:00.395623+00:00") / 1000 | 0`.
  - `Ultra has no five-hour window`: fixture `usage-ultra.json` → `fiveHour === null`.
  - `401 is expired`, `429 carries Retry-After`: header `retry-after: 120` → `{ kind: "rate-limited", retryAfterS: 120 }`; missing header → `retryAfterS: null`.
  - `other HTTP errors and network errors are unavailable`: 500 → reason `"HTTP 500"`; thrown `TypeError` → reason `"network error"`.
  - `sends only the documented request`: assert URL `https://api.anthropic.com/api/oauth/usage`, method GET, headers exactly `Authorization: Bearer t1` and `anthropic-beta: oauth-2025-04-20`, no body.
  - `never puts the token in a result or reason`: across all cases above, `JSON.stringify(result)` does not contain `"t1"`.
- [ ] **Step 2:** Run `pnpm --dir service test quota`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `src/quota.ts`. The default `Run` uses `Bun.spawnSync` with `timeout`. Parse `resets_at` by truncating fractional seconds beyond milliseconds before `Date.parse`. Reasons never echo stdout.
- [ ] **Step 4:** Run the quota tests. Expected: PASS.
- [ ] **Step 5:** Delete `token.ts` and its test; fix imports. Run `pnpm --dir service check && pnpm --dir service test`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(service): read Claude Code credentials and fetch the usage endpoint`.

### Task 3: Quota poller with cache and backoff

**Files:**
- Create: `service/src/poller.ts`, `service/test/poller.test.ts`
- Modify: `service/src/meter.ts` (delete `pollOnce`, the one-token request and header parsing; keep `importStatuslineInbox`), `service/test/meter.test.ts`, `service/src/main.ts`, `service/src/loop.ts` (the `poll` step calls `poller.pollIfDue()`)

**Interfaces:**
- Consumes: `readAccessToken`, `fetchUsage`, `Window` from Task 2; `Ledger.insertMeter(rows: MeterRow[])`.
- Produces:
  - `type QuotaState = "starting" | "ok" | "no-credentials" | "expired" | "rate-limited" | "unavailable"`
  - `type QuotaSnapshot = { state: QuotaState; reason: string | null; fetchedAt: string | null; stale: boolean; fiveHour: Window | null; weekly: Window | null; nextPollAt: string }`
  - `class QuotaPoller { constructor(o: { ledger: Ledger; readToken?: () => TokenRead; fetchUsage?: (t: string) => Promise<UsageResult>; now?: () => Date; log?: (m: string) => void }); pollIfDue(): Promise<QuotaSnapshot>; refreshNow(): Promise<{ accepted: boolean; snapshot: QuotaSnapshot; retryInS: number }>; snapshot(): QuotaSnapshot }`
  - Constants: `POLL_MS = 300_000`, `BACKOFF_CAP_MS = 3_600_000`, `REFRESH_MIN_GAP_MS = 60_000`, `STALE_AFTER_MS = 900_000`.

- [ ] **Step 1: Write the failing tests** in `test/poller.test.ts`, with a fake clock and fake fetch counting calls:
  - `first pollIfDue fetches and records 5h and 7d meter rows`: rows have `source: "poll"`, `window` `"5h"`/`"7d"`, `utilization` = `usedPct / 100`, `resetsAt` epoch seconds, `status: null`.
  - `does not fetch again before 5 minutes`: second call at +4:59 makes no fetch; at +5:00 it does.
  - `429 backs off and keeps the last good reading`: ok then 429 with `retryAfterS: 120` → state `rate-limited`, `weekly` still the old numbers, `stale` false until 15 minutes after `fetchedAt`, next fetch not before +10 min (max of 2× poll interval and Retry-After).
  - `repeated 429s double the wait up to one hour`: waits 10, 20, 40, 60, 60 minutes.
  - `Retry-After longer than the backoff wins`: `retryAfterS: 5400` → next fetch at +90 min.
  - `a success resets the backoff`.
  - `expired and no-credentials keep the last numbers and skip the network`: `readToken` returns no-credentials → zero fetches, state `no-credentials`, `weekly` unchanged.
  - `refreshNow is refused within 60 seconds of a fetch and during 429 backoff`, returning `accepted: false` and `retryInS` > 0; accepted otherwise, and it fetches once.
  - `snapshot before any poll is starting`.
  - `never fetches more than once per 5 minutes across 24 simulated hours of pollIfDue every 30 seconds`: fetch count ≤ 289.
- [ ] **Step 2:** Run `pnpm --dir service test poller`. Expected: FAIL.
- [ ] **Step 3:** Implement `src/poller.ts`. Snapshot lives in memory; the last good reading is reloaded from `meter_samples` (`source = 'poll'`) on construction so a restart keeps showing numbers.
- [ ] **Step 4:** Run the poller tests. Expected: PASS.
- [ ] **Step 5:** Remove `pollOnce` and the one-token request from `meter.ts` and its tests; wire the poller into `main.ts`/`loop.ts`. Verify: `rg -n "v1/messages\b|max_tokens|anthropic-ratelimit" service/src`. Expected: no output.
- [ ] **Step 6:** Run `pnpm --dir service check && pnpm --dir service test`. Expected: PASS.
- [ ] **Step 7:** Commit `feat(service): poll the usage endpoint every 5 minutes with backoff`.

### Task 4: Menu bar title

**Files:**
- Create: `service/src/title.ts`, `service/test/title.test.ts`

**Interfaces:**
- Consumes: `QuotaSnapshot`, `Window` (Task 3), `Ledger`.
- Produces:
  - `burnRatePerHour(ledger: Ledger, window: "5h" | "7d", now: Date): number | null` — percent per hour from `meter_samples` over the trailing 6 hours, using only samples since the window's latest reset; `null` with fewer than 2 samples or a span under 30 minutes.
  - `type Title = { text: string; window: "5h" | "wk" | null; leftPct: number | null; level: "normal" | "amber" | "red" | "none"; badge: number }`
  - `menuTitle(s: QuotaSnapshot, rates: { fiveHour: number | null; weekly: number | null }, now: Date): Title`

- [ ] **Step 1: Write the failing tests**:
  - `shows weekly when there is no five-hour window`: weekly used 38 → `{ text: "wk 62%", window: "wk", leftPct: 62, level: "normal" }`.
  - `picks the window that runs out first at the current pace`: 5h used 60 at 20%/h resetting in 3 h (runs out in 2 h), weekly used 50 at 1%/h → `"5h 40%"`.
  - `a window that resets before it runs out does not win`: 5h used 60 at 20%/h resetting in 1 h, weekly used 80 at 2%/h resetting in 48 h → `"wk 20%"`, `level: "amber"`.
  - `with no pace, the window with less left wins, weekly on ties`.
  - `thresholds`: left 25 → normal, 24.9 → amber, 10 → amber, 9.9 → red; percent rounds down for display (`37.6` left → `"37%"`).
  - `state text`: no-credentials and never fetched → `{ text: "Sign in", level: "none" }`; expired → `"Sign-in expired"`; starting → `"…"`.
  - `badge is 0 in phase 1`.
  - `burnRatePerHour ignores samples before the latest reset and returns null with one sample`.
- [ ] **Step 2:** Run `pnpm --dir service test title`. Expected: FAIL.
- [ ] **Step 3:** Implement `src/title.ts`.
- [ ] **Step 4:** Run the title tests, then the full check and suite. Expected: PASS.
- [ ] **Step 5:** Commit `feat(service): compute the menu bar title from pace`.

### Task 5: Data folder, socket API, single instance

**Files:**
- Create: `service/src/socket.ts`, `service/test/socket.test.ts` (port from `spike/service/socket.ts` and its test)
- Modify: `service/src/api.ts` (TCP server out, socket handler in), `service/test/api.test.ts`, `service/src/main.ts` (`defaultConfig`), `service/test/main.test.ts`, `service/src/notify.ts` and `main.ts` (the service no longer sends notifications; `reconcileAlerts` gets a no-op notifier)

**Interfaces:**
- Consumes: `QuotaPoller`, `menuTitle`, `burnRatePerHour`, `buildStatus` (existing).
- Produces:
  - `defaultConfig(env)` with `dataDir = env.CLAUDE_LEDGER_DIR || ~/Library/Application Support/Claude Ledger`, `ledgerPath = dataDir/ledger.db`, `lockPath = dataDir/service.lock`, `socketDir = dataDir`, `legacyLedgerPath = ~/.claude/quota-ledger/ledger.db`. `statuslinePath`, `inboxPath`, `claudeMemDb`, `modelCallsDb`, `transcriptsRoot` keep their current read locations.
  - `startSocketServer(dir: string, handler: (r: Request) => Response | Promise<Response>): Promise<{ path: string; stop(): void }>` — called only after the lock is held.
  - `apiHandler(deps: { ledger: Ledger; poller: QuotaPoller; now?: () => Date; version: string }): (r: Request) => Promise<Response>` with routes:
    - `GET /health` → `{ ok: true, version }`
    - `GET /status` → `Status` (existing `buildStatus`) plus `quota: QuotaSnapshot` and `title: Title`
    - `POST /quota/refresh` → 202 `{ snapshot }` when accepted, 429 `{ retryInS, snapshot }` when refused
    - anything else 404; wrong method 405 with `allow`.

- [ ] **Step 1: Write the failing tests**:
  - `socket folder is 0700 and socket is 0600`.
  - `a stale socket file is replaced`: create a plain file at `ledger.sock`, start → serves `/health`.
  - `a second service exits without touching the live socket`: first holds the lock; `main()` for the second logs "already running" and the first still answers `/health`.
  - `status includes quota and title`; `refresh returns 202 then 429 within 60 seconds`; `unknown path 404`; `GET on refresh 405 with allow: POST`.
  - `no TCP listener`: `rg -n "port:|hostname:|47470" service/src` returns nothing (run as a verification step, not a unit test).
  - `defaultConfig honors CLAUDE_LEDGER_DIR`.
- [ ] **Step 2:** Run the new tests. Expected: FAIL.
- [ ] **Step 3:** Implement. `main()` order: acquire lock → open ledger → start socket → start loop. Unlinking a stale socket happens only while holding the lock, which removes the phase 0 check-then-unlink race.
- [ ] **Step 4:** Run `pnpm --dir service check && pnpm --dir service test`, then the `rg` verification. Expected: PASS, no output from `rg`.
- [ ] **Step 5:** Commit `feat(service): serve the API on the Unix socket from the app data folder`.

### Task 6: Import Joe's existing ledger

**Files:**
- Create: `service/src/legacy-import.ts`, `service/test/legacy-import.test.ts`
- Modify: `service/src/main.ts` (run the import before opening the ledger)

**Interfaces:**
- Consumes: `Config.legacyLedgerPath`, `Config.ledgerPath`.
- Produces: `importLegacyLedger(src: string, dest: string): { copied: boolean; reason: "copied" | "dest-exists" | "no-source" | "failed"; rows?: number }`.

- [ ] **Step 1: Write the failing tests**:
  - `copies every committed row while a writer holds the source open in WAL mode`: open src with a writer, `PRAGMA journal_mode=WAL`, insert 1,000 rows without checkpointing, keep the writer open, import → dest has 1,000 rows.
  - `leaves the source byte-identical`: SHA-256 of `src`, `src-wal` (if present) before and after are equal.
  - `does nothing when dest exists` → `dest-exists`; `no source` → `no-source`.
  - `a failed copy leaves no partial dest`: point dest into a read-only folder → `failed`, no dest file.
  - `the import keeps ingest offsets`, so the next backfill skips transcripts already ingested: after import, the offsets table row count equals the source's.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with a `readonly: true` connection and `VACUUM INTO` a temp path in the data folder, then rename into place. Ruling: `bun:sqlite` has no backup API; `VACUUM INTO` gives the same transactionally consistent snapshot. If the WAL test fails with `VACUUM INTO`, stop and report rather than fall back to a file copy.
- [ ] **Step 4:** Run the tests and the full suite. Expected: PASS.
- [ ] **Step 5:** Commit `feat(service): import the existing ledger read-only on first run`.

### Task 7: Swift menu bar app

**Files:**
- Create: `app/Package.swift` (product `ClaudeLedger`, macOS 13, Swift 5 mode), `app/Info.plist`, `app/Sources/ClaudeLedger/{App.swift,Model.swift,MenuContent.swift,ServiceClient.swift,LoginItems.swift,SignIn.swift,PTY.swift,Translocation.swift}`, `app/Resources/PRIVACY.md`, `app/Tests/ClaudeLedgerTests/*`
- Create: `PRIVACY.md` at the repo root (the same text as the bundled copy)
- Port from `spike/app/Sources/ClaudeLedgerSpike/`: `ServiceClient`, `LoginItems`, `SignIn`, `PTY`. Do not port `DashboardWindow`, `Route`, or the debug self-test.

**Interfaces:**
- Consumes: socket routes from Task 5; `Title`, `QuotaSnapshot`, `Status` JSON.
- Produces: `isTranslocated(bundlePath: String) -> Bool`; `Model` with `@Published title: Title`, `quota: QuotaSnapshot?`, `status: Status?`, `serviceState: ServiceState` (`.running`, `.notRegistered`, `.requiresApproval`, `.unreachable`).

- [ ] **Step 1: Write the failing tests**: `decodes /status with and without five_hour`; `title level maps to colors` (amber, red, none → primary); `isTranslocated` true for `/private/var/folders/x/AppTranslocation/UUID/d/Claude Ledger.app`, false for `/Applications/Claude Ledger.app`; `state line text`: ok and fresh → "Live", stale → "Last reading N min ago", rate-limited → "Anthropic is limiting requests; showing last reading", expired → "Sign-in expired".
- [ ] **Step 2:** Run `swift test --package-path app`. Expected: FAIL.
- [ ] **Step 3:** Implement. The model polls `/status` every 30 seconds (local socket; the service caches, so this makes no network call). Menu, top to bottom: state line; Week meter (`62% left · resets Fri 3 PM`); 5-hour meter when present; Today (`used of allowance · pace`); `At this pace: N% at reset` from `projection.percent_at_reset_6h` when not null; **Sign in** when state is `no-credentials` or `expired`; service section (**Register service**, or **Approve in Login Items** opening System Settings, when not running); **Move to Applications…** instead of the service section when translocated (reveals the app in Finder and shows one line of instruction; never registers from a translocated path); **Privacy policy** (opens the bundled `PRIVACY.md`); **Quit**. After a successful sign-in the app calls `POST /quota/refresh`. Sign-in logs which path completed (`plain` or `pty`) with `os_log`, never the output text.
- [ ] **Step 4:** Write `PRIVACY.md` from spec rule 7: every file read (transcripts under `~/.claude/projects`, `~/.claude/quota-ledger/` for import and the statusline and inbox files, the Keychain item), the one network call phase 1 makes and what it sends, what is stored and where. Run the `no-ai-slop` skill in edit mode, then `humanizer`, before saving.
- [ ] **Step 5:** Run `swift test --package-path app` and `swift build --package-path app -c release`. Expected: PASS, builds.
- [ ] **Step 6:** Commit `feat(app): menu bar app with quota title and phase 1 dropdown`.

### Task 8: Packaging, signing, and entitlement re-test

**Files:**
- Create: `scripts/build-app.sh`, `scripts/sign-notarize.sh`, `scripts/test-sign-notarize.sh`, `entitlements/service.plist`, `entitlements/app.plist` (ported from `spike/`), `service/scripts/compile.sh`, `app/LaunchAgents/com.joeblackwaslike.ClaudeLedger.service.plist`
- Delete: `spike/`
- Modify: `.gitignore` (`dist/`)

**Interfaces:**
- Produces: `scripts/build-app.sh` → `dist/Claude Ledger.app` with `Contents/MacOS/ClaudeLedger`, `Contents/MacOS/claude-ledger-service`, `Contents/Library/LaunchAgents/com.joeblackwaslike.ClaudeLedger.service.plist`, `Contents/Resources/PRIVACY.md`. `scripts/sign-notarize.sh [--sign-only]` → `dist/Claude Ledger.zip`, notarized and stapled.

- [ ] **Step 1:** Port the scripts. `compile.sh` fails unless `bun --version` is `1.4.4`. Add the Accepted-path case to `test-sign-notarize.sh` (parked in phase 0) using the existing stub approach.
- [ ] **Step 2:** Run `bash scripts/test-sign-notarize.sh`. Expected: all cases pass.
- [ ] **Step 3:** Run `bash scripts/build-app.sh && bash scripts/sign-notarize.sh`. Expected: notarization Accepted, `spctl -a -vv -t exec "dist/Claude Ledger.app"` prints `source=Notarized Developer ID`.
- [ ] **Step 4: Entitlement re-test under real ingest.** Run the signed `Contents/MacOS/claude-ledger-service` directly (not through launchd) with `CLAUDE_LEDGER_DIR=$(mktemp -d)` for 20 minutes against the real `~/.claude/projects` (read-only). Expected: the process is alive at 20 minutes, `usage` row count grows across three checks, no crash report in `~/Library/Logs/DiagnosticReports` naming `claude-ledger-service`. Record the counts in `docs/spike/2026-12-phase0-results.md` under the entitlements finding.
- [ ] **Step 5:** Delete `spike/`. Commit `build: package, sign and notarize the phase 1 app`.

### Task 9: Install on Joe's Mac and compare with the old service

**Files:**
- Create: `docs/verification/2026-12-phase1.md`

- [ ] **Step 1:** Copy `dist/Claude Ledger.app` to `/Applications` and open it.
- [ ] **Step 2 (Joe's click, required by the safety bans):** Joe clicks **Register service** in the menu, and approves in Login Items if asked. The controller asks for this one click and nothing else.
- [ ] **Step 3:** Verify over the socket: `/health` ok; `/status` `quota.state` is `ok`; the import result is logged as `copied`.
- [ ] **Step 4:** Compare with the old service (`curl -s http://127.0.0.1:47470/api/status`): weekly percent equal within 1 point, and once the new service's backfill has caught up, weekly `used_tokens` within 1%. Record both readings and the comparison in `docs/verification/2026-12-phase1.md`.
- [ ] **Step 5:** Commit `docs: record phase 1 install verification`.

Not in this plan: unloading the old launchd job after one day of matching numbers (a `launchctl` write on Joe's account, so it needs his go-ahead), the start-at-login check (read `launchctl print gui/$(id -u)/com.joeblackwaslike.ClaudeLedger.service` after Joe's next login), and the Login Items approval screen, which the app now shows when `requiresApproval` comes back.
