# Testability

<!-- verified-at: 8296efb809865e0803a2ceb79dc3d3148ea02579 -->

This page says what the tests in this repo prove, what they cannot prove, and how to add one. For the rules an agent must follow, read [AGENTS.md](../AGENTS.md). To set up a checkout, read [ONBOARDING.md](ONBOARDING.md). For the pull request rules, read [CONTRIBUTING.md](CONTRIBUTING.md).

The root suite runs with `npm test` (`vitest run`). To run one file from that suite, use `npx vitest run tests/registration.schema.test.ts`. Node tests and starter tests have their own CI steps.

## 1. Layers

| Layer                        | Files                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration schema fixtures | `tests/registration.schema.test.ts`, `tests/fixtures/registration/valid`, `tests/fixtures/registration/rejected`, `schemas/registration.schema.json`, `scripts/validate-registration.ts` |
| Script unit tests            | `tests/<script>.test.ts` for the script it covers, for example `tests/select.test.ts` for `scripts/select.ts`. Fakes live in `tests/fake-api.ts` and `tests/helpers/fake-store.ts`       |
| Workflow policy              | `tests/workflow-policy.ts` holds the rules. `tests/workflow-policy.test.ts` runs them on the committed workflows and on mutated copies                                                   |
| Index build tests            | Not in this repo. `tests/wf-contract.test.ts` checks the symbols that the index build imports                                                                                            |
| Node tests                   | Each node folder holds its own tests. `npm test` of this repo does not run them. The `node-tests` job of `.github/workflows/ci.yml` runs `testNode` in `scripts/pack-node.ts`            |
| Gate library                 | `tests/library.test.ts`, with `tests/run-source-gate.test.ts` and `tests/run-gates.test.ts` for the runner around it                                                                     |
| Commit message config        | `tests/commitlint-config.test.ts`                                                                                                                                                        |
| Committed policy files       | `tests/committed-policy.test.ts`, and the seed list checks at `tests/registration.schema.test.ts::"policy/reserved-names.yaml reserves uipath and its product names"`                    |

## 2. What each layer proves

- **Registration schema.** Each file in `valid` passes `validateRegistration`. Each file in `rejected` fails with the message that its name promises. The map is `tests/registration.schema.test.ts::rejected` and the check that the map and the directory list the same files is `tests/registration.schema.test.ts::"has a rejection expectation for every rejected fixture"`.
- **Script unit tests.** The logic of a script gives the right result against a scripted answer from GitHub. `tests/fake-api.ts::fakeApi` answers only the routes a test lists, throws a 404 for any other route, and records every write in `calls`, so a test can assert on the writes a script made and on the ones it did not make.
- **Workflow policy.** The committed YAML under `.github/workflows` passes the rules in `tests/workflow-policy.ts`, and each rule fails when a copy of the YAML breaks it. [AGENTS.md](../AGENTS.md) lists what the rules reject.
- **Index build tests.** They do not run here. `tests/wf-contract.test.ts` fails when a symbol that the index build imports is renamed or removed.
- **Node tests.** The `node-tests` job tests the changed node with no token and a minimal environment. TypeScript functions run `npm test --ignore-scripts`. Connectors get a JavaScript syntax check. Python agents with top-level tests run pytest. Python functions run top-level `test_*.py` and `*_test.py` as standalone scripts. Put assertions at module level or invoke them from an `if __name__ == "__main__":` block so running the script executes the checks. A nonzero exit fails the job.
- **Connector contracts.** The root suite runs `tests/connector-contracts.test.ts` with simulated HTTP responses. It checks the Airtable base and table picker mapping, the Langfuse project object and score conversion, the delete and upsert guards of Qdrant, the page and data source ids of Notion, and provider errors. The test runs only files whose bytes match their reviewed digest. A node pull request can change only its own folder, so it cannot update a digest. When a reviewed file changes, the suite leaves that connector's behavioral tests out of the run and lists the affected files in the test log and the GitHub Actions job summary. The other contracts still run. After the node pull request merges, a maintainer reviews the full source and updates the digest and the contract in a pull request that changes no node folder. Real connections, picker refresh and downstream field access still require a Flow run.
- **The starter folder.** The tests of `starter/` are its own, and `npm test` of this repo does not run them. The `starter` job of `.github/workflows/ci.yml` installs the starter lockfile and runs its lint, typecheck and tests with no token. `tests/workflow-policy.ts::starterProblems` holds the job to that shape.
- **Gate library.** `loadLibrary` merges the built modules of a library checkout (`tests/library.test.ts::"merges the exports of the four built modules"`). The real-library block adds a check that the real build exports what `scripts/library.ts` reads, runs the index gates in `source` mode through this repo's clients, and applies the committed dependency allow list.
- **Commit message config.** The test imports `commitlint.config.mjs` and calls only its `ignores` predicates. The `Register <node> <version>` titles of the `uip extension submit` command, the `feat(index): list <node> <version>` titles and a dependency bump title must be skipped. Near misses such as a trailing word or a two-part version must not be skipped, and neither must an `Approve <node> <version>` title, which nothing writes any more. It does not run commitlint and does not check the `rules`. CI does that in the `Lint commit messages` and `Lint pull request title` steps (`.github/workflows/ci.yml::"Lint commit messages"` and `.github/workflows/ci.yml::"Lint pull request title"`).
- **Committed policy files.** The files under `policy` that the tests name contain the entries that other code relies on.

## 3. Skipped tests

Four test files read the real gate library, and they need `GATE_LIBRARY_DIR` to name a folder that holds it at `packages/gates`. The real gate library block in `tests/library.test.ts::"the real gate library"`, the last block of `tests/display.test.ts` (it compares the display limits of `scripts/display.ts` with the ones the pinned gate library exports) and the two library cases of `tests/connector-node.test.ts` are only registered when the variable is set, so they are neither run nor skipped without it. `tests/python-function.e2e.test.ts` skips instead. The `verify` job links the installed package and sets the variable, so it runs all of them and then `npm run docs:check`, which fails when the limits table in `docs/CONTRIBUTING.md` differs from the `GATE_LIMITS` of that library.

The `verify` job fails on any skipped test that is not on `scripts/skips.allowlist.txt`, and on any entry there that no longer skips, so a new skip needs a line and a reason in that file.

[ONBOARDING.md](ONBOARDING.md) section 5 says how to run them.

## 4. Not covered

- **The GitHub runtime.** No test starts a workflow. Whether `workflow_run` fires, what token a job really receives, and how GitHub treats a concurrency group are outside the tests. They read YAML files in the checkout and nothing else. [AGENTS.md](../AGENTS.md) says GitHub runs the default branch copy of a `workflow_run` workflow, so a pull request that edits `gate.yml` cannot run its own change through that workflow.
- **Shell inside `run:` blocks.** Policy tests read the text of a `run:` step and check which command it starts. They never execute it. `actionlint` and `zizmor` lint the workflows statically in `.github/workflows/ci.yml::"run: actionlint"` and `.github/workflows/ci.yml::"zizmorcore/zizmor-action"`.
- **Environments, secrets, variables and settings.** No test reads them. A workflow that names an environment passes the policy even when the environment does not exist. Branch protection is a repository setting, and no test reads it.
- **Untested node behavior.** TypeScript nodes without a `test` script and Python nodes without a discovered top-level test are skipped. Connector syntax checks do not run scripts or authenticate to a service. A valid fixture or successful package check does not record a Flow run.
- **The index build.** It runs outside this repo. No test here checks its output.
- **Real registries and releases.** Script tests use fakes. Only a real run shows how GitHub Packages, npm or the release API behave.

## 5. Adding a test

**A registration rule.**

1. Change `schemas/registration.schema.json`, or `scripts/validate-registration.ts` for a rule that a schema cannot express.
2. Add a file to `tests/fixtures/registration/rejected` that holds one defect only.
3. Add its entry to the `rejected` map at `tests/registration.schema.test.ts::rejected`, with the exact message that the defect must produce.
4. Add a file to `tests/fixtures/registration/valid` at the edge of the rule.
5. Run `npx vitest run tests/registration.schema.test.ts`. The completeness check at `tests/registration.schema.test.ts::"has a rejection expectation for every rejected fixture"` fails when a fixture has no map entry or an entry has no fixture.

**A workflow job or a rule about one.**

1. Edit the workflow under `.github/workflows`.
2. Add the rule to `tests/workflow-policy.ts::gateProblems` or, for `ci.yml`, `tests/workflow-policy.ts::ciProblems`. The job list of `gate.yml` is pinned in `tests/workflow-policy.ts::GATE_JOBS`, so a new job there fails until you extend it.
3. Add a case to `tests/workflow-policy.test.ts`. Use `mutated` or `mutatedCi` (`tests/workflow-policy.test.ts::mutatedWith`). Each clones the committed workflow, applies your change and returns the problems, and the case asserts the exact message.
4. Run `npx vitest run tests/workflow-policy.test.ts`. The committed workflows must still pass, and the mutated copy must fail.

**A script.**

1. Create or extend `tests/<script>.test.ts` next to the script it covers.
2. Build the GitHub answers with `fakeApi` from `tests/fake-api.ts`. The `registration` helper at `tests/fake-api.ts::registration` makes a registration file from a patch. Use `fakeStore` from `tests/helpers/fake-store.ts` for the release client.
3. Assert on the return value and on `calls`. List only the routes the script should read, so an unexpected read fails with a 404.

Python function cases live in `tests/kind.test.ts` (routing), `tests/run-source-gate.test.ts` (the gate run), `tests/pack-node.test.ts` (packing) and `tests/python-function.e2e.test.ts` (a fixture node end to end).

Agent cases live in `tests/run-source-gate.test.ts` under `an agent node`: an agent outside `nodes/uipath/` passes with no failed gate, every agent keeps `agent-parity` at `review`, and no node gets an `agent-tier` result.

## 6. Verifying a workflow change

1. Run `npx vitest run tests/workflow-policy.test.ts`, then `npm test`, `npm run lint` and `npm run typecheck`.
2. Open a draft pull request. The `verify` job (`.github/workflows/ci.yml::"verify:"`) runs `actionlint`, `zizmor` and the full test run, and the `node-tests` job runs the tests of a changed node.
3. For a change to a gate job, open a real node source pull request and watch it go through `.github/workflows/gate.yml`. The pull request that edits `gate.yml` runs the old copy, so this check happens after the change merges, or on a second pull request.

## 5. Verify a node in a real Flow

1. Upload a development build to a test workspace. Record its package ID and version. For a directory release, install and record that exact version.
2. Start a Flow from a manual trigger. Connect the extension and a downstream step that uses its output. Run Debug in Studio Web and VS Code and check the downstream value. Repeat with an invalid input or a sandbox connection you expect to fail.
3. In Executions, open the failed node and inspect its Incident, Inputs and Outputs. If the incident has an Orchestrator Job Key, use the job's **View Logs** action or run:

   ```sh
   uip or jobs logs <job-key> --limit 30 --output json
   ```

4. Record the environment, client build, package ID and version, expected and actual results, Flow instance ID and Job Key when available. Keep credentials, private document contents and customer values out of shared logs. Record single-step, full Flow and package checks as separate results.

For local Python development, put the virtual environment outside the node source folder with `UV_PROJECT_ENVIRONMENT`. The pack plan checks the source folder and rejects a local `.venv`.
