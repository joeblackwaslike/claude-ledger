# Claude Ledger

Claude Ledger is a macOS menu bar app for people who use Claude Code on a Pro, Max or Ultra subscription. It shows how much quota is left and where the rest went. The dashboard behind it has a timeline of every session, subagent and API call, plus a breakdown of what each session loads before you type anything. It also catches runaway `claude` processes and sudden spending spikes before the quota runs out.

Status: pre-release and private. `src/service/` holds the Bun service that reads Claude Code transcripts and keeps the ledger. The design is in `docs/specs/`, the plan in `docs/plans/`, and the approved UI mockups in `docs/ui/`.
