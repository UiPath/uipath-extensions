# Architecture

This guide ships with the starter folder. Keep it, edit it, or delete this `docs/` folder in your copy.

A node folder holds one job-only coded function and the template that describes it. In this folder the root is the node folder. The rules the gates enforce are in [AGENTS.md](../AGENTS.md) and are not repeated here.

## Layout

The last column says whether `submit` sends the file to the index repo.

| Path                       | Role                                                                                                                   | Sent           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------- |
| `uipath-extensions.json`   | The node template, plain JSON. It holds `schema`, the icon and the operation name and description.                     | yes            |
| `functions/cleanRecord.ts` | The function. It calls `defineFunction` with no `method` and no `path`, and declares the input and output schemas.     | yes            |
| `uipath.json`              | `functions` maps each operation name to a function in `functions/`, and `packOptions` decides what enters the package. | yes            |
| `package.json`             | The package name is the node identity and the version is the node version, because the template has neither.           | yes            |
| `package-lock.json`        | The lockfile. Do not edit it by hand.                                                                                  | yes            |
| `tsconfig.json`            | `include` points at `functions`, because the gates accept node code only under `functions/` and `maestro/`.            | yes            |
| `tsconfig.typecheck.json`  | Extends `tsconfig.json` and adds `tests`, and `npm run typecheck` uses it.                                             | yes            |
| `fixtures/`                | One JSON file per test case. The rule is in [TESTABILITY.md](TESTABILITY.md).                                          | yes            |
| `tests/`                   | The vitest tests.                                                                                                      | yes            |
| `assets/icon.png`          | The icon that `uipath-extensions.json` names in `display.icon`.                                                        | yes            |
| `README.md`                | The node README.                                                                                                       | yes            |
| `biome.json`               | Lint and format rules. Biome also formats Markdown and JSON.                                                           | no             |
| `vitest.config.ts`         | An empty config that stops vitest from loading the config of a parent folder.                                          | no             |
| `AGENTS.md`                | The agent and contributor rules.                                                                                       | no             |
| `docs/`                    | These guides.                                                                                                          | no             |
| `README_TEMPLATE.md`       | The README skeleton for your node. Replace `README.md` with it, then delete it.                                        | stops `submit` |

The template is the only manifest file you write. `pack` builds the completed manifest from it and from the schemas of the function, and writes that manifest into the nupkg. These files are generated and git-ignored, so never commit them. They are `entry-points.json`, `bindings_v2.json`, `.uipath` and `*.nupkg` (`.gitignore`).

## What submit sends and what stays out

`submit` sends an allow list of files, skips the files of a build or of this folder that are not a node, and stops on anything else. The "Sent" column above shows the result for each file. [AGENTS.md](../AGENTS.md) under Submit holds the full lists and the size limits, and the message of `submit` names each path it stops on.

`npm run validate`, `npm run pack` and `upload` write `entry-points.json` and `bindings_v2.json` into the folder. `submit` skips both and lists them as not sent, so you do not need to delete them.

The index CI packs the folder into a nupkg and runs the `package-contents` gate on it. That gate has its own allow list. It accepts a fixed set of root files, `assets/icon.png`, `functions/`, `maestro/` and `fixtures/`, and it rejects everything else, including `src/`. `packOptions` in `uipath.json:3-15` lists the files and folders that the pack step leaves out. `submit` sends `tests/` and `tsconfig.typecheck.json`, so their entries keep them out of the nupkg. `npm run validate` packs the node and runs the gate on that nupkg, so a local run catches a mistake there too.

## Upload and submit path

`upload` never writes to GitHub. It packs the node under a `-dev` version, uploads it to your personal workspace feed and creates or updates the release `<publisher>__<name>__dev`. It starts no job. `run` starts a job for that dev build and waits for its output.

`submit` sends the folder to the index repo. It runs `validate` first and stops when a gate fails. It needs no author repo, tag, release or secret. `--dry-run` prints the plan and writes nothing.

1. It loads `uipath-extensions.json`, and takes the id from the `name` in `package.json` and the version from the `version` there.
2. It collects the files above and checks the size limits.
3. It picks where the branch goes. An account that can push to the index repo uses the index repo. An account that cannot push uses its own GitHub fork, and only when the index repo is public. It also checks that the version is not already in the index. It updates your own open registration pull request in place.
4. It builds one commit on the default branch of the index repo. The commit holds the files under the folder of the node, `nodes/<publisher>/<kind>/<name>/` (SDK 0.1.36 or later, the index refuses the folder `nodes/<publisher>/<name>/` that an older SDK writes), and `registration.yaml` with the new version as a `listed` entry. A first registration also carries `maintainers` with the signed-in account. It changes nothing outside that folder, except that it deletes the old flat file `nodes/<publisher>/<name>.yaml` of the node when the index still holds one.
5. It creates the branch and opens the pull request from the index template, then tries to add the `registration` label.

The index CI then packs the folder and runs the gates on the pull request, and people review it. The README in the npm package [`@uipath/uipath-extensions-sdk`](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk) lists every step under Submit.

## Trust stance

The gates treat the node source as untrusted. The template is plain JSON, so `validate` and `pack` run no node code to read it.

Write node code that passes the gates, and read the rule list in [AGENTS.md](../AGENTS.md) before you add an import, a URL or a dependency. That file also explains why `@uipath/coded-functions-js-sdk` stays in `devDependencies`.

## Checks and release

The index repo runs the checks of this folder as job `starter`. It installs the dependencies from npmjs with no token, then runs lint, typecheck and the tests, with read-only scopes and no secret. It does not run `validate`, because that needs `uip`, which the runner does not have. Run `validate` yourself, as [ONBOARDING.md](ONBOARDING.md) shows.

A node is released by its registration pull request in the index repo, so this folder has no release workflow.

## Related repos

| Repo                                                                                 | Role                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [uipath-extensions](https://github.com/UiPath/uipath-extensions)                     | The index of approved nodes. A registration pull request lands here. Its [REVIEW.md](https://github.com/UiPath/uipath-extensions/blob/main/docs/REVIEW.md) shows how a pull request is reviewed and merged. |
| [uipath-extensions-sdk](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk) | The SDK and the gate library, published to npm. The gate library is the package [`@uipath/uipath-extensions-gates`](https://www.npmjs.com/package/@uipath/uipath-extensions-gates).                         |
