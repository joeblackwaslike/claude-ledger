# Contributing

## Development Setup

```bash
git clone https://github.com/joeblackwaslike/claude-ledger
cd claude-ledger
pnpm install
```

## Workflow

1. Create a feature branch: `git checkout -b feat/my-feature`
2. Make your changes
3. Run checks: `pnpm check`
4. Run tests: `pnpm test`
5. Commit: `git commit -m "feat: my feature"`
6. Open a pull request

## Code Style

This project uses Biome for formatting and linting. Run `pnpm lint:fix` to auto-fix issues. ESLint strict is opt-in for now: `pnpm --filter quota-ledger lint:eslint`.
