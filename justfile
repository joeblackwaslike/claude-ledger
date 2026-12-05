default:
  @just --list

install:
  pnpm install

check:
  pnpm check

test:
  pnpm test

lint-fix:
  pnpm lint:fix

lint-eslint:
  pnpm --filter quota-ledger lint:eslint

app-build:
  swift build --package-path src/app

app-package:
  bash scripts/build-app.sh

install-local:
  bash scripts/install-local.sh

docs:
  pnpm docs:start

docs-build:
  pnpm docs:build

clean:
  rm -rf dist site/build site/.docusaurus src/app/.build
