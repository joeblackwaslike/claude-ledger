# Claude Ledger Phase 2a Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the reduced text dropdown with the approved popover (header, insights, burn rate, Week/Today/short-window meters, projects, footer with gear menu), add Settings and Pause alerts, and fix the four items parked from phase 1.

**Architecture:** The service gains a `GET /popover` route that assembles every number the popover shows in one call, plus `POST /alerts/pause`. The Swift app switches `MenuBarExtra` from `.menu` to `.window` style and renders the popover in SwiftUI (Swift Charts for the burn line, plain shapes for meters and histograms). Settings is a SwiftUI `Settings`/`Window` scene opened from the gear menu.

**Tech Stack:** Bun 1.4.4 + TypeScript (service, `bun test`, `bun run check`), Swift 6 toolchain in Swift 5 language mode, SwiftUI + Swift Charts, macOS 13+, XCTest.

**Spec:** `docs/specs/2026-12-01-claude-ledger-design.md` (popover detail in `docs/ui/DECISIONS.md`, mockup `docs/ui/mockups/earlier/cp3-popover.html`).

**Scope (builder's call):** Phase 2 is split. 2a (this plan): popover, gear menu, Settings, Pause alerts, phase 1 fixes. 2b: dashboard window with the Startup page. Then Timeline. Until 2b lands, the popover has no dashboard icon and project rows have no chevron and are not clickable. Incident banner and incidents icon are driven by active alerts (the incident model comes later); the icon shows the active-alert count.

## Global Constraints

- Network: no new outbound calls. The only call stays `GET https://api.anthropic.com/api/oauth/usage`. No `gh`.
- Credentials: the token is never refreshed, written, logged or cached. Reading `subscriptionType` from the same `security -w` output is allowed; only the plan string is kept.
- The service never writes outside `~/Library/Application Support/Claude Ledger/`.
- No password prompts, no new permissions or entitlements.
- Agents never run: `sfltool`, `sudo`, `launchctl` writes, Keychain-modifying `security` commands, SMAppService register/unregister on Joe's account, `claude auth login`/`logout`.
- Budget target: 95% used at reset, rising linearly to 100% over the last 24 hours before reset.
- Popover: width 340 px, system font, 13 px base, tabular numbers; colors from the mockup's oklch tokens, converted once into named Swift `Color` constants in one file. Verdicts are quiet text, never pills. Project colors in order: pink `#d4599b`, chartreuse `#7da127`, violet `#a072e6`, copper `#c3773e`, teal `#13a5b2`, indigo `#6b6cd0`; gray `oklch(56% .012 270)` for temp folders and anything past six. A project keeps its color as rows reorder.
- Token counts are real weighted tokens from the ledger (`rowWeight`, weighting `cost`), shown as `53.5M`, `0.8M`, `<0.1M`.
- `/status` stays backward compatible; `testDecodesTheRealServicePayload` must keep passing.
- Service checks: `cd service && bun test && bun run check`. App checks: `swift test --package-path app`. No lint rule may be disabled.
- No inline comments, no banner comments. Conventional commit subjects (`feat(service): …`, `feat(app): …`, `fix(…): …`).

## Review Focus

1. Ultra (no 5-hour window) and Pro/Max (5-hour window present): short-window meter switches between the 6h view and the 5h window; neither crashes or shows a blank meter.
2. Empty or new ledger (no usage rows, no fit yet): every popover section renders dashes or "not enough data yet", never NaN, Infinity or a divide-by-zero.
3. Service unreachable or slow while the popover is open: the popover keeps the last payload, the header says how old it is, and the sign-in / register / move-to-Applications actions from phase 1 stay reachable.
4. Project names: long repo names truncate with an ellipsis; ULID-named temp folders collapse into one "temp folders (N)" row.
5. Pause alerts across a service restart: the mute survives restart and lifts at its time; "until turned back on" persists indefinitely.

---

### Task 1: Phase 1 fixes in the service (notifier log, mid-run rotation)

**Files:**
- Modify: `service/src/alerts.ts` (`reconcileAlerts`), `service/src/main.ts` (`defaultDeps`), `service/src/log.ts`
- Test: `service/test/alerts.test.ts`, `service/test/log.test.ts`

**Interfaces:**
- Produces: `reconcileAlerts(ledger, conditions, now, notify, log?: (m: string) => void)` (default `console.error`); `openLog(dataDir, capBytes = LOG_CAP_BYTES)` returning the same writer.

- [ ] **Step 1: Failing tests**
  - `alerts.test.ts`: `"routes notifier failures to the supplied log"` — a notifier that throws; assert the supplied `log` received one line containing `notifier threw`.
  - `log.test.ts`: `"rotates once the file passes the cap while running"` — `openLog(dir, 200)`, write 30 lines of 20 bytes; assert `service.log.1` exists and `service.log` is under 200 bytes plus one line.
- [ ] **Step 2: Run, expect FAIL.** `cd service && bun test test/alerts.test.ts test/log.test.ts`
- [ ] **Step 3: Implement.** Thread `log` through `reconcileAlerts` and pass it from `defaultDeps`. In the writer, track bytes written since open (seeded from `statSync` size) and rename to `.1` when the next append would pass the cap; no `statSync` per write.
- [ ] **Step 4: Run, expect PASS**, then `bun run check`.
- [ ] **Step 5: Commit** `fix(service): log notifier failures and rotate the log while running`

### Task 2: Separate bundle ID for development builds

**Files:**
- Modify: `scripts/build-app.sh`, `scripts/sign-notarize.sh`, `app/Sources/ClaudeLedger/LoginItems.swift`, `app/Sources/ClaudeLedger/Model.swift` (logger subsystem)
- Test: `app/Tests/ClaudeLedgerTests/LoginItemsTests.swift` (new), `scripts/test-build-ids.sh` (new)

**Interfaces:**
- Produces: `LoginItems.servicePlistName(bundleID: String) -> String` returning `"\(bundleID).service.plist"`. The app uses `Bundle.main.bundleIdentifier`; logger subsystem uses the same.
- Build: `scripts/build-app.sh` builds with bundle ID `com.joeblackwaslike.ClaudeLedger.dev` and LaunchAgent label/plist `com.joeblackwaslike.ClaudeLedger.dev.service` by default; `CL_RELEASE=1 scripts/build-app.sh` keeps `com.joeblackwaslike.ClaudeLedger`. `sign-notarize.sh` runs the build with `CL_RELEASE=1`. The dev app's `CFBundleName` becomes `Claude Ledger Dev`. Data folder and socket stay shared; the existing service lock keeps two services from running.

- [ ] **Step 1: Failing tests.** `testServicePlistNameFollowsBundleID` (dev and release IDs). `scripts/test-build-ids.sh`: runs `plutil -extract` on a fixture-assembled Info.plist and LaunchAgent plist produced by the script's plist-writing function in both modes and asserts IDs and labels match.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** The script writes Info.plist and the LaunchAgent plist from the source templates with `plutil -replace`; the LaunchAgent file name follows the label.
- [ ] **Step 4: Run, expect PASS.** Also `swift test --package-path app`.
- [ ] **Step 5: Commit** `fix(build): give development builds their own bundle ID`

### Task 3: Target pace and burn-rate series

**Files:**
- Create: `service/src/pace.ts`
- Modify: `service/src/weights.ts` (`CountedRow` gains `project: string | null`)
- Test: `service/test/pace.test.ts`

**Interfaces:**
- Consumes: `countedRows`, `rowWeight`, `latestSample`, `latestFitUnits`.
- Produces:
  - `targetPercent(now: Date, resetsAt: Date): number` — 95 until 24 h before reset, then linear to 100 at reset.
  - `targetRatePerHour(i: { percentUsed: number; resetsAt: Date; tpp: number; now: Date }): number | null` — `max(0, (targetPercent − percentUsed) × tpp / hoursLeft)`; null when `hoursLeft <= 0` or `tpp` missing.
  - `burnSeries(ledger, now, hours: 6 | 24): { points: { t0: string; t1: string; perHour: number }[]; ratePerHour: number; delta30m: number | null; delta1h: number | null }` — 15-minute buckets (24 or 96 points), `perHour = bucketTokens × 4`; `ratePerHour` is the mean of the last 2 buckets; deltas compare that to the same 30-minute mean ending 30 min and 1 h earlier, as a fraction (`-0.85`), null when the earlier mean is 0.

- [ ] **Step 1: Failing tests.** `targetPercent` returns 95 at reset−48h, 97.5 at reset−12h, 100 at reset. `targetRatePerHour` with percentUsed 27, tpp 6.2e6, 96 h left = (95−27)×6.2e6/96. `burnSeries` on a fixture ledger with rows at known times: 24 points for 6, 96 for 24, exact bucket sums, deltas null on an empty ledger, no NaN anywhere.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** with one `countedRows` query per call.
- [ ] **Step 4: Run, expect PASS**, `bun run check`.
- [ ] **Step 5: Commit** `feat(service): target pace and burn-rate series`

### Task 4: Meters, histograms and projects

**Files:**
- Create: `service/src/popover-data.ts`, `service/src/project-colors.ts`
- Modify: `service/src/ledger.ts` (migration: `project_colors(project TEXT PRIMARY KEY, idx INTEGER NOT NULL)`)
- Test: `service/test/popover-data.test.ts`

**Interfaces:**
- Produces:
  - `type Meter = { label: string; used: number; allowance: number | null; percent: number | null; multiple: number | null; verdict: string; meta: [string, string]; hist: { t0: string; t1: string; tokens: number }[] | null; projectionPercent?: number | null }`
  - `weekMeter(ledger, now): Meter` — percent from the latest 7d sample, `used`/`allowance` in tokens (`used + remaining`), `projectionPercent` from `burnProjections` 6h; verdict `under target` (< 85 projected), `on target` (85–100), `over target` (> 100); meta `["167M / 620M", "resets Tue 2 PM"]`; note text `Heading for ~97% at reset.`
  - `todayMeter(ledger, now): Meter` — from `allowance()`; `multiple = used / allowance`; 24 hourly buckets since `nyDayStart`; verdict `light day` (< 0.8), `on pace` (0.8–1.2), `burst, week absorbs it` (> 1.2 and week verdict not over), `over budget` otherwise.
  - `shortMeter(ledger, now): Meter` — 5-hour window when a 5h sample exists (`label "5h"`, percent from the sample, hist = 20 fifteen-minute buckets since `resetsAt − 5h`); otherwise the 6h view (`label "6h"`, allowance from `allowance({ sliceHours: 6 })`, 24 fifteen-minute buckets). Same verdict rule as Today.
  - `projects(ledger, now, range: "6h" | "today" | "week"): { active: number; rows: { name: string; color: number | null; tokens: number; share: number; spark: number[]; temp: boolean; count?: number }[] }` — sorted by tokens desc; temp folders (names matching a ULID or `/tmp`, `/private/var/folders`) merged into one `temp folders (N)` row with `color: null`; `spark` = 24 equal buckets over the range; `active` = projects with usage in the last 2 h. `color` from `colorFor(ledger, project)`: first-seen order, index 0–5 persisted, `null` from the seventh project on.
- [ ] **Step 1: Failing tests** for each function on fixture ledgers: empty ledger gives zero/`null` values and verdict `not enough data yet`, never NaN; a ledger with a 5h sample gives `label "5h"` and 20 buckets; without, `"6h"` and 24; three ULID folders collapse into `temp folders (3)`; a project keeps its color index after another project overtakes it; the 7th project gets `null`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `bun run check`.
- [ ] **Step 5: Commit** `feat(service): popover meters, histograms and projects`

### Task 5: `/popover` route, insights, plan, and Pause alerts

**Files:**
- Create: `service/src/insights.ts`, `service/src/mute.ts`
- Modify: `service/src/api.ts` (routes), `service/src/alerts.ts` (mute check in the `pending` loop), `service/src/quota.ts` (`readAccessToken` also returns `plan: string | null` from `claudeAiOauth.subscriptionType`), `service/src/poller.ts` (keeps the latest plan in memory only), `service/src/ledger.ts` (migration: `settings(key TEXT PRIMARY KEY, value TEXT)`)
- Test: `service/test/insights.test.ts`, `service/test/mute.test.ts`, `service/test/api.test.ts`

**Interfaces:**
- Produces:
  - `GET /popover?range=6h|today|week&burn=6|24` → `{ as_of, quota_state, title, account: { name: "main", plan: string | null }, incidents: { open: number, worst: "warning" | "critical" | null, summary: string | null }, insights: { kind: "concentration" | "fanout" | "trend"; lead: string; body: string; at: string }[], burn: ReturnType<burnSeries> & { targetPerHour: number | null, verdict: string }, week: Meter, today: Meter, short: Meter, projects: ReturnType<projects>, paused_until: string | "forever" | null }`. Defaults `range=6h`, `burn=6`. Bad values → 400.
  - Insights (max 3, newest first): `fanout` from active/recent `fan_out` alerts (`"29 subagents in 10 minutes."` lead); `concentration` when one session holds ≥ 40% of the last 6 h (`"One session did half the work."` style lead with project · branch, tokens, share of 6 h, share of today's allowance); `trend` when `|delta30m| ≥ 0.5` (`"Quiet after a burst."` / `"Picking up fast."`). Burn verdict: `< 0.5×` target `quiet right now`, `≤ 1.2×` `on pace`, else `running hot`; `not enough data yet` without a target.
  - `POST /alerts/pause` body `{ "minutes": 15 | 60 | 360 | 1440 } | { "forever": true } | { "resume": true }` → 200 `{ paused_until }`. Stored in `settings` key `alerts.muted_until`. `reconcileAlerts` skips `notify` (rows still update) while muted.
  - `plan` never appears in logs alongside token material; the token string is not returned from `readAccessToken`'s callers beyond the poller's existing use.
- [ ] **Step 1: Failing tests.** Route returns every key above on an empty ledger with no NaN (walk the JSON); `range=year` → 400; pause for 15 min then `reconcileAlerts` at +5 min calls no notifier but updates rows, at +16 min notifies; `forever` survives a new `Ledger` instance on the same file; `resume` clears it; `readAccessToken` on a fixture JSON returns `plan: "max"` and on JSON without it `null`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Measure `/popover` against a copy of Joe's DB (`cp` of `~/Library/Application Support/Claude Ledger/ledger.db` to a temp dir via SQLite backup, read only); record the time in the commit body. Target under 500 ms.
- [ ] **Step 4: Run, expect PASS**, `bun run check`.
- [ ] **Step 5: Commit** `feat(service): popover route, insights and alert pause`

### Task 6: Popover shell in the app

**Files:**
- Create: `app/Sources/ClaudeLedger/Popover/Theme.swift`, `Popover/PopoverView.swift`, `Popover/PopoverModel.swift`, `Popover/MeterView.swift`, `Popover/FooterView.swift`
- Modify: `App.swift` (`.menuBarExtraStyle(.window)`), `Model.swift`, `MenuContent.swift` (its phase 1 actions move into a `NoticeView` banner inside the popover)
- Test: `app/Tests/ClaudeLedgerTests/PopoverModelTests.swift`, fixture `popover.json` captured from Task 5's route on the test ledger

**Interfaces:**
- Consumes: `GET /popover` (Task 5).
- Produces: `struct PopoverPayload: Decodable` mirroring Task 5; `PopoverModel` (`@MainActor ObservableObject`) with `@Published payload`, `fetchedAt`, `range`, `burnHours`, `refresh()`; fetches on appear and every 30 s while visible; keeps the last payload on error. Header text `"Live · 4s ago"` from `fetchedAt`, `"Last update 3m ago"` once older than 90 s.
- Layout per mockup sections 1, 4–6, 8: header, incident banner (when `incidents.open > 0`), Week/Today/short meters (bar, projection ghost for Week, 95% tick, 50% tick for Today, histograms when the Settings toggle is on), footer with account chip (avatar initial, name, plan pill when `plan` non-null, no account switcher), incidents icon with count badge, gear menu (Settings…, Pause alerts ▸ 15 minutes / 1 hour / 6 hours / 1 day / Until turned back on / Resume alerts, Quit). Phase 1 notices (sign in, approve in Login Items, register service, move to Applications) render as a banner above the meters, with the same buttons as today.
- [ ] **Step 1: Failing tests.** Decode the fixture; decode a variant with `short.label "5h"` and `account.plan null`; `Format.tokens` gives `53.5M`, `0.8M`, `<0.1M`; header text at 4 s and at 200 s; `PopoverModel.refresh()` against a `SlowServer` that fails keeps the previous payload.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS** (`swift test --package-path app`).
- [ ] **Step 5: Commit** `feat(app): popover shell with meters, notices and footer`

### Task 7: Burn chart, histograms hover, insights and projects

**Files:**
- Create: `app/Sources/ClaudeLedger/Popover/BurnView.swift`, `Popover/InsightsView.swift`, `Popover/ProjectsView.swift`
- Modify: `Popover/PopoverView.swift`, `Popover/MeterView.swift`
- Test: `app/Tests/ClaudeLedgerTests/PopoverFormatTests.swift`

**Interfaces:**
- Consumes: `PopoverPayload.burn`, `.insights`, `.projects`, `PopoverModel.range`/`burnHours` (changing either refetches).
- Produces:
  - Burn: Swift Charts line + area (0.14 opacity) + dashed target rule + end dot, 308×44; 6h/24h segmented control; deltas row `vs 30m ago ↓ 85% · vs 1h ago ↓ 83%` (down cool, up warn, dash when null); hover tooltip `"9:00 – 9:15 AM · 12.7M/h · 2.9× target"`.
  - Histogram hover tooltip `"12:00 – 1:00 AM · 0.4M"`, anchored left for the first 4 bars and right for the last 4.
  - Insights: hidden when empty; pager `‹ 1 / 3 ›`; bold lead + body.
  - Projects: header `Projects` + `N active`, 6h/Today/Week segmented, `#`/`%` toggle; rows dot · name (truncating, muted for temp) · 92×16 sparkline · value (`53.5M` or `73%`, `<1%`); no chevron, not clickable.
- [ ] **Step 1: Failing tests** for the pure formatters: delta text and color for −0.85, +0.4, nil; tooltip text for a bucket; percent display `<1%` for 0.004; tooltip anchor for bar index 0, 10, 23.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(app): burn chart, insights and projects in the popover`

### Task 8: Settings window and Pause alerts

**Files:**
- Create: `app/Sources/ClaudeLedger/SettingsView.swift`
- Modify: `App.swift` (Settings scene), `Popover/FooterView.swift`, `Model.swift`
- Test: `app/Tests/ClaudeLedgerTests/SettingsTests.swift`

**Interfaces:**
- Consumes: `POST /alerts/pause` (Task 5), `LoginItems` status, `payload.paused_until`.
- Produces: Settings window with sections:
  - General: "Start at login" (reflects `SMAppService.mainApp.status`; toggling calls register/unregister only on the user's click), service status line with the existing Approve/Register buttons, "Show histograms" (`@AppStorage("showHistograms")`, default on).
  - Alerts: current pause state (`Paused until 3:15 PM`, `Paused until turned back on`, `Alerts on`) and Resume.
  - About: version, data folder path with "Show in Finder", Privacy policy.
  - Gear "Pause alerts" items call the route; the footer gear icon shows a small "paused" dot while muted.
- [ ] **Step 1: Failing tests.** Pause request bodies for each menu item; pause-state text for `null`, a time, `"forever"`; the tests never call SMAppService (inject a fake `LoginItems` status provider).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(app): Settings window and pause alerts`

### Task 10: Deliver alerts as macOS notifications

Added after the final review: production passes a no-op notifier, so alerts never reach the user and Pause alerts silences nothing. The spec says warning and critical incidents notify, and allows the Notifications permission. Runs before Task 9.

**Files:**
- Create: `service/src/outbox.ts`, `app/Sources/ClaudeLedger/Notifier.swift`
- Modify: `service/src/alerts.ts` (`alertMessage` copy), `service/src/main.ts` (real notifier), `service/src/api.ts` (routes), `service/src/ledger.ts` (migration), `app/Sources/ClaudeLedger/Model.swift` (status loop), `app/Sources/ClaudeLedger/SettingsView.swift`, `PRIVACY.md` (root and `app/Resources`)
- Test: `service/test/outbox.test.ts`, `service/test/alerts.test.ts`, `service/test/api.test.ts`, `app/Tests/ClaudeLedgerTests/NotifierTests.swift`

**Interfaces:**
- Service:
  - Table `notifications(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, delivered_ts TEXT)`.
  - `queueNotification(ledger, kind, title, body, now)`; `pendingNotifications(ledger, now): {id, ts, kind, title, body}[]` (undelivered, at most 10, oldest first, rows older than 24 h excluded); `ackNotifications(ledger, ids: number[], now)`.
  - `main.ts` passes a notifier that queues (mute already skips it).
  - `GET /notifications` → `{ items: [...] }`; `POST /notifications/ack` body `{ "ids": [1, 2] }` → 200 `{ acked: n }`; 400 for a body that isn't a list of integers.
  - `alertMessage` returns plain-English copy per kind (`pace`, `five_hour`, `runaway_rate`, `fan_out`, `repeat_tool`, `source_spike`) built from each condition's `detail`, title prefixed `Claude Ledger:`, no `key=value` text, no session IDs. Copy passes the humanizer rules (no dashes as connectors, no hype).
- App:
  - `protocol NotificationPosting { func authorization() async -> Authorization; func requestAuthorization() async -> Bool; func post(id: String, title: String, body: String) async }` with a `UNUserNotificationCenter` implementation and a test fake.
  - Each 30 s status tick: `GET /notifications`; if items exist, request authorization the first time (`.alert, .sound`), post each, then ack all fetched ids (also when authorization is denied, so they don't pile up).
  - Settings → Alerts shows notification permission state (`On`, `Off in System Settings` with a button opening the Notifications pane via `x-apple.systempreferences:com.apple.Notifications-Settings.extension`, `Not asked yet`).
  - Per-notification Snooze is deferred to the incidents phase (gear Pause covers it now).

- [ ] **Step 1: Failing tests.** Outbox: queue → pending → ack → empty; 24 h cutoff; max 10. Route: `/notifications` shape; ack 400 on `{"ids":"x"}`. `alertMessage` for each kind contains no `=` and no session id. Muted `reconcileAlerts` queues nothing. App: with a fake poster and a `SlowServer` serving two items, one tick posts both and acks both ids; with authorization denied it posts nothing and still acks; no tick fetches when the service is unreachable without crashing.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS** (`bun test`, `bun run check`, `swift test --package-path app`).
- [ ] **Step 5: Commit** `feat: deliver alerts as macOS notifications`

### Task 9: Build, notarize and live check

**Files:**
- Modify: `docs/verification/2026-12-phase1.md` → add `docs/verification/2026-12-phase2a.md`; `PRIVACY.md` (root and `app/Resources`) gains the plan field read from the credentials item.

- [ ] **Step 1:** `CL_RELEASE=1` via `scripts/sign-notarize.sh`; confirm stapled and `spctl` accepted. Copy the app to `~/Downloads/Claude Ledger.app`.
- [ ] **Step 2 (Joe, one drag):** drag it into Applications, replacing the old one.
- [ ] **Step 3:** after the drag, verify over the socket: `/health` version, `/popover` returns in under 500 ms, every key present; the running service binary path is `/Applications/Claude Ledger.app/...`; no new Keychain dialog appeared (ask Joe only if the log shows a `security` failure).
- [ ] **Step 4:** record results (timings, title, short-window label shown, pause round trip via the route) in `docs/verification/2026-12-phase2a.md`.
- [ ] **Step 5: Commit** `docs(verification): phase 2a live checks`
