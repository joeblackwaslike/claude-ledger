# Claude Ledger phase 0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create the private `claude-ledger` repo with the existing service and docs moved in with their history, then prove or disprove, on a clean Mac, the five risky platform claims the design depends on.

**Architecture:** A throwaway spike under `spike/`: a minimal Bun service compiled with `bun build --compile` that listens on a Unix socket, and a minimal SwiftUI menu bar app that bundles it, registers it with `SMAppService`, shows quota, hosts a `WKWebView` through a custom scheme, and has a Sign in button. A script signs, notarizes and staples the bundle. A results document records pass or fail for each claim and the go/no-go verdict.

**Tech Stack:** Bun 1.4.4 (pinned), TypeScript, Swift 6.3 / SwiftUI / Swift Package Manager, Xcode 26.6 command-line tools, `codesign`, `notarytool`, `tart` for the clean VM, `git filter-repo`, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-01-claude-ledger-design.md` (approved 2026-12-01). The parts this plan implements: "Starting point and build calls" (Where the work happens, Spike first), "Privacy and security rules" 1, 2, 5 and 6, and "Architecture".

**Scaffold:** Not a new project. `service/` is the existing `ops/quota-ledger` Bun project, moved with history; `spinup-ts:update` runs on it in phase 1, not here, so the spike tests the service exactly as it ships today. The spike code under `spike/` is throwaway and gets no scaffold. The Swift app is not TypeScript, so spinup-ts does not apply to it.

## Global Constraints

- Repo `joeblackwaslike/claude-ledger`, created **private**. Making it public is Joe's call at launch.
- Layout: `app/`, `service/`, `web/`, `docs/`. Phase 0 fills `service/` and `docs/` only; spike code lives in `spike/` and is deleted or promoted in phase 1.
- macOS 13 or later.
- Socket directory `~/Library/Application Support/Claude Ledger/`, socket file mode 0600. No TCP port anywhere.
- Quota call: `GET https://api.anthropic.com/api/oauth/usage` with header `anthropic-beta: oauth-2025-04-20`.
- Token read: `/usr/bin/security find-generic-password -s "Claude Code-credentials" -w`. Never refresh, write, log or cache the token on disk. Never use the refresh token.
- Signing identity: `Developer ID Application: Joseph Black (67884GXE6F)`. Hardened runtime and timestamp on every binary. Sign the service binary before the app.
- Bundle identifier `com.joeblackwaslike.ClaudeLedger`; service label `com.joeblackwaslike.ClaudeLedger.service` (my call).
- The bundled service plist lives in `Contents/Library/LaunchAgents`.
- Joe's running ledger (`~/.claude/quota-ledger`, launchd job from the agent-harness main checkout) is not touched in phase 0. `ops/quota-ledger` stays in agent-harness until the phase 1 cutover.
- Bun commands use `bun`/`bunx`; dependencies use `pnpm`. Never npm, npx or yarn.

## Review Focus

1. **No Claude Code credentials on the machine** (Claude Code never signed in). The service returns `{"state":"no-credentials"}` and the menu bar shows "Sign in", never a crash or an empty title. Test in Task 3.
2. **Expired access token.** The usage endpoint returns 401; the service reports `{"state":"expired"}` and does not retry in a loop. Test in Task 3.
3. **Stale socket file left by a crashed service.** Startup removes a stale socket and binds; if a live service already owns it, the second instance exits non-zero. Test in Task 2.
4. **Socket path with a space.** Every command and client uses the quoted absolute path. Test in Task 2 (curl with the exact quoted string).
5. **Service not approved in Login Items.** `SMAppService` returns `.requiresApproval`; the app shows that state with a button that opens Login Items, and does not report "service down". Checked in Task 5's VM run.

---

### Task 1: Create the repo and move the service and docs with history

**Files:**
- Create (new repo): `~/github/joeblackwaslike/claude-ledger/` with `service/` (from `ops/quota-ledger/`), `docs/specs/` (the two specs), `docs/plans/` (this plan), `docs/ui/` (from `docs/quota-ledger/ui/`), `README.md`, `.gitignore`
- Modify (agent-harness): `ops/quota-ledger/README.md` (one pointer line at the top)

**Interfaces:**
- Produces: repo at `~/github/joeblackwaslike/claude-ledger`, remote `origin` = `github.com/joeblackwaslike/claude-ledger` (private); `service/` passes `bun test`.

- [ ] **Step 1: Make a filtered clone of agent-harness**

```bash
git clone --no-local ~/github/joeblackwaslike/agent-harness /tmp/claude-ledger-import
cd /tmp/claude-ledger-import
git filter-repo \
  --path ops/quota-ledger/ \
  --path docs/quota-ledger/ui/ \
  --path docs/superpowers/specs/2026-11-30-startup-tab-design.md \
  --path docs/superpowers/specs/2026-12-01-claude-ledger-design.md \
  --path docs/superpowers/plans/2026-12-01-claude-ledger-phase0.md \
  --path-rename ops/quota-ledger/:service/ \
  --path-rename docs/quota-ledger/ui/:docs/ui/ \
  --path-rename docs/superpowers/specs/:docs/specs/ \
  --path-rename docs/superpowers/plans/:docs/plans/
```

Expected: `git log --oneline | wc -l` is at least 47, the number of agent-harness commits touching `ops/quota-ledger`.

- [ ] **Step 2: Fix links broken by the renames**

Rewrite relative links in `docs/specs/*.md` and `docs/ui/*.md`: `../../quota-ledger/ui/` → `../ui/`, and links into `docs/superpowers/specs/` → `../specs/`. Links to other agent-harness files (postmortems, the epic) become absolute `https://github.com/joeblackwaslike/agent-harness/blob/main/...` URLs.

Run: `rg -n '\]\((\.\./)+(quota-ledger|superpowers)' docs` → Expected: no output.

- [ ] **Step 3: Add `README.md` (two paragraphs: what Claude Ledger is, from the spec's "What this is"; status "pre-release, private") and `.gitignore` (`node_modules/`, `.build/`, `build/`, `*.app`, `*.zip`, `.DS_Store`). Run the `humanizer` skill on the README text first.**

- [ ] **Step 4: Verify the service still passes from its new path**

Run: `cd service && pnpm install --frozen-lockfile && bun test`
Expected: `302 pass`, `0 fail` (the baseline measured 2026-12-01).

- [ ] **Step 5: Commit, create the private repo and push**

```bash
git add README.md .gitignore docs && git commit -m "docs: fix links after moving from agent-harness; add README"
mv /tmp/claude-ledger-import ~/github/joeblackwaslike/claude-ledger
cd ~/github/joeblackwaslike/claude-ledger
gh repo create joeblackwaslike/claude-ledger --private --source . --push
```

Expected: `gh repo view joeblackwaslike/claude-ledger --json visibility -q .visibility` prints `PRIVATE`.

- [ ] **Step 6: Point agent-harness at the new repo**

In agent-harness (worktree, then fast-forward `main` and push, per that repo's rules), add as the first line of `ops/quota-ledger/README.md`: `Moved to [claude-ledger](https://github.com/joeblackwaslike/claude-ledger) on 2026-12-01. This copy keeps running Joe's ledger until the app replaces it.` Commit `docs(quota-ledger): point to the claude-ledger repo`.

### Task 2: Spike service on a Unix socket, compiled

**Files:**
- Create: `spike/service/main.ts`, `spike/service/socket.ts`, `spike/service/package.json` (`"packageManager"` pinned, `bun` `1.4.4` in `engines`), `spike/service/socket.test.ts`

**Interfaces:**
- Produces: `startSocketServer(dir: string, handler: (req: Request) => Response | Promise<Response>): Promise<{ path: string; stop(): void }>` in `socket.ts`. Socket file name `ledger.sock` inside `dir`.
- Produces: HTTP over the socket: `GET /health` → `{"ok":true}`; `POST /echo` → echoes the JSON body.
- Produces: compiled binary `spike/build/claude-ledger-service` via `bun build --compile spike/service/main.ts --outfile spike/build/claude-ledger-service`.

- [ ] **Step 1: Write the failing tests** in `socket.test.ts`, each using a temp dir whose name contains a space:
  - `creates ledger.sock with mode 0600`: `(statSync(path).mode & 0o777) === 0o600`.
  - `answers GET /health over the socket`: `fetch("http://x/health", { unix: path })` returns `{ ok: true }`.
  - `echoes a JSON POST`: body `{"a":1}` comes back equal.
  - `replaces a stale socket file`: write a plain file at `ledger.sock`, start, health check passes.
  - `refuses to start when a live server owns the socket`: second `startSocketServer` on the same dir rejects.
  - `quoted curl reaches it`: `Bun.spawnSync(["sh","-c", "curl -s --unix-socket '" + path + "' http://x/health"])` stdout parses to `{ ok: true }`.

- [ ] **Step 2: Run and confirm they fail.** Run: `cd spike/service && bun test` → Expected: FAIL, `startSocketServer` not found.

- [ ] **Step 3: Implement `startSocketServer`** with `Bun.serve({ unix: path, fetch })`, `chmod` 0600 right after bind. Stale-socket rule: if `ledger.sock` exists, try a health request with a 500 ms timeout. If it answers, throw `SocketInUseError`; otherwise unlink and bind. `main.ts` uses `dir = ~/Library/Application Support/Claude Ledger` (created with mode 0700 if missing) and routes `/health`, `/echo`, and `/quota` (Task 3).

- [ ] **Step 4: Run tests.** Expected: 6 pass.

- [ ] **Step 5: Compile and smoke-test the binary.** Run `bun build --compile spike/service/main.ts --outfile spike/build/claude-ledger-service`, start it in the background, then run `curl -s --unix-socket "$HOME/Library/Application Support/Claude Ledger/ledger.sock" http://x/health` → Expected `{"ok":true}`. Stop it.

- [ ] **Step 6: Commit** `feat(spike): Unix-socket service compiled with bun build --compile`.

### Task 3: Quota read with the no-prompt Keychain path

**Files:**
- Create: `spike/service/quota.ts`, `spike/service/quota.test.ts`, `spike/service/fixtures/usage-max.json`, `spike/service/fixtures/usage-ultra.json`
- Modify: `spike/service/main.ts` (route `GET /quota`)

**Interfaces:**
- Produces: `type QuotaState = { state: "ok"; fiveHour: { usedPct: number; resetsAt: string } | null; weekly: { usedPct: number; resetsAt: string } } | { state: "no-credentials" } | { state: "expired" } | { state: "unavailable"; reason: string }`.
- Produces: `readAccessToken(run?: (cmd: string[]) => { exitCode: number; stdout: string }): string | null`, which runs `["/usr/bin/security","find-generic-password","-s","Claude Code-credentials","-w"]`, parses the JSON, and returns `claudeAiOauth.accessToken`.
- Produces: `fetchQuota(token: string, fetchFn?: typeof fetch): Promise<QuotaState>`.

Fixtures: record one real response from Joe's Mac (`/quota` against the live endpoint; check the recording for tokens or account IDs and remove any) as `usage-max.json` only if Joe's plan reports a five-hour window; otherwise record it as `usage-ultra.json` and hand-derive the other from the documented shape, labeled synthetic in the file.

- [ ] **Step 1: Write failing tests:**
  - `returns null when security exits 44 (item not found)` → `readAccessToken(fakeRun(44,""))` is `null`.
  - `extracts the access token from the credentials JSON`.
  - `parses weekly and five-hour windows` (Max fixture) → `fiveHour.usedPct` and `weekly.usedPct` equal the fixture's values.
  - `five-hour window is null on Ultra` (Ultra fixture).
  - `401 maps to expired`, with exactly one fetch call (no retry loop).
  - `network error maps to unavailable`.
  - `sends the beta header` → the request has `anthropic-beta: oauth-2025-04-20` and `Authorization: Bearer <token>`.
  - `never writes the token anywhere`: after `GET /quota`, `rg -l <token>` over `~/Library/Application Support/Claude Ledger` finds nothing (use a fake token string in the test).

- [ ] **Step 2: Run; confirm they fail.**
- [ ] **Step 3: Implement** `readAccessToken`, `fetchQuota` and `GET /quota` (no-credentials when the token is null).
- [ ] **Step 4: Run; all pass.** Then the live check on Joe's Mac: `curl -s --unix-socket "$HOME/Library/Application Support/Claude Ledger/ledger.sock" http://x/quota` returns `state: "ok"`, with no Keychain dialog.
- [ ] **Step 5: Commit** `feat(spike): read quota through the read-only Keychain path`.

### Task 4: Spike menu bar app that bundles and registers the service

**Files:**
- Create: `spike/app/Package.swift` (executable target `ClaudeLedgerSpike`, macOS 13), `spike/app/Sources/ClaudeLedgerSpike/App.swift` (MenuBarExtra), `ServiceClient.swift` (HTTP over the Unix socket), `LoginItems.swift`, `DashboardWindow.swift` (WKWebView + scheme handler), `SignIn.swift`, `spike/app/Resources/web/index.html`, `spike/app/Resources/com.joeblackwaslike.ClaudeLedger.service.plist`, `spike/app/Info.plist`, `spike/scripts/bundle.sh`
- Test: `spike/app/Tests/ClaudeLedgerSpikeTests/ServiceClientTests.swift`, `SchemeHandlerTests.swift`

**Interfaces:**
- Consumes: the socket API from Tasks 2 and 3 (`/health`, `/echo`, `/quota`, `QuotaState` JSON).
- Produces: `spike/build/Claude Ledger.app`, with `Contents/MacOS/ClaudeLedgerSpike`, `Contents/MacOS/claude-ledger-service`, `Contents/Library/LaunchAgents/com.joeblackwaslike.ClaudeLedger.service.plist` (`BundleProgram` = `Contents/MacOS/claude-ledger-service`), and `Contents/Resources/web/`.
- Produces: `ServiceClient.get(_ path: String) async throws -> Data` and `post(_ path: String, json: Data) async throws -> Data`, over `~/Library/Application Support/Claude Ledger/ledger.sock`.
- Produces: scheme `ledger`, host `app`. `ledger://app/*` serves `Resources/web/`; `ledger://app/api/*` forwards to the socket with the `/api` prefix removed.

Behavior the spike must show (each is a menu item or a status line in the dropdown):
1. Title: `wk NN%` or `5h NN%` from `/quota`, "Sign in" for `no-credentials` or `expired`, "—" for `unavailable`.
2. "Register service" calls `SMAppService.agent(plistName:).register()` and `SMAppService.mainApp.register()`, and shows each `.status` as text. On `.requiresApproval` it shows "Approve in Login Items" with a button that calls `SMAppService.openSystemSettingsLoginItems()`.
3. "Open dashboard" opens a window whose page (`index.html`) runs `fetch("api/health")` and `fetch("api/echo", {method:"POST", body: JSON.stringify({a:1}), headers:{"content-type":"application/json"}})` and prints `GET ok` / `POST ok` or the error.
4. "Sign in" spawns `claude auth login` with `Process`, no TTY, stdout and stderr captured and shown. If the output asks for a pasted code, the spike reruns the command under a pseudo-terminal (`openpty` plus `posix_spawn`) and shows a text field that writes the code to the PTY.

- [ ] **Step 1: Write failing Swift tests:** `ServiceClientTests.getHealth` (against a socket server started by the test from the compiled `claude-ledger-service`, using `HOME` pointed at a temp dir) expects `{"ok":true}`. `SchemeHandlerTests.routesApiPrefix` expects `ledger://app/api/health` to map to socket path `/health` and `ledger://app/index.html` to the bundled file.
- [ ] **Step 2: Run** `swift test --package-path spike/app` → Expected FAIL.
- [ ] **Step 3: Implement** the files above. `bundle.sh` runs `swift build -c release`, assembles the `.app` in the layout under Produces, and copies `spike/build/claude-ledger-service` into `Contents/MacOS/`.
- [ ] **Step 4: Run** `swift test`, then `spike/scripts/bundle.sh && open "spike/build/Claude Ledger.app"` on Joe's Mac (unsigned, local). Expected: title shows quota; dashboard shows `GET ok` and `POST ok`. If POST fails, implement the `WKScriptMessageHandler` bridge fallback in `DashboardWindow.swift`, record that in the results, and recheck.
- [ ] **Step 5: Commit** `feat(spike): menu bar app bundling the service`.

### Task 5: Sign, notarize, and run on a clean Mac

**Files:**
- Create: `spike/scripts/sign-notarize.sh`, `spike/entitlements/service.plist`, `spike/entitlements/app.plist`, `docs/spike/2026-12-phase0-results.md`

**Interfaces:**
- Consumes: `spike/build/Claude Ledger.app` from Task 4.
- Produces: `spike/build/Claude Ledger.zip`, signed, notarized and stapled. `docs/spike/2026-12-phase0-results.md` with one row per claim (PASS, FAIL or FALLBACK, plus evidence) and a final `Verdict: GO` or `Verdict: NO-GO`.

**The one human step:** notarization needs the App Store Connect API Key ID and Issuer ID. The key file is at `~/Downloads/App Store Connect Auth Key.p8`, but the two IDs exist only on the App Store Connect Keys page, which needs Joe's login. Ask Joe for both in one message, then store them once with `xcrun notarytool store-credentials claude-ledger-notary --key "<p8>" --key-id <ID> --issuer <UUID>`, and then copy the `.p8` to `~/.appstoreconnect/private_keys/` with mode 600, leaving the original where it is.

- [ ] **Step 1: Find the service's minimum entitlements.** Sign the service alone with `codesign --force --timestamp --options runtime --entitlements <plist> --sign "Developer ID Application: Joseph Black (67884GXE6F)"`, run it, and check `/health`. Start with an empty entitlements plist, then the five the `releasing-software` skill lists for Bun binaries (`allow-jit`, `allow-unsigned-executable-memory`, `disable-executable-page-protection`, `allow-dyld-environment-variables`, `disable-library-validation`). If the five work, remove one at a time and keep the smallest set that still answers `/health`. Write the result to `spike/entitlements/service.plist` and record it in the results.
- [ ] **Step 2: Write `sign-notarize.sh`.** It signs the service (with its entitlements), then the app (no `--deep`), then runs `codesign --verify --strict --verbose=2` on both. It zips with `ditto -c -k --keepParent`, submits with `xcrun notarytool submit --keychain-profile claude-ledger-notary --wait`, requires `status: Accepted` (printing `notarytool log` otherwise), staples the app, re-zips, and runs `spctl -a -vv -t exec` on the app. Expected final line: `accepted ... source=Notarized Developer ID`.
- [ ] **Step 3: Prepare the clean VM.** Run `tart clone ghcr.io/cirruslabs/macos-tahoe-vanilla:latest ledger-clean` and boot it. Copy the zip in, set `com.apple.quarantine` on it as a download would, and install Claude Code with its official installer. **Joe signs in to Claude Code inside the VM** (a login, so it's his); ask in the same message as the notary IDs if they're still pending.
- [ ] **Step 4: Run the checks in the VM** and record each with evidence (screenshot path or command output):
  1. The app opens from the quarantined zip with no Gatekeeper block.
  2. Register service: the status text and the Login Items approval flow work, and after approval `/health` answers.
  3. The title shows quota with **no Keychain dialog**.
  4. Dashboard: `GET ok` and `POST ok`.
  5. Sign in: run `claude auth logout` in the VM, click Sign in, the browser flow completes, and the title returns to quota on the next poll.
  6. Keychain after a refresh: leave the VM running until the access token expires (check `expiresAt` in the credentials JSON). Run `claude -p "hi"` in the VM so Claude Code refreshes the token, then confirm `/quota` still reads it with no dialog.
- [ ] **Step 5: Write the verdict.** GO when 1 to 6 pass, either directly or through the fallback the spec names (the WKScriptMessageHandler bridge, or the PTY code field). NO-GO when signing or the Keychain fails with no fallback. The spec sends a NO-GO back to Joe before anyone builds approach 2. Commit `docs(spike): phase 0 results`, and push.

## After this plan

If the verdict is GO: write the phase 1 plan (move the service onto the socket and the new quota path, the real menu bar and dropdown, the Joe cutover). If it is NO-GO: report to Joe with the failing claim, the evidence, and the options.
