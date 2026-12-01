# Quota ledger UI: mockups and prototypes

The approved inspection UI for the quota ledger: the session timeline and the startup breakdown. Saved here on 2026-12-01 so the design survives until the app gets its own repo. The written design is [the startup tab spec](../../superpowers/specs/2026-11-30-startup-tab-design.md), approved 2026-12-01 and not yet built.

## What Joe approved

- `mockups/startup-approved-final.html` is the approved startup breakdown for session 7e1c3a56. It has four listings: skills, commands, agents and deferred tools, each counted on its own.
- The timeline page from `prototype/timeline/` is the base for the Timeline tab. Startup becomes a second tab on the same page and shares its controls.

## Mockups

Open any file directly in a browser. The comparison pages load their two sides from this folder.

| File | What it shows |
|---|---|
| `startup-approved-final.html` | Final approved breakdown |
| `startup-7e1c3a56-four-listings.html`, `startup-7e1c3a56-approved.html` | The approved version and the one before it |
| `compare-four-listings.html`, `full-page-listings-compare.html` | Side-by-side pages used to pick the four-listings layout |
| `listings-card-*.html` | Earlier options for the listings card |
| `startup-7e1c3a56-*.html` | Other iterations on the same session (old style, with subagent, new listings) |
| `startup-fed9a4e3.html`, `startup-grouped.html` | The first startup profile, from Nov 23 |
| `startup-after-cleanup.html`, `compare-old-new*.html`, `compare-same-session.html` | Before and after the skills cleanup that cut startup from 130,998 to 83,455 tokens |
| `comparison-template.html` | Template for the future week-over-week comparison view (ticket agent-harness-an9) |

## Prototype code

Throwaway Bun scripts that produced the mockups. The spec ports them into the service.

- `prototype/timeline/timeline.ts DB FROM TO PROJECT` reads the ledger and writes `timeline.json`. `gen-timeline.ts SRC DATA OUT DETAIL` inlines it with `timeline-client.js` into one HTML page. The generated page was 15 MB, so it is not saved; rerun the two scripts against `~/.claude/quota-ledger/ledger.db` to rebuild it.
- `prototype/startup/count-startup.ts TRANSCRIPT` rebuilds a session's first request and counts each piece with the `count_tokens` endpoint. `gen-profile.ts` renders the breakdown page from that output. `data/` holds the counts behind the mockups.
- The listing-split rules from the lost `split-kinds.ts` are written into the spec.

Earlier designs (popover, incidents, fix flow, dashboard) are in `mockups/earlier/`. Every decision so far is listed in [DECISIONS.md](DECISIONS.md).
