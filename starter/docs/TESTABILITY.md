# Testability

This guide ships with the starter folder. Keep it, edit it, or delete this `docs/` folder in your copy.

A green local run does not prove the registration pull request will pass, because some checks only run in the index CI or in a real workspace.

## Layers

| Layer              | Command                   | Source                    | What it proves                                                                                                                                                                                   |
| ------------------ | ------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fixture tests      | `npm test`                | `tests/fixtures.test.ts`  | Every fixture behaves as its file says, and at least one fixture must pass.                                                                                                                      |
| Node template test | `npm test`                | `tests/node.test.ts`      | The template names the operation of the function, `package.json` carries the package id, and `uipath.json` registers the function of the operation. The function describes every input property. |
| Typecheck          | `npm run typecheck`       | `tsconfig.typecheck.json` | `functions` and `tests` compile.                                                                                                                                                                 |
| Lint               | `npm run lint`            | `biome.json`              | Biome passes on code, Markdown and JSON.                                                                                                                                                         |
| Local gates        | `npm run validate`        | `uip extension`           | The source passes every gate that a local run can evaluate.                                                                                                                                      |
| Upload and run     | `uip extension run`       | `uip extension`           | After `uip extension upload`, the packed node runs as a job in your personal workspace and returns its output.                                                                                   |
| Index gates        | registration pull request | the index repo CI         | The packed nupkg passes the gates that need it, and people review the folder.                                                                                                                    |

## The fixture rule

`fixtures/*.json` are test cases (`AGENTS.md`). The test tries the `text` `pattern` from the input schema in `functions/cleanRecord.ts` on every `input`. A `<name>.fault.json` file must fail that pattern and make `cleanText` throw. Every other file must match the pattern and make `cleanText` return its `output` (`tests/fixtures.test.ts`).

Each fixture names its `operation`, and the test checks that the template lists it. The index gate checks a fixture against the manifest schemas only and runs no node code, so a `.fault.json` fixture must break the input schema or the output schema, not only make the handler throw. That is why the `text` schema in `functions/cleanRecord.ts` has a `pattern` that rejects whitespace-only text.

The local test checks the `pattern` and nothing else in the schema. A fault fixture that breaks the input another way, such as a missing `text` or a wrong type, fails the local test even though the index gate would reject it. Extend the test if you need such cases.

The test reads the folder, so a new fixture needs no code change. It reads the schema of the one function, and the SDK supports one operation per node in this release.

## What `validate` checks

`npm run validate` loads `uipath-extensions.json`, packs the node with `uip function pack` and runs the gates in local mode on the package. It needs `uip` on the PATH. It exits 1 when a gate fails.

A gate prints `skipped` when an input it needs is missing locally. A skipped gate has checked nothing, and `AGENTS.md` says so. These skips matter most.

- `fixtures` skips because no fixture runner is wired into `validate`. `tests/fixtures.test.ts` is the only local check of your fixtures.
- `package-id`, `dependency-tree`, `schema-diff` and `license-cve` skip because they need the index repo, a package registry client or a vulnerability scanner. The index CI runs them.
- `release`, `attestation` and `identity-match` skip because they look up an author repo and its release. A node that you submit as a folder has neither, and the SDK `source` mode skips them too.

## What only CI can check

- The packed nupkg of the folder that `submit` sends. `npm run validate`, `npm run pack` and `upload` pack your working copy, which holds files that `submit` does not send, so the index CI can still see a different package.
- The workflows and the commit messages. These checks now run in the index repo, not in this folder. Its CI runs `actionlint`, `zizmor` and commitlint on a pull request, and runs lint, typecheck and `npm test` of this folder, but not `validate`, which needs `uip`.
- The gate library version. `npm run validate` uses the gate library that your `uip` carries, and `uip extension validate` prints it as `GateLibraryVersion`. The index CI installs the version that `PACK_TOOLING` in its `scripts/pack-node.ts` pins. The two versions are independent, so a local pass can differ from the index run.

`upload` followed by `run` runs the function as a job in your personal workspace, which the tests do not. The tests call `cleanText` directly, so they do not cover the Functions runtime. Nothing local covers the registration checks in the index repo. `submit` runs the local gates only, and the index CI runs the ones that need the nupkg.

## Add a fixture

1. Add `fixtures/<name>.json` with the `operation` name, an `input` object and an `output` object for a passing case.
2. Add `fixtures/<name>.fault.json` with the `operation` name and only an `input` object that the input schema rejects.
3. Run `npx vitest run tests/fixtures.test.ts`.

## Add a test

Put a `<name>.test.ts` file in `tests/`. vitest runs it, and `npm run typecheck` compiles it.

When you rename the operation, update `uipath-extensions.json`, the `name` in `defineFunction` and the `functions` key in `uipath.json` together. `tests/node.test.ts` fails when they differ, and it also checks the path value in `uipath.json`.
