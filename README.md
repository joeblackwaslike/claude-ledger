# Claude Ledger

A macOS menu bar app that shows how much Claude Code quota is left and where the rest went.

[![CI](https://github.com/joeblackwaslike/claude-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/joeblackwaslike/claude-ledger/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![macOS 13+](https://img.shields.io/badge/macOS-13%2B-lightgrey?style=flat-square)](src/app/Package.swift)

[Install](#install) · [What it does](#what-it-does) · [How it works](#how-it-works) · [Privacy](#privacy) · [Roadmap](docs/ROADMAP.md)

> [!WARNING]
> Pre-release. There is no download, Homebrew cask or signed release yet, so you build it from source.

## Install

You need macOS 13 or later, the Swift 6 toolchain, Node 22, [pnpm](https://pnpm.io), [just](https://just.systems), and Bun at the version in [src/service/.bun-version](src/service/.bun-version).

```bash
git clone https://github.com/joeblackwaslike/claude-ledger.git
cd claude-ledger
pnpm install
just app-package
```

That builds `dist/Claude Ledger.app` with development bundle ids. Release builds are signed and notarized by [scripts/sign-notarize.sh](scripts/sign-notarize.sh).

## What it does

A quota percentage tells you how much is gone, not why. Claude Ledger records where it went.

| Percentage alone | Claude Ledger |
| --- | --- |
| How much of the 5-hour and weekly limits you used | The same in the menu bar, with burn rate and a budget target for the week |
| Nothing about where it went | Every transcript call with exact tokens, attributed to project, session, subagent, model and tool |
| Nothing about what a session loads before you type | A Startup page that breaks down the system prompt, tools, skills, hooks and instruction files, checked against the recorded request |
| Nothing until the limit is hit | Alerts for pace, the 5-hour window, a runaway rate against your own p95, fan-out, repeated tool calls and source spikes |

Settings changes the Startup page suggests are applied only after you confirm them, with a backup and an Undo log.

## How it works

```mermaid
flowchart LR
    T[Claude Code transcripts] --> S[Bun service]
    Q[Anthropic quota API] --> S
    S --> D[(ledger database)]
    S -- local socket --> M[Menu bar app]
    S -- local socket --> W[Dashboard]
```

The service reads transcripts under `~/.claude/projects`, polls your quota about every five minutes, and keeps the ledger. The Swift menu bar app and the dashboard talk to the service over a local socket.

## Status

Built today:

- Menu bar title and dropdown with meters, burn rate and projects
- The ledger and its alerts
- The Startup page and its text views
- Sign-in, signing and notarization, and the import of the old `ledger.db`

Not built yet:

- Timeline, Quota and Incidents pages
- Pausing a runaway process tree
- First-run setup flow
- Homebrew cask

Every spec feature, with its status and tracker issue, is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Privacy

> [!NOTE]
> Everything stays on your Mac. The only network calls go to Anthropic: your quota about every five minutes, and token counts for the configuration blocks of a session when you open its Startup page. Your prompts are never sent. See [PRIVACY.md](PRIVACY.md).

<details>
<summary><b>Repository layout and development</b></summary>

| Path | Contents |
| --- | --- |
| `src/service/` | Bun service, transcript parser, ledger and dashboard web bundle |
| `src/app/` | Swift menu bar app |
| `docs/specs/`, `docs/plans/` | Design specs and implementation plans |
| `docs/ui/` | Approved UI mockups and decisions |
| `scripts/` | App bundling, signing and install scripts |

```bash
just check      # lint, typecheck and tests for the service
just test
swift test --package-path src/app
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE).

</details>
