# Review process

<!-- verified-at: e84d47a985cc766bd7b03803bc51e8a1964622fc -->

This page lists how a node pull request is reviewed before the node is published. `CODEOWNERS` names the code owner of each path.

## Steps

A node pull request adds or changes one folder, `nodes/<publisher>/<kind>/<name>/` with the kind folder `functions`, `agents` or `connectors`. A pull request that changes a file in `nodes/<publisher>/<name>/`, where a node sat before the kind folders, is `invalid`.

| Step                 | Who                                                     | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Blocks the merge |
| -------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1. Submit            | Author                                                  | `uip extension submit` opens the pull request as a draft, when your `uip` bundles SDK 0.1.36 or newer. GitHub requests no reviewer on a draft. An older SDK opens it ready for review, so the security team is asked at once.                                                                                                                                                                                                                                        |                  |
| 2. Automated checks  | CI and the gate                                         | The `verify`, `node-tests` and `validate` statuses run, and the gate posts a report. [CONTRIBUTING.md](CONTRIBUTING.md) lists what the gate checks.                                                                                                                                                                                                                                                                                                                  | Yes              |
| 3. Code owner review | One code owner of the node folder who is not the author | The author requests the review on the draft once the automated checks pass, because GitHub requests no code owner on a draft: `gh pr edit <number> --repo UiPath/uipath-extensions --add-reviewer <login or team>`, with a code owner from the list below. An author who cannot push to this repository cannot request a reviewer, so a code owner requests it. The code owner reads the source, and the author iterates on the draft until the code owner approves. | Yes              |
| 4. Ready for review  | Author                                                  | Marks the pull request ready (`gh pr ready <number> --repo UiPath/uipath-extensions`) once the automated checks pass and the code owner approves. If `gh pr view <number> --repo UiPath/uipath-extensions --json reviewRequests` then does not list `uipath-extensions-security`, the author or a code owner adds it with `--add-reviewer UiPath/uipath-extensions-security`.                                                                                        |                  |
| 5. Security review   | One member of `@UiPath/uipath-extensions-security`      | Reviews the final version of every change under `nodes/`, once.                                                                                                                                                                                                                                                                                                                                                                                                      | Yes              |
| 6. Merge             | A person with write access                              | Adds the pull request to the merge queue once the checks are green, the threads are resolved and the approvals are in. The queue runs the checks again on top of `main` and merges.                                                                                                                                                                                                                                                                                  |                  |
| 7. Publish           | Build                                                   | Releases the version. The status comment on the pull request says when it is published.                                                                                                                                                                                                                                                                                                                                                                              |                  |

`CODEOWNERS` names the team `@UiPath/integration-service-shield` as the code owner of the connector folders `nodes/*/connectors/`, the team `@UiPath/uipath-extensions-security` as the code owner of `publishers/` and `policy/accepted-advisories.yaml`, and the team `@UiPath/maestro-dlg-backend` as the code owner of every other path. Any member of the owning team can give the code owner review.

Every pull request needs two approvals from two people. One person in both the code owner team and the security team counts once, so a second person approves too. The security team must approve a change under `nodes/`, `scripts/`, `.github/`, `policy/`, `publishers/`, `schemas/` or the root `package.json` and `package-lock.json`.

A new push dismisses a stale approval, and it needs a new CI run and a new gate run. A push after the security approval dismisses it too, so finish the changes on the draft. `scripts/check-ruleset.ts::EXPECTED` lists the branch protection settings.

A pull request that only yanks or blocks versions skips the gate. So does one that deletes whole node folders whose versions are all yanked (`scripts/select.ts::selectRemoval`). Both still need the approvals.

## What the code owner checks

1. The whole source for a first publish, or the full diff for a later version.
2. Every finding in the gate report that asks for a reviewer.
3. Every review thread, including the AI threads, is fixed or answered.

The result is one of these.

- Approve.
- Request changes, with a comment on the line. The author pushes a fix, and the checks run again.
- Close the pull request, with the reason, when the requested change will not be made.

## AI review

AI review apps installed on this repository may comment on possible defects and security problems in node pull requests. These rules apply to all of them.

- The result is advice. It can miss problems, and the author's text can steer it.
- It is not a malware scan.
- An approval from an app does not count as the code owner approval or as the security approval.
- The merge waits until each review thread is resolved. The author fixes or answers each one.
- No AI check is required. If no app comments, the review continues.

## Submissions from outside UiPath

An author outside UiPath submits only with `uip extension submit`. When the account cannot push to this repository and the repository is public, the command opens the pull request from the author's GitHub fork. See [Check, then submit](CONTRIBUTING.md#check-then-submit).

An outside pull request can merge only when the required checks `verify`, `validate`, `node-tests`, `cla` and `starter` pass and a code owner approves it. The other approvals in [Steps](#steps) apply too.

UiPath accepts outside publishers case by case. Before a publisher's first pull request merges, a code owner comments on it to record that UiPath accepted the publisher. Passing the checks does not mean that UiPath accepted the publisher. UiPath will announce when submissions open to every publisher.

The author accepts the [Contributor License Agreement](CONTRIBUTING.md#contributor-license-agreement), and the `cla` check on the pull request fails until then. A comment on the pull request links the hosted agreement page.
