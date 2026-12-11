# Onboarding

This guide ships with the starter folder. Keep it, edit it, or delete this `docs/` folder in your copy.

This guide takes you from the template to a registration pull request. You run `init`, `upload`, `run` and `submit`.

## Prerequisites

- Node 22.18 or newer (`engines` in `package.json`).
- git and npm.
- No registry token. Every package in the lockfile comes from the public npm registry, so `npm ci` needs no `~/.npmrc` entry.
- `uip` (`@uipath/cli`) on the PATH, for `npm run pack` and for `uip extension validate`, `init`, `upload`, `run` and `submit`. Use a `uip` release that has the `extension` tool and its `run` command. `upload` and `run` also need a `uip login` session. No `uip extension` command logs in for you.
- `gh` signed in (`gh auth login`), for `submit`. An account that cannot push to the index repo uses its own fork, and only when the index repo is public.

## Start a node

You need no repository of your own. `submit` reads the files in the folder and opens its pull request through the GitHub API. You can keep the node in a git repo.

Either of these gives you a node folder.

- Copy this folder. `uipath-extensions.json`, `functions/cleanRecord.ts`, `fixtures/` and `tests/` hold the sample node, Text Cleanup. Edit them in place for your node. Keep the code in `functions/`, because the gates accept node code only in `functions/` and `maestro/`.
- Run `uip function new <name>`, then `uip extension init` in the new folder. `init` asks for the publisher, the node name, the display name, the icon, the license and the tags, and on `--yes` it takes the defaults. It sets the package name to `uipath-extensions.<publisher>.<name>` and adds `uipath-extensions.json`, `assets/icon.png` and the starter fixture `fixtures/example.json`. It does not copy this template and adds no release workflow. Off a terminal, pass `--id <publisher>.<name>` to name the node.

To turn the sample into your node:

1. In `uipath-extensions.json`, set `display.label`, `display.description` and the operation name and description. The template has no `repository` key, because the node has no author repo. Set the `name` in `package.json` to `uipath-extensions.<publisher>.<name>`, which decides the folder of the node in the index ([Submit](#submit) shows the layout). Then regenerate `package-lock.json` with the command in `AGENTS.md`, because the lockfile repeats that name.
2. In `functions/cleanRecord.ts`, write the function and declare its `input` and `output` as JSON Schema literals, with a description on every input property. Keep the file name, the `name` in `defineFunction` and the key under `functions` in `uipath.json` in step with the operation name.
3. Replace the fixtures in `fixtures/` and the tests in `tests/`.
4. Replace `README.md` with `README_TEMPLATE.md`, filled in for your node, and delete `README_TEMPLATE.md`. Remove its `README_TEMPLATE.md` entry from `packOptions` in `uipath.json`.

## Quick start

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run validate
```

Every command exits 0 on a fresh clone. The first four also run in CI on every pull request.

npm may print a warning about install scripts of `fsevents` on macOS. It is not an error.

`npm run validate` packs the node, prints one line per gate and leaves `uipath-extensions.json` as it was. The completed manifest, with the schemas from the function, exists only inside the nupkg. A gate that prints `skipped` has checked nothing. [TESTABILITY.md](TESTABILITY.md) says which checks only `upload`, `run` and the index CI can run.

## Run one test

```bash
npx vitest run tests/fixtures.test.ts
```

## Pack locally

`npm run pack` needs `uip` on the PATH. `uip` adds a `projectId` to `uipath.json` whenever it packs, which `npm run validate` and `upload` also do, so do not commit that change.

## Test with upload and run

```bash
uip extension upload
uip extension run --input '{"text":" Hello world "}'
```

`upload` packs the node under the version `<version>-dev.<UTC time>`, uploads it to your personal workspace feed and creates or updates the release `<publisher>__<name>__dev`. It prints a destination block that says where the package went. It starts no job. It never writes to GitHub or to the index.

- `--feed-id <id>` skips the lookup of the personal workspace feed.

`run` starts a job for the dev build that `upload` left in your personal workspace and waits for it. It prints the job state and output, and reports a failure unless the job is `Successful`.

- `--input '<json>'` sets the job input. The default is `{}`, which the sample rejects because its `text` field is required.
- `--timeout <seconds>` sets how long it waits for the job. The default is 300.

Each upload leaves one more version in the feed. When the upload makes Orchestrator create a second process named after the package id, `upload` prints a note with the command that removes it. Use the `__dev` release.

Older `uip` releases have no `run` command. They start the job with `uip extension upload --run`, and `--input` goes to `upload`.

## Submit

Bump the version for every later version, because `submit` refuses a version that is already in the index. `uip extension submit --bump <patch|minor|major>` sets the version in `package.json` and `package-lock.json` to the next one after the newest in the index, then submits. A dry run or a failed submit puts both files back. `submit` reads the version from `package.json`, because the template has no `version` key.

`submit` runs `validate` first and stops when a gate fails. Run this from the node folder with `gh` signed in. Add `--dry-run` to print the plan and write nothing.

```bash
uip extension submit --security-contact <email>
```

`--security-contact` is needed for a first registration and replaces the stored contact on a later version. The command runs its checks and picks where the branch goes (the index repo, or your own fork when the index repo is public) before it writes. Then it makes one commit on top of the default branch of the index repo, pushes it as the branch `register/<publisher>__<name>` to the index repo or to your fork, and opens a pull request on the index repo from the index template. The commit holds the node files and `registration.yaml` with the new version as a `listed` entry. A first registration also carries `maintainers` with the signed-in account. It also tries to add the `registration` label and warns when it cannot.

The folder of the node is `nodes/<publisher>/functions/<name>/` for a function such as this one. That needs a `uip` that bundles SDK 0.1.36 or later. An older SDK writes `nodes/<publisher>/<name>/`, and the index refuses that pull request. The `registration.yaml` path in the `--dry-run` output shows the folder. [Create a node](https://github.com/UiPath/uipath-extensions/blob/main/docs/CONTRIBUTING.md#create-a-node) says how to read the SDK version.

`submit` sends only the allow list in [AGENTS.md](../AGENTS.md) under Submit, and it prints the local files it left out. Any other file stops it and is named, so delete `README_TEMPLATE.md` first. [ARCHITECTURE.md](ARCHITECTURE.md) says why `entry-points.json` and `bindings_v2.json` can stay in the folder. When you already have an open registration pull request for the node, `submit` updates it in place.

The index CI packs the folder and runs the gates on the pull request, and people review it. The index [CONTRIBUTING.md](https://github.com/UiPath/uipath-extensions/blob/main/docs/CONTRIBUTING.md) lists what the gates check and what to do when one fails. The listing shows a version only after that pull request merges.

## Pull request flow

Commit subjects follow Conventional Commits, as `AGENTS.md` states under Conventions, and the `commitlint.config.mjs` of the index repo holds the rules. CI checks every commit of the pull request and its title. A failure shows on the pull request. Open pull requests as drafts and never push to `main`.

Before you open one, answer the checklist at the end of [AGENTS.md](../AGENTS.md).
