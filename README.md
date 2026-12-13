# uipath-extensions

Maestro extensions: community nodes built with the coded-function SDK.

This repository holds the approved community nodes. Each node is a source folder, `nodes/<publisher>/<kind>/<name>/`, where `<kind>` is `functions`, `agents` or `connectors`, with a `registration.yaml` that records the package id, the security contact and the approved versions. A node pull request is packed by CI and checked by a gate, and a code owner reviews it.

## Docs

- [Onboarding](docs/ONBOARDING.md): set up, run the checks and open a first pull request.
- [Testability](docs/TESTABILITY.md): what each test layer proves and what no test covers.
- [Contributing](docs/CONTRIBUTING.md): register a node, or change a policy file or a workflow.
- [Review process](docs/REVIEW.md): the steps from a node pull request to a published node, who approves, the AI review and outside submissions.
- [Starter](starter/README.md): a sample node folder to copy. It is its own npm project and is not a node of this repo.
- [AGENTS.md](AGENTS.md): the working rules for people and coding agents.

## Quick start

You need Node 22.12 or newer. Run these from the repo root.

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

- `npm run lint` runs Biome.
- `npm run typecheck` runs `tsc --noEmit`.
- `npm test` runs the schema and registration fixtures, the script tests and the workflow policy tests.

For the changed node folder, the `node-tests` job runs the TypeScript test script, runs discovered Python tests, or checks connector JavaScript syntax. See [Testability](docs/TESTABILITY.md) for the exact test routes and their limits.

## The index

The index build runs every hour, on manual dispatch, and right after a merge here that changes a `registration.yaml` file. `.github/workflows/publish-status.yml` starts that build and updates the status comment on the merged pull request, which goes from Merged to Publishing and then to Published or a failed or delayed step, with links to the runs. Before the merge, the same comment shows the step from the checks to the approval. A merge that edits node source files only does not start a build, so the next hourly run picks it up.

## Security

Report a vulnerability as [SECURITY.md](SECURITY.md) describes.

## License

UiPath's code in this repository is licensed under the Apache License 2.0 (see [LICENSE](LICENSE)). Each node under `nodes/<publisher>/<kind>/<name>/` belongs to its publisher and is licensed under the license named in the `license` field of its `uipath-extensions.json`. Every node under `nodes/uipath/` is Apache 2.0. We accept contributions only after the contributor accepts the UiPath Contributor License Agreement.
