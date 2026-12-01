# Phase 0 spike results

Verdict: **pending** one check (Keychain read after a token refresh). Every other check passed.

The spike answers one question: can a signed Swift menu bar app, with a compiled Bun service inside it, ship to a clean Mac without tripping any security prompt? The checks come from "Spike first" in `docs/specs/2026-12-01-claude-ledger-design.md`.

## Where it ran

- Developer machine: Joe's account, macOS 26.5.2, Bun 1.4.4.
- Clean machine: a fresh second macOS account (`test-user`) on the same Mac. Claude Code 2.1.333 was installed by its official installer and signed in through the browser. The app was installed from the notarized zip with a `com.apple.quarantine` attribute, as a browser download would leave it. A VM was not used because the disk had 18 GiB free.
- Test driver: `check.sh`, run by Joe in the `test-user` GUI session. Raw output: `results-20261201-072058.txt`.

## Results

| Check | Result | Evidence |
| --- | --- | --- |
| Compiled service runs under hardened runtime | Pass | Empty entitlements, 300 of 300 `/health` requests. One light workload, so phase 1 re-tests under real ingest before the releasing-software skill changes. |
| Notarization | Pass | Submission f2388ce4-eb7e-4575-8a9c-3da3b05738c9 Accepted and stapled. |
| Gatekeeper on a quarantined download | Pass | `spctl`: accepted, source=Notarized Developer ID. |
| Service registers and launches through `SMAppService` | Pass | After Register service, launchd showed `state = running`, never exited, and `/health` answered on the socket. This proves launch on registration only. Start at login was not tested, and the app ran from an App Translocation path (see findings). Both move to phase 1. |
| Login Items approval flow | Not tested | `check.sh` did not record whether registration returned `enabled` or `requiresApproval`, so the approval screen was never exercised live. Phase 1 tests it. |
| Keychain read on a fresh install, no prompt | Pass | `/quota` returned 5h 23%, weekly 22%. Joe saw no password or Keychain dialog. |
| Menu bar title shows quota | Pass | Joe confirmed. |
| `fetch()` to the custom scheme, GET and JSON POST | Pass | Dashboard showed "GET ok" and "POST ok". The `WKScriptMessageHandler` fallback is not needed. |
| Missing credentials are reported, not crashed on | Pass | After `claude auth logout`, `/quota` returned `{"state":"no-credentials"}`. |
| Sign in button completes `claude auth login` | Pass | `claude auth status` exit 0 afterwards. `/quota` recovered with the same service process (no restart). No dialog. Which path completed it was not recorded: the plain child process, or the pseudo-terminal fallback with a pasted code. The fallback's trigger matches "Paste code here if prompted", which may appear in normal output, so it may fire every time. Phase 1 logs the path before deciding whether to ship the fallback. |
| Keychain read after Claude Code refreshes the token | Pending | `refresh-now.sh` marks the stored token expired, runs `claude -p` so Claude Code refreshes it, then reads `/quota` twice. How to read the result: `no-credentials` means the service's Keychain read failed (NO-GO). `ok`, `expired` or `unavailable: HTTP 429` mean the read worked, since the service only reaches the endpoint after reading a token. No answer after the full 10 seconds means a dialog blocked the read (NO-GO). The script also reads the item itself through `/usr/bin/security`, the same caller as the service, so a "yes" to the dialog question is NO-GO whichever process raised it. The script must also report that Claude Code changed the token; if it did not, the check is inconclusive. |

## Findings to carry into phase 1

- The five entitlements in the releasing-software skill were not needed by this binary. Re-test under real load before changing the skill.
- The service re-reads the Keychain on each request, so sign-in and sign-out take effect without a restart. Keep that behavior.
- The usage endpoint rate-limits. The spike app polls `/quota` every 30 seconds and the service calls the endpoint on every request, so by 07:57, about 30 minutes after launch, it returned `HTTP 429`. The spec's 5-minute poll stands. Phase 1 adds what the spec leaves out: the service caches the last reading, honors `Retry-After`, backs off on 429, and shows the last good value marked stale instead of "unavailable".
- In `test-user` the app ran from an App Translocation path (`/private/var/folders/.../AppTranslocation/...`) because the quarantined bundle was opened in place, not moved by Finder. The login agent still registered and ran. Phase 1 checks that the agent survives logout and reboot when registered from a translocated launch, and has the app ask the user to move itself to Applications when it detects translocation.
- Developer-only prompts seen on Joe's account: the codesign key-access dialog (answered Always Allow) and two `sfltool` admin dialogs caused by an agent command, since banned. Neither appears for users.
- Testing a token refresh never needs a real expiry wait (about 7.5 hours). Set `expiresAt` to 0 in the test account's Keychain item and run `claude -p`, as `refresh-now.sh` does.
