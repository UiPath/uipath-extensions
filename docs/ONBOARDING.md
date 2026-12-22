# Onboarding

<!-- verified-at: 01d8eddefaed1e391092c896d468982b53137c15 -->

If you only publish a node, skip this page and start at [Part 1 of CONTRIBUTING.md](CONTRIBUTING.md#part-1-node-publishers).

This page gets you from a fresh clone to a green local run. It covers the tools, the first commands, and the checks CI runs. For what the tests prove, read [TESTABILITY.md](TESTABILITY.md). To register a node, read [CONTRIBUTING.md](CONTRIBUTING.md). That page also covers the icon and manifest limits, the allowed `node:` imports, several operations in one node, files and attachments, and running `uip` in parallel or in scripts.

## 1. Prerequisites

You need Node 22.12 or newer, git and npm. `package.json::"engines"` sets the Node floor as `engines.node`, and [AGENTS.md](../AGENTS.md) repeats it under Commands.

No registry token is needed for `npm ci`. This repo has no `.npmrc`.

Node 22.18.0 turned on type stripping by default, as the [release notes](https://nodejs.org/en/blog/release/v22.18.0) say. Below 22.18 a `.ts` script needs `node --experimental-strip-types`. Without the flag, Node 22.12.0 stops with `ERR_UNKNOWN_FILE_EXTENSION`. Every workflow step that runs a script passes the flag, for example `.github/workflows/gate.yml::"node --experimental-strip-types scripts/select.ts"`.

## 2. Quick start

Run these from the repo root.

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

Every command exits 0 on a clean checkout. Together they took about 8 seconds on 2026-11-10 with a warm npm cache.

These commands were run on Node 22.12.0 and on Node 26.13.0.

On macOS, `npm ci` may print this warning for `fsevents`. It is expected.

```text
npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
```

`npm run lint` runs `biome check .`, which also formats Markdown. After you edit a doc, run `node_modules/.bin/biome check --write <file>` first.

## 3. Run one test

```sh
npx vitest run tests/select.test.ts
```

Use the same form for any file in `tests/`.

## 4. The index build

The index build is not in this repo, so this repo has no script that builds the index. `tests/wf-contract.test.ts` checks the symbols that the index build imports from this repo.

## 5. Library tests

`tests/library.test.ts` holds tests against the real gate library, and the last block of `tests/display.test.ts` checks that the display limits in `scripts/display.ts` equal the ones the library exports and that `version` in the pin file equals the version of the installed library. They run only when `GATE_LIBRARY_DIR` is set (`tests/library.test.ts::"the real gate library"`). The `verify` job sets it (`.github/workflows/ci.yml::"Link the installed gate library"`).

The library is the dependency `@uipath/uipath-extensions-gates`, so `npm ci` installs it. Link it into a folder that holds `packages/gates`, and point the variable at that folder.

```sh
npm ci --ignore-scripts
lib=$(mktemp -d)
mkdir "$lib/packages"
ln -s "$PWD/node_modules/@uipath/uipath-extensions-gates" "$lib/packages/gates"
GATE_LIBRARY_DIR="$lib" npm test
```

The loader reads `packages/gates/dist` of the [`@uipath/uipath-extensions-gates`](https://www.npmjs.com/package/@uipath/uipath-extensions-gates) source from that directory (`scripts/library.ts::loadLibrary`).

## 6. Lint workflows

CI lints the workflow files with `actionlint` and `zizmor` before any Node step (`.github/workflows/ci.yml::"Install actionlint"` and `.github/workflows/ci.yml::"zizmorcore/zizmor-action"`).

- `actionlint` is installed from a pinned release and checked against a sha-256 (`.github/workflows/ci.yml::"Install actionlint"`). CI then runs `actionlint` with no arguments (`.github/workflows/ci.yml::"run: actionlint"`).
- `zizmor` runs through the zizmorcore/zizmor-action step with a pinned `version`, `online-audits: true` and `min-severity: medium` (`.github/workflows/ci.yml::"zizmorcore/zizmor-action"`). The online audits (`impostor-commit`, `ref-confusion`, `known-vulnerable-actions`, `stale-action-refs` and `ref-version-mismatch`) use the workflow token to check each pinned action against its real repository. To run them locally, set `GH_TOKEN`, for example `GH_TOKEN=$(gh auth token) zizmor --min-severity medium .github/`; without a token zizmor skips them.

Use the versions in that file when you run either tool yourself. A person moves the pins, and [AGENTS.md](../AGENTS.md) says how.

## 7. Pull request flow

Open the pull request as a draft and never push to `main`. Fill in `.github/PULL_REQUEST_TEMPLATE.md`. Every CI step must pass before you push. The `verify` job runs the Quick start commands and then `.github/workflows/ci.yml::"scripts/check-skips.ts"`, which fails the job on a skipped test that is not on `scripts/skips.allowlist.txt` ([TESTABILITY.md](TESTABILITY.md) section 3).

Commit subjects follow Conventional Commits, `type(scope): subject`, 120 characters at most. CI runs commitlint with `commitlint.config.mjs` on every commit of the pull request and on its title. A squash merge appends the pull request number after the check, so the subject on `main` is longer than the one CI saw. The history shows it, for example `(#24)`.

The full rule list is in [AGENTS.md](../AGENTS.md). For a change to a workflow or to policy, read its Workflows and policy section first.

## 8. Ownership

`CODEOWNERS` gives every path to `@UiPath/maestro-dlg-backend` and the connector folders `nodes/*/connectors/` to `@UiPath/integration-service-shield`. [REVIEW.md](REVIEW.md) states who reviews a node pull request.
