# Contributing

<!-- verified-at: e84d47a985cc766bd7b03803bc51e8a1964622fc -->

This page has two parts. Part 1 is for people who publish a node. Part 2 is for people who maintain this repo. To set up a local checkout first, read [ONBOARDING.md](ONBOARDING.md). For the full rule list, read [AGENTS.md](../AGENTS.md), which this page does not copy.

## Part 1. Node publishers

### Create a node

A node is a function (TypeScript or Python), an agent (Python) or a connector. Every kind uses the same `uip extension init`, `validate` and `submit` commands, run from the node folder, and only the way you create the folder differs. `uip extension upload` and `uip extension run` take a function or an agent only, so a connector has no private dev install yet: you publish it to a tenant with `uip is connectors publish`, and no `uip` command deletes or unpublishes a published connector yet. The folder decides the kind, so no command takes a `--kind` flag. A folder with `app/element/element.json` is a connector. A folder with `package.json` is a TypeScript function. A folder with `pyproject.toml` and no `package.json` is a Python function or an agent.

You need Node 22.12 or newer and `uip` on the PATH. `init` and `submit` both read this repository with `gh`, so `gh` must be signed in with an account that can read it. A node id is `<publisher>.<name>`, and `uip extension init` takes it as `--id`. The agent paths were run against `uip` 1.208.0-dev.10110.

A Python function or an agent also needs `uv` and the Python `uipath` CLI in an active environment. On a clean machine, with Python 3.11 to 3.13, the versions that the `uipath` package lists on PyPI, run these steps once:

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install uipath
uip function setup
```

Use `python` where the machine has no `python3`. `uip codedagent setup` writes the same binding as `uip function setup`. An agent also needs an agent framework package in that environment, or `uip codedagent new` stops with `No agent framework is installed`. The `uipath-langchain` template needs `pip install "uipath-langchain[bedrock,vertex]"`, because without the two extras `uip codedagent init` fails on an import. Run setup from the venv of the project you work on, because `uip` remembers one Python environment and setup rebinds it to the active one. A warning that names a venv path you do not know means `uip` is bound to another environment, so run setup again from the project venv. The Python package prints `uipath init` and `uipath run` as next steps when it scaffolds a project. Use `uip function init` or `uip codedagent init` as the steps below show.

| Command                                                                                            | What it does                                                                                                                                         |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uip extension init --id <publisher>.<name> --yes --path .`                                        | Writes what the folder lacks to be a node, such as the template, the package name and an icon. `--yes` skips the prompts.                            |
| `uip extension validate --path .`                                                                  | Runs the gates that a local run can run. Gates that need inputs only index CI has are skipped, so a local pass is not a pass in CI.                  |
| `uip extension submit --id <publisher>.<name> --path . --dry-run --yes --security-contact <email>` | Runs the same checks and prints the branch, the title and the files of the pull request, then stops. Leave out `--dry-run` to open the pull request. |

Without `--yes`, `init` in a terminal asks for the publisher, the node name, the display name and a few other fields, then writes the files. Off a terminal it prints the plan and writes nothing. Pass `--yes` when a script runs it, or when you want no prompts.

`--security-contact` is needed only for a first registration. The README in the npm package [`@uipath/uipath-extensions-sdk`](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk) lists every option of each command.

A Python function and an agent need a `uip` whose `uip extension` bundles SDK 0.1.25 or newer. An older SDK, such as 0.1.22, stops with `Package.json not found`, because it looks for the files of a TypeScript function.

No `uip` command prints the SDK version. `uip --version` prints the CLI version, and `uip tools list` shows the version of each tool, not the SDK it bundles. For a global npm install in bash or zsh, read the SDK version from the installed package.

```sh
node -p "require('$(npm root -g)/@uipath/extension-tool/node_modules/@uipath/uipath-extensions-sdk/package.json').version"
```

After `uip extension init`, a passing `uip extension validate` prints `GateLibraryVersion`, which is the same number.

#### TypeScript function

Check `npm config get @uipath:registry` first. If your user settings point to a private registry, the generated lockfile can fail validation even when the SDK version is correct. For a new public extension on macOS or Linux, replace the first command below with `npm_config_userconfig=/dev/null npm_config_registry=https://registry.npmjs.org/ uip function new <name> --language ts`. This ignores your user npm settings for that command only. Use it where direct access to public npm is allowed.

```sh
uip function new <name> --language ts
cd <name>
uip extension init --id <publisher>.<name> --yes --path .
```

Check `license` in `uipath-extensions.json`. Add the full text of that license to a file named `LICENSE` at the node root if it is missing. For the default `Apache-2.0`, you can copy [the repository license](../LICENSE). With gate library 0.1.37, a missing file fails the `license-file` check.

```sh
uip extension validate --path .
```

The scaffold has one operation, `hello`. With SDK 0.1.25 or newer, `validate` reports three review findings on a fresh scaffold. An older SDK, such as 0.1.22, reports only the third.

- `display.description` still holds the default text, so write your own.
- `operations[0].description` still holds the default text, so write your own.
- The `name` input of `hello` has no description, so declare the input as a JSON Schema literal in `defineFunction({ input })`, or call `.describe()` on the validator.

A review finding is not a failure.

#### Python function

```sh
mkdir <name> && cd <name>
uip function new <name> --language py
uip function init --skip-solution-registration
uip extension init --id <publisher>.<name> --yes --path .
uv lock
uip extension validate --path .
```

Only an SDK older than 0.1.28 needs the `uv lock` line, because from SDK 0.1.28 `uip extension init` runs `uv lock` itself. Without that line on an older SDK, `validate` fails because `uv.lock` is missing or still names the old project.

With `--language py`, `uip function new` writes the project into the current folder and makes no `<name>` folder, so create and enter the folder first. A node needs no solution, and `--skip-solution-registration` stops `uip function init` from looking for one. Without it, the command ends with a `NotInSolution` hint to run `uip solution init`, which a publisher can ignore. `uip function init --help` does not list the flag, but the command accepts it. `validate` reports one review finding, `python-function-release-policy`, which says that local package checks do not approve the Python source, PyPI provenance or catalog publishing. The project needs one entry in the `functions` map of `uipath.json`, and a committed `uv.lock` and `entry-points.json`. The rules for imports and for network use are in [Register a node](#register-a-node).

#### Agent

```sh
uip codedagent new <name> --dir <name>
cd <name>
uip codedagent init
uip extension init --id <publisher>.<name> --yes --path .
uv lock
uip extension validate --path .
```

Only an SDK older than 0.1.28 needs the `uv lock` line. From SDK 0.1.28, `uip extension init` runs `uv lock` itself. With an older SDK, `init` renames the package to `uipath-extensions.<publisher>.<name>` and leaves no `uv.lock` that matches, so without the new lock `validate` fails with `uv.lock must hold the project ... found 0`.

An agent may use any publisher, as a function does. With a gate library that includes `pypi-cve`, the gate job checks locked PyPI dependencies against OSV (`scripts/run-gates.ts::scannerFor`). It still reports `agent-parity` as `review` for areas that need manual review, including dependency licenses (`scripts/run-gates.ts::agentResults`). A pull request under `nodes/uipath/` needs an author with write access to this repository.

#### Connector

`uip is connectors builder` creates a connector folder, and no `uip extension` command does. These steps build a V4 connector, in which each activity runs a script. The V4 options `--v4` and `--method-script-ref` exist only on a preview build of the CLI, where `uip --version` shows a prerelease tag. A stable build answers `unknown option '--v4'`. Use the same `<name>` in every step.

The [`uipath-connector-builder` skill](https://github.com/UiPath/skills/tree/main/skills/uipath-connector-builder) takes a coding agent through the same steps. Its `references/v4-flow.md` covers the V4 commands, and its `references/scripts.md` covers what a script receives and returns.

To install or update that skill, run `uip skills install --agent <agent>`, with an agent name from `uip skills install --help`. It installs every official UiPath skill as one set, and `uipath-connector-builder` is in the set. A named install does not work. `uip skills install uipath-connector-builder` stops with `Official UiPath skills install as one set`, and `--source library` stops with `Skill not found: uipath-connector-builder`. The copy in the CLI's npm package can be older than the one in `UiPath/skills`. A copy of `references/scripts.md` from the package had 174 lines, and the one in `UiPath/skills` had 271. The older copy lacks `intsvc.connectionConfig.get`, the `form` option and `ok`. To check yours, run `grep -c 'intsvc.connectionConfig.get' <skills folder>/uipath-connector-builder/references/scripts.md`, where `uip skills --help` lists the folder of each agent. A count of 0 means the older copy. To get the one in `UiPath/skills`, run `uip skills install uipath-connector-builder --repo UiPath/skills --agent <agent>`, but only in a folder where the default install has not put the skill yet. Where it has, that command exits 0 and installs nothing, because the folder belongs to the default install. Its output shows `"Installed": 0` and a `Conflicts` entry for `uipath-connector-builder`, and the older copy stays. In that case run `uip skills uninstall --agent <agent>` first, which removes every official skill, then run the `--repo` command, then run `uip skills install --agent <agent>` again for the rest of the set. That last run leaves the `UiPath/skills` copy in place. Run the `grep -c` again, and a count above 0 means you have the newer copy.

1. Run `uip login`, then run `uip is connectors builder init --name <Name> --v4` in an empty folder. Without a login and without `--organization`, `init` stops with an error that starts `Not logged in`. It creates `periodic-design-<organization>-<name>/` there, with your logged-in organization in the folder name (`--organization` sets it), and a `.uip-connector.json` file beside it. The organization names only this local folder and key, because `submit` rewrites the key from the node id. Enter the new folder. `--name` takes a display name, so write `<Name>` with a capital first letter, such as `Notion` for the name `notion`. The folder and the key come out in lowercase either way, `periodic-design-<organization>-notion` and `design-<organization>-notion`, and the lowercase `notion` makes `uip is connectors builder validate` warn `Connector name 'notion' should start with an uppercase letter`. A space is dropped, so `Acme Widgets` gives `acmewidgets`. Every other step uses the lowercase `<name>`, such as `--id uipath.notion`. To rename a connector that exists, edit `name` and `elementMetadata.name` in `app/element/element.json` by hand, because `init --name` on an existing folder changes only `app/element/element-metadata.json`, and the warning reads `elementMetadata.name`.
2. Leave the resource `GET /dummy_resource` in `app/element/element.json` as it is. `init --v4` writes it, and it also sets `flags.v4Compatible` in `app/element/element-metadata.json`. A V4 connector needs no resource of its own, because its activities run scripts. But Integration Service does not route a connector that has no resources, and it answers a connection lookup with a 404. The placeholder keeps the list non-empty, and nothing calls it (`V4_PLACEHOLDER_RESOURCE` in `packages/integrationservice-tool/src/data/builder/elementDefaults.ts` in the `UiPath/cli` repo).
3. Run `uip is connectors builder auth set --auth-type <type>`.
4. Write the scripts before you create an activity. Each method of an activity runs one JavaScript file, `app/element/v4/scripts/<script>.js`. If `init --v4` did not create the folder `app/element/v4/scripts/`, create it yourself, because an older CLI leaves it out. A script name uses letters, digits, `-` and `_` only, and the folder holds nothing but `.js` files, so add no `.gitkeep` (`scripts/patterns.ts::CONNECTOR_V4_SOURCE`).
5. Run `uip is connectors builder activity create` with one `--method-script-ref <METHOD>=<script>` for every method. The value is the file name without `.js`.

   ```sh
   uip is connectors builder activity create --name contacts --vendor-path /v1/contacts --methods GET,GETBYID --method-script-ref GET=listContacts --method-script-ref GETBYID=getContact
   ```

   Without `--methods` the command creates `GET`, `GETBYID`, `POST`, `PATCH` and `DELETE`, and each of them needs a script. A method with no script stops the command with `A v4 connector needs a script for every method`, and a name with no file stops it with `Script not found in app/element/v4/scripts`. The command writes `app/element/v4/objects/<resource>/metadata.json` and `app/element/v4/activities.json`, and it leaves `element.json` alone. A new connector has no authentication type and no format, so `validate` fails the gates `connector-identity` and `connector-format` until you finish steps 3 and 5. `uip is connectors builder --help` lists the other commands.
6. Replace `app/element/image.svg` with your own artwork, drawn with paths and shapes. It is the only icon of a connector: the catalog icon is drawn from this file alone (`scripts/run-gates.ts::writeConnectorIcon`). The gate `connector-icon` (rule CCN-112 of the gate library) refuses a `<text>` element, because the icon is drawn with no font, and it reports a connector with no `image.svg` for review. A scaffold from an older `uip` draws a letter with `<text>`, so replace that image. A local `validate` and `submit --dry-run` run `connector-icon` when your `uip` ships gate library 0.1.32 or later. Only the index gate `connector-icon-render` draws the image, so an image that draws nothing fails on the pull request alone.
7. Run `uip extension init --id uipath.<name> --yes --path .`. For a connector folder it writes the template and leaves the key and the version alone. A connector holds no PNG and no `display.icon`: `assets/` is not on the connector allow list, so a PNG there fails `connector-contents` with `assets/icon.png is not on the connector allow list`, and `display.icon` is not read for a connector. Use a `uip` that ships gate library 0.1.32 or later, such as `1.209.0-dev.10414`. An older `uip` writes `assets/icon.png` and `display.icon` again, and its `validate` stops with `Run init` when you delete them, so it cannot check a connector.
8. Edit `uipath-extensions.json`, the template that `init` wrote, for the new description.
9. Run `uip extension validate --path .`.

You do not set the community key yourself. `validate` and `submit` work on a copy in which the connector key is `custom-community-<name>`, rewritten from the node id, and the folder keeps its own `design-<organization>-<name>` key. `submit` also writes `registration.yaml`, so leave it out. `init --v4` also leaves `package.json` and `app/package.json` in the folder. `submit` skips both, along with `package-lock.json` and `node_modules`, so you can leave them alone.

For the logo, use the vendor's own mark from their website or brand kit, and check their terms of use first. The icon `app/element/image.svg` must have no `<text>` element and no `<image>` element, which embeds a bitmap, and no `<title>`, `<desc>` or `<metadata>` element. The gate `connector-icon` of the gate library refuses `<text>` and `<image>`, and `connector-contents` also refuses an `<image>`. The index gate `connector-icon-render` (`scripts/icon.ts::DRAWN_ELEMENTS`) refuses all five. The gate library still accepts `<title>`, `<desc>` and `<metadata>` until its own list changes.

A V4 connector is published to a tenant with `uip is connectors publish`, never with `uip is connectors import`. A V4 connector has no design copy on the tenant, so the newer preview build refuses `import` with `Import to UI not supported for Flow (V4) connectors`. `uip is connectors versions` and the V4 route of `publish` need a recent preview build. On `1.208.0-preview.416`, `versions` answers `unknown command 'versions'` and the help of `publish` does not mention V4. A newer build lists `versions`, and its `publish` help says that a Flow (v4) connector is zipped and published directly. `references/v4-flow.md` of the skill gives the order, which is `versions` first and then `publish --wait`.

A connector name uses lowercase letters and digits only, with no hyphen. That is the `<name>` in the node id and in the folder, and the display name in `--name` may start with a capital (see step 1). A new connector goes under the `uipath` publisher. A connector under any other publisher is a fork, and `submit` stops with `a fork needs the shared connector uipath/<name>` until that shared connector is listed. The gate applies the same rule and fails `registration-names` for such a pull request (`scripts/run-gates.ts::registrationNames`). The `connector-code` gate reports a review finding for each V4 script, because a reviewer reads that code. It is not a failure.

A connector folder cannot carry tests today. The `connector-contents` gate refuses a `tests/` folder with `is not on the connector allow list`. CI runs no connector tests either (`scripts/pack-node.ts::testNode`).

A V4 connector cannot define triggers. `uip is connectors builder trigger create` stops with `Triggers are not supported on a v4 connector.` Poll instead: add a get or list activity that returns the new or changed records, and let the flow call it on a schedule or in a loop. Where the vendor has an endpoint that waits for a change before it answers (long polling), wrap that endpoint in an activity, and the flow then needs no delay between calls.

#### Check, then submit

Run `submit` with `--dry-run` first and read the branch, the title and the file list. Then run it again without `--dry-run`. A first registration opens a draft pull request that adds the folder of your node, when your `uip` bundles SDK 0.1.36 or newer. An older SDK opens it ready for review, so the security team is asked at once. Once the gates pass, ask a code owner of the node folder for a review (`gh pr edit <number> --repo UiPath/uipath-extensions --add-reviewer <login or team>`, [REVIEW.md](REVIEW.md#steps) lists the code owners), because GitHub requests no reviewer on a draft. An account that cannot push to this repository cannot request a reviewer, so leave the draft as it is and a code owner requests the review. Mark it ready for review (`gh pr ready <number> --repo UiPath/uipath-extensions`) once the code owner approves, so the security team reviews the final version once. A push after an approval dismisses it, so finish the changes on the draft. [Register a node](#register-a-node) says what the gates then check.

The node goes to `nodes/<publisher>/<kind>/<name>/`, where `<kind>` is `functions`, `agents` or `connectors`. That needs a `uip` that bundles SDK 0.1.36 or later ([Create a node](#create-a-node) says how to read its version). An older SDK writes `nodes/<publisher>/<name>/`, and the index refuses that pull request. The `registration.yaml` path in the `--dry-run` output shows the folder.

Who can submit. An author outside UiPath submits only with `uip extension submit`. An account that can push to this repository sends the branch `register/<publisher>__<name>` here. An account that cannot push sends that branch to its own GitHub fork and opens the pull request from the fork, and only when this repository is public. An outside pull request can merge only when the required checks `verify`, `validate`, `node-tests`, `cla` and `starter` pass and a code owner approves it. UiPath does not merge or list outside nodes until it announces that outside submissions are open. Making this repository public does not open them, and opening the catalog does not open them either. See [REVIEW.md](REVIEW.md#submissions-from-outside-uipath).

#### Run `uip` in parallel or in scripts

`uip` can update a tool while a command runs. Before a tool's command, it checks once a day for a newer version of that tool. When it installs one, it prints `Updated <package> <old> -> <new>.` on stderr, and the check itself prints `Checking today's update for '<tool>'.` (`packages/cli/src/services/tool-manager.ts` in the `UiPath/cli` repo). A parallel run, or a script that reads stdout, can meet this in the middle of a command. These controls stop it.

| Control                             | What it does                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UIPATH_CLI_DISABLE_VERSION_SYNC=1` | Turns off the daily update check of the CLI, its skills and its tools. A missing tool is still installed on first use.                                                              |
| `UIPATH_CLI_DISABLE_AUTOINSTALL=1`  | Does everything the line above does, and also refuses every install that `uip` starts on its own. A command that needs a missing tool then fails until you run `uip tools install`. |
| `uip config freeze`                 | Pins the versions in the config file. A frozen config makes no background update. `uip config freeze --help` lists the options.                                                     |

`uip` also skips the daily check for env-var auth, which is the CI and headless sign-in, and for `--help` and `--version` (`packages/cli/src/services/autoUpdatePolicy.ts` in the `UiPath/cli` repo). A sign-in as a user does not skip it, so set one of the controls above when several runs share one install.

A bug bash saw `uip codedagent run` and `uip codedagent init` hang when their output went through a pipe to `tail` or `grep`. The cause is not known. Until it is, write the output of `uip` to a file in a parallel run or a script, and read the file after the command ends.

zsh does not split a variable into words, and bash does. In zsh, `c="is connectors --help"; uip $c` fails with `error: unknown command 'is connectors --help'`, because `uip` gets one argument. Keep the words in an array, as in `c=(is connectors --help); uip $c`, or write the command out.

### Register a node

You open one pull request here that adds or changes the folder of your node. The `uip extension submit` command opens it for you. Its steps are under Submit in the README of the npm package [`@uipath/uipath-extensions-sdk`](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk). A working example of a node folder is `starter/`, or run `uip function new` and then `uip extension init`.

The pull request changes exactly one folder, `nodes/<publisher>/<kind>/<name>/`, and nothing outside it (`scripts/select.ts::classifySource`). `<kind>` is `functions`, `agents` or `connectors` (`scripts/node-path.ts::KIND_FOLDERS`). A change to the flat file `nodes/<publisher>/<name>.yaml` of the same node is allowed only to remove or move it, because a node uses one layout, never both. A pull request that adds or changes only a flat file is `invalid`, and its reason names the `uip extension submit` command. A pull request that only removes flat files is `none` (`scripts/select.ts::classifyFiles`).

The node id stays `<publisher>/<name>`, so a node has one folder, and `select` refuses a second one. The files and the `kind` of `registration.yaml` must call for the kind of the folder, so a function under `connectors/` is `invalid` (`scripts/node-path.ts::kindFolderProblem`). No other file or folder may sit in a kind folder.

Before the kind folders a node sat in `nodes/<publisher>/<name>/`. A pull request that changes a file there is `invalid`, whoever opens it (`scripts/select.ts::classifyFiles`). An older `uip` still writes to that folder, so update `uip` and run `uip extension submit` again.

Every file in the folder must be on the allow list in `scripts/patterns.ts`, with no symlink, no submodule, no `node_modules`, no `.npmrc`, no folder whose name starts with a dot, 500 files at most, 5 MiB a file and 20 MiB in all (`scripts/select.ts::treeProblems`). The folder must hold `registration.yaml` and `package.json` (a JavaScript function) or `pyproject.toml` (a Python function or an agent, told apart by `kind` in `registration.yaml`), and the version is read from that file (`scripts/pyproject.ts` reads the `[project]` version).

A Python function needs `kind: function` in `registration.yaml`, a committed `uv.lock` and a committed `entry-points.json`. Every package in `uv.lock` of a Python function or an agent must come from `https://pypi.org/simple`, with its files on `https://files.pythonhosted.org/`, and the node itself must be a virtual project (`source = { virtual = "." }`, no `[build-system]`). The index refuses a git, URL, path or other registry source before `uv sync` (`scripts/pyproject.ts::uvLockSourceProblems`), and installs with `--no-build`, so every package needs a wheel for the Python it runs on. Its imports are limited to the standard library allow list and to the packages in `uv.lock` that `policy/python-allowed-dependencies.yaml` allows, and it may use no network at launch.

The list names `uipath-extensions.json` at the root, `functions/**/*.ts` and `maestro/connection.ts` for the TypeScript function layout, and `src/**/*.py` for a Python agent. A `src/**/*.ts` folder, the old layout of nodes registered before the template, is no longer accepted, and the SDK refuses it too.

These rules apply beyond the allow list (`scripts/select.ts::selectSource`).

- `registration.yaml` is 64 KiB at most, passes `schemas/registration.schema.json` and names an `id` that equals the folder, `<publisher>/<name>`. `package` is `uipath-extensions.` plus the node id with the slash turned into a dot.
- The version is the `version` in `package.json`, or in the `[project]` table of `pyproject.toml`. `registration.yaml` must have an `approved` entry for that version. A pull request adds one entry, for that version only, and it has the status `listed`.
- A change to the source needs a new version. The pull request fails when the version is already approved, or differs from an approved one only in case or build metadata.
- `id`, `package` and `tier` do not change once the node exists, and neither do `repo`, `repo_id` and `owner_id` once an earlier version has them. An existing entry keeps its `version`, `sha256`, `surface_hash`, `source_digest` and `review`, and its status moves only forward, from `listed` to `yanked` or `blocked`. While its status stays the same, it also keeps its `status_reason` and `status_date` (`scripts/registration.ts::sourceLockProblems`).
- `maintainers` is required on a first registration, and the gate refuses a first registration without it. List each person who may submit a new version of the node, as a lowercase GitHub `login` and the numeric GitHub user `id`. The `uip extension submit` command writes the signed-in account as the first entry on a first registration, and leaves the list out when it cannot identify that account as a user. To add more people, or to add the list when `submit` left it out, edit it by hand after your last `submit` run and get each id with `gh api users/<login> --jq .id`. Each `submit` run keeps the list from `main`, so it drops a hand edit made in the open pull request. Once the list is on `main`, the gate refuses a pull request for the node from anyone not in it, unless they have write access to this repository. The gate reads the list on `main`, so adding yourself takes a pull request from an existing maintainer. A pull request cannot remove the list once it is on `main`.
- A first registration under a publisher folder that already exists on `main` needs an author who is in the `maintainers` of one of that publisher's nodes, or who has write access to this repository. A publisher folder that is new on `main` has no one to check against. A pull request for anything under `nodes/uipath/` needs an author with write access to this repository, whether or not the author is a maintainer of the node.
- A verified publisher has a file `publishers/<publisher>.yaml` that UiPath writes. Only the people in its `members` list can submit nodes for that publisher (`scripts/select.ts::publisherVerdict`). When UiPath revokes a publisher, only a person with write access to this repository can change its nodes. A person with write access can always yank or block a version, or delete a yanked node, whatever the file says. A publisher with no such file needs none and follows the rules above.
- `tier` comes from the publisher folder: `nodes/uipath/` is `uipath`, and every other publisher is `community` (`tierOf` in `scripts/registration.ts`). You may leave it out. If you set it, it must match the folder, or the registration is invalid. The reserved names in `policy/reserved-names.yaml` (`uipath` and the UiPath product names `maestro`, `orchestrator` and `autopilot`) apply to every `community` node. The publisher and the name may not equal one, contain one, or be within two edits of one. An id within two edits of an existing node fails as a look-alike, unless `policy/allowed-lookalikes.yaml` lists the two ids as a pair (`scripts/run-gates.ts::registrationNames`). The gate looks up no repository for either tier.

### Contributor License Agreement

UiPath makes your node available to other customers, so you accept the [UiPath Contributor License Agreement](https://www.uipath.com/assets/downloads/uipath-contributor-license-agreement) on each pull request that adds or changes a node. The `cla` check on the pull request fails until you do. A member of the UiPath organization on GitHub is not asked, because UiPath already owns what its employees write for their job (`scripts/membership.ts::isOrgMember`). Dependabot is not asked either: an App cannot accept, and its pull requests have no human author (`scripts/cla.ts::EXEMPT_APPS`, matched on the App's user id; any other App is asked).

1. Open the pull request. After CI and the gate run, a comment asks you to accept the agreement. It links the agreement, names the version that it asks you to accept, and links the text of that version in [CLA.md](../CLA.md) (`scripts/cla.ts::versionOf`).
2. Read that version.
3. Post this sentence as a new comment on the pull request, with no other text: `I have read the UiPath Contributor License Agreement and I accept it.`

The check passes in about a minute, and you do not have to push again. Only a comment from the account that opened the pull request, posted after the comment that asks you, counts (`scripts/cla.ts::acceptance`). An edited comment does not count and does not start the check, so post a new one. The comment that asked you then records your account, the time and the version of the agreement that you accepted. The record stays when you later delete or edit your comment (`scripts/cla.ts::keeps`). That version stays the same for the life of the pull request, even when UiPath publishes a new version and `CLA.md` changes on `main`.

### Add a dependency

A node may depend only on packages that the allow list names. For a package that is not on it, open a separate pull request that adds it, and get that pull request merged before the node pull request can pass. If you cannot push to this repo, read [Who can submit](#check-then-submit) first.

Add the package to the file for your language. Some packages also need one of the other files.

| Language   | File                                         | When                                                                                                                                  |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| JavaScript | `policy/allowed-dependencies.yaml`           | Always.                                                                                                                               |
| Python     | `policy/python-allowed-dependencies.yaml`    | Always. It must name every PyPI package in `uv.lock`, direct or not, except `uipath`.                                                 |
| Python     | `policy/python-import-aliases.yaml`          | The import name differs from the package name, as `PIL` does for `pillow`.                                                            |
| JavaScript | `policy/install-script-exempt-packages.yaml` | The package, or one it depends on, runs an install script and `dependency-tree` fails it. Add the exact `name@version`.               |
| JavaScript | `policy/license-exempt-packages.yaml`        | The license scan must skip the package. Add the exact `name@version`.                                                                 |
| Python     | `policy/python-license-exempt-packages.yaml` | The license scan must skip the package. Add the exact `name@version`.                                                                 |
| Python     | `policy/python-license-overrides.yaml`       | The PyPI release has no usable license metadata. Map the package name to its SPDX id.                                                 |
| Both       | `policy/accepted-advisories.yaml`            | A high or critical advisory has no fixed release. Add its `id`, `package`, `expires` (YYYY-MM-DD) and `reason`. Security approves it. |
| JavaScript | `policy/trusted-uipath-publishers.yaml`      | Not for an allowed `@uipath/` package. An entry trusts a publisher for off-list ones.                                                 |

Open the pull request on its own branch from `main`. Change only the files above. The one other file you may need is `tests/committed-policy.test.ts`, because it pins the exact content of `policy/accepted-advisories.yaml`, `policy/install-script-exempt-packages.yaml`, `policy/license-exempt-packages.yaml`, `policy/python-import-aliases.yaml` and `policy/python-license-exempt-packages.yaml`. Tick "Changes the policy files" in the pull request template (`.github/PULL_REQUEST_TEMPLATE.md::"Changes the policy files"`). In the description, name the node that needs the package and say why no allowed package or plain code can do the job. For a Python package, also give its license, its runtime dependencies and whether its wheel holds compiled code. Keep the names in the Python list lowercase and sorted, with no repeats (`tests/committed-policy.test.ts::"the committed python policy"`).

A code owner reviews every change under `policy/` (the `*` line of `CODEOWNERS`). It needs two approvals from two people, one of them from the security team.

Merge the policy pull request first. Two shortcuts fail.

- Do not put the policy change in the node pull request. That pull request may change only the folder of your node, so `select` marks it `invalid` (`scripts/select.ts::classifySource`).
- Do not open the node pull request against the policy branch. `select` accepts only a pull request whose base is `main` (`scripts/select.ts::findPullRequest`), and the gate reads `policy/` from `main` (`AGENTS.md::"Every job checks out the default branch"`).

After the merge, run `uip extension submit` again as the author of the node pull request, if it is open. The command adds a commit that brings `main` into the branch. A new commit starts a new CI run and a new gate run. Another account cannot do this, because `submit` stops when the signed-in account did not open the pull request. If the node pull request is not open yet, run `submit` as usual.

The SDK can lag behind `main`, and for Python it has no copy at all. `uip extension validate` on a JavaScript node checks the copy of the list that ships in the SDK, which can be older than `main`. If `validate` refuses a package that is already on `main`, upgrade the SDK and run `validate` again. `validate` on a Python function does not read the list (see the README of [`@uipath/uipath-extensions-sdk`](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk)), so a missing package shows up first in index CI, after the node pull request is open. Compare the PyPI packages in `uv.lock`, except `uipath`, with `policy/python-allowed-dependencies.yaml` yourself before you run `submit`.

A package on the list still goes through `dependency-tree` for JavaScript or `pypi-dependency-tree` for Python. Functions run `license-cve`. Agents run `pypi-cve` when the pinned gate library supplies it. `pypi-dependency-tree` reports a `review` finding for a package uploaded less than 14 days ago. Check the license before you open the policy pull request. A license exemption is also a `policy/` file, so the node pull request cannot carry it.

### Node built-in imports

The `import-source` gate reads every import in the source under `functions/` and `maestro/` of a TypeScript function. A Node built-in module must carry the `node:` prefix, and it must be one of these.

- `node:assert`
- `node:buffer`
- `node:crypto`
- `node:events`
- `node:path`
- `node:stream`
- `node:string_decoder`
- `node:url`
- `node:util`

Any other `node:` module fails with `node import not allowed: "node:zlib"`, with the module you imported in the quotes. A built-in module without the prefix, such as `crypto`, is read as a package, so it fails with `package not listed in package.json dependencies`.

`node:vm` and `node:zlib` stay denied. Do not open a pull request to allow either of them. The gate library denies both, so a list that holds one fails the `import-source` gate with `cannot be allowed by policy`.

The list is `policy/allowed-node-imports.yaml`, and `scripts/run-gates.ts::loadPolicy` reads it. To ask for another module, open a pull request that adds it to that file. A code owner reviews it. `uip extension validate` reads the same file from this repository when it can, and uses the list that ships in the SDK when it cannot.

### One node per vendor

The index holds one node per vendor. Before you open a pull request for a new node, search `nodes/` for a node that already calls the same vendor. If one exists, add your operation to it as a new version instead of registering a second node. A function node holds one function, so [the pattern for several operations](#several-operations-in-one-node) says how. A connector lists its operations as activities in `app/element/v4/activities.json`, so add yours there. A reviewer asks for this when two nodes cover the same vendor.

### Several operations in one node

This section is for function nodes. A connector has no `operations` entry in its template and lists several activities in `app/element/v4/activities.json` (`nodes/uipath/connectors/serpapi` has ten), so the one-function rule does not apply to it.

A function node holds one function, and its template has exactly one entry in `operations`. A template with two entries fails with `this release supports exactly one operation, got 2`, and the SDK stops a project with two functions with `a node holds one function`.

To offer several operations of one vendor, write one function whose input picks the operation, and give the node one entry in `operations`.

- Give the input an `operation` property, a required string with an `enum` that lists the operations.
- Keep the other properties flat and optional. In the description of each, say which operations use it and when it is required.
- Check the combination in the handler, because the schema does not tie a field to an operation. Fail with an error that names the missing field. Dispatch on the operation in one `switch`.
- Echo the operation in the output, so a caller can tell which one ran.
- Every new operation changes the input schema, so publish it as a new version.

This is a sketch of the input.

```ts
const input = {
  type: "object",
  properties: {
    operation: {
      type: "string",
      enum: ["list", "get", "delete"],
      description:
        "list shows items. get returns one item. delete removes one item.",
    },
    id: {
      type: "string",
      description: "Item to act on. Required for get and delete.",
    },
  },
  required: ["operation"],
  additionalProperties: false,
} as const;
```

If the operations share little, such as different vendors or different login types, a reviewer may accept separate nodes. Say so in the pull request.

### Files and attachments

A TypeScript function gets and returns a file as a `JobAttachment`, not as base64 text in a string. Orchestrator accepts at most 10,000 characters for the whole JSON of the input arguments of a job started over the API, so a base64 string holds well under 7,500 bytes of file, and less once the other fields count. Above that limit the caller that starts the job converts the payload into an attachment-based input. That needs robot 2025.10 or later, and the storage limit for input and output arguments is 1 MB. [About input and output arguments](https://docs.uipath.com/orchestrator/automation-cloud/latest/user-guide/about-input-and-output-arguments) in the Orchestrator guide states both.

Declare the input and the output as attachments in the schema. A property with `x-uipath-resource-kind: "JobAttachment"` is the one that Flow reads as a file. An input attachment requires only `ID`, and `FullName` and `MimeType` are optional, so a reference that holds only an `ID` is valid for `readAttachment`. An output attachment requires `ID`, `FullName` and `MimeType`.

Read and write the content with the helper `maestro/connection.ts`.

```ts
import { createAttachment, readAttachment } from "../maestro/connection.ts";

const { name, bytes } = await readAttachment(ctx, input.file);
const { ID, FullName } = await createAttachment(ctx, "report.csv", bytes);
return { file: { ID, FullName, MimeType: "text/csv" } };
```

- `readAttachment` is in the helper from SDK 0.1.27 and `createAttachment` from SDK 0.1.29.
- Both work only in a deployed job. Anywhere else, `readAttachment` throws `reading an attachment needs a deployed job with a robot token`. A node therefore passes the two calls in through an object, so a test can replace them.
- Both stop at `MAX_ATTACHMENT_BYTES`, which is 100 MiB, because the whole file is held in memory.
- When `createAttachment` fails after it made the record, it throws an `AttachmentUploadError` whose `attachmentId` is the record that stayed behind. Nothing deletes it.
- `uip extension init` writes `maestro/connection.ts` when an input or an output is an attachment, or when a source file imports it. From SDK 0.1.40 it does not write the file for a connection input alone. Do not edit it. The `lint-bans` gate accepts the file only when its text equals `packages/gates/templates/connection.ts` of the [`@uipath/uipath-extensions-gates`](https://www.npmjs.com/package/@uipath/uipath-extensions-gates) source at the commit that `policy/gate-library.yaml` names, and `scripts/patterns.ts::SOURCE_ALLOW_LIST` allows the path.

The SDK README has the full rules for both calls, under "Read a file from a job attachment" in the README of the npm package [`@uipath/uipath-extensions-sdk`](https://www.npmjs.com/package/@uipath/uipath-extensions-sdk).

### Fixtures

A function node, TypeScript or Python, holds its test cases in `fixtures/*.json`. Each file is an object with an `operation` name and an `input`, an `output` or both. The `fixtures` gate checks them against the schemas in the node manifest and runs no node code.

- A `<name>.fault.json` file is a fault fixture. The input schema or the output schema must reject it. The gate does not run the handler, so a fixture that only makes the handler fail gets `fault fixture was accepted, it must be rejected`. Test handler errors in the unit tests of the node.
- Every other fixture must match its schemas, and a node needs at least one.
- A fixture that the gate cannot check fails the gate, a fault fixture too. One example is a fault fixture that names an operation the template does not list.

In a TypeScript function node, `uip extension submit` takes only `.ts` files from `tests/` and `.json` files from `fixtures/`, so build binary test data in code.

### The node manifest

A node has one source file for its manifest, `uipath-extensions.json`, at the root of its folder. It is a template. It holds `license`, `repository`, `display` and `tags`. A function node also holds exactly one entry in `operations` (`name` and `description`), because it holds one function (see [the pattern for several operations](#several-operations-in-one-node)). A connector template has no `operations`. The template holds either `version` or `schema: 2`. With `schema: 2` the version is the one in `package.json`, and the template must not hold `version`. `uip function pack` copies the template into the nupkg unchanged. The index build builds the full manifest from the template and the entry point inside the nupkg, in the `merge` phase of `scripts/run-gates.ts`, so you do not write the input and output schemas or the credential list yourself. The older fields `id`, `package`, `displayName`, `summary`, `category` and `appearance` are gone, and `defineNode` is gone with them. A template from an earlier version may still hold `maestro` or `egress`. The gates accept it and ignore both keys, and the built manifest does not carry them.

The `license` of a node is `MIT`, `Apache-2.0`, `BSD-2-Clause` or `BSD-3-Clause`. Every node folder, whatever its kind, also needs a non-empty file named `LICENSE` with the text of that license. The gate `license-file` fails a folder without it. `init` does not write the file, because the copyright holder is yours to name. A new version of an existing node needs the file too. For a Python function, also name `LICENSE` in `packOptions.filesIncluded` of `uipath.json`, next to the icon. `uip` packs only the file types it knows, and the `pack` job rejects a Python function whose package lacks a source file (`fixtures/` and the `test_*.py` and `*_test.py` scripts at the root do not count).

The release job of the index build reads the template from the nupkg as data and checks the built manifest against it. The manifest `version` must be the version being released, and its display must equal the display of the template.

The icon is a PNG at `assets/<name>.png` in your folder, where `<name>` is 1 to 64 letters, digits, `_` or `-`. The default name is `assets/icon.png`. Name the file in `display.icon` of your template, and keep it the only file under `assets/`. A name other than `icon.png` needs SDK 0.1.23 or later. The `merge` phase of the index build reads the file that `display.icon` names from the nupkg, decodes it and encodes it again, so the file that ships is not your file byte for byte. The merge fails if the nupkg has no such file. The release then holds it as `icon.png` whatever your file is called, and the display has an `icon` object with a `path` and the `sha256` of that file. Do not set that object yourself. The `display.icon` string in your template, such as `assets/icon.png` or `assets/coins.png`, is not copied. A node with no icon is shown with the default icon. This paragraph is for a function or an agent. The icon of a connector is `app/element/image.svg`, and the build draws `icon.png` from it (`scripts/run-gates.ts::writeConnectorIcon`). A connector has no `display.icon`, and a PNG under its `assets/` fails `connector-contents` (see step 7 of the connector steps).

Flow draws the PNG into a square slot and stretches a non-square image to fit, so make your icon square. Nothing checks that yet, so a non-square icon still ships. Make the icon readable on a light and a dark background, or set `display.iconBackground` and `display.iconBackgroundDark`, the icon background colors Flow uses in the light and dark themes.

These limits and rules apply. The gate library checks them on the pull request, and `scripts/display.ts` checks them again when the release job of the index build stages the release. A version that breaks one is not released.

- `display.label` and `display.description` are not empty, and neither contains `<` or `>`.
- `tags` may be empty. Each tag is lowercase letters, digits and single hyphens.
- `display.iconBackground`, `display.iconBackgroundDark` and `display.iconColor` are optional and must look like `#0B5CAD`.
- `display.icon` is `assets/<name>.png`, and that file is the only one under `assets/`. This is for a function or an agent. A connector has no `display.icon` and nothing under `assets/`. The PNG is at most `iconBytes` (32,768 bytes) in size and at most 512 by 512 pixels, it must not be interlaced, and a file that is not a valid PNG fails the build of that version. A PNG with bytes after its last chunk fails too.
- The built manifest is at most 65,536 bytes. A version above that is not released.

The sizes and counts are in this table. The table holds the maximum values that the gate library states in `GATE_LIMITS`, at the commit in `policy/gate-library.yaml`. `scripts/gen-docs.ts` writes it, so do not edit it by hand. It does not list every cap, such as the caps on source files, the size and entry count of the package and the files of a connector.

<!-- gate-limits:start -->

| Limit                    | Applies to                                                                                                                                     | Maximum | Unit         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------ |
| `iconBytes`              | the size of the icon PNG file                                                                                                                  | 32768   | bytes        |
| `labelLength`            | display.label                                                                                                                                  | 40      | characters   |
| `descriptionLength`      | display.description                                                                                                                            | 200     | characters   |
| `tags`                   | the number of entries in tags                                                                                                                  | 8       | items        |
| `tagLength`              | one entry in tags                                                                                                                              | 24      | characters   |
| `authorNameLength`       | author.name                                                                                                                                    | 80      | characters   |
| `authorUrlLength`        | author.url                                                                                                                                     | 200     | characters   |
| `packageNameLength`      | the package.json name                                                                                                                          | 100     | characters   |
| `connectorIdPartsLength` | the connector publisher and name together, without the separator                                                                               | 70      | characters   |
| `operations`             | the number of operations in one node                                                                                                           | 1       | items        |
| `schemaDepth`            | how deep an operation input or output schema may nest                                                                                          | 25      | levels       |
| `schemaNodes`            | the nodes visited in the manifest schema and the packed schema together, for one operation input or output, counting each resolved $ref target | 10000   | schema nodes |

<!-- gate-limits:end -->

The gate library reports a PNG over the byte limit as `icon is larger than <iconBytes> bytes`. The gate that reports it depends on the kind of node.

| Node kind           | Gate                                  |
| ------------------- | ------------------------------------- |
| JavaScript function | `package-contents`                    |
| Agent               | `pack-options`                        |
| Python function     | `package-contents` and `pack-options` |
| Connector           | `connector-contents`                  |

To get under the limit, export the PNG at a smaller pixel size or with fewer colors, then run `uip extension validate` again.

### Optional inputs and the empty string

The `contract` gate gives a `review` finding, never a failure, for an optional input that forbids the empty string. The message reads `operation "<name>" optional input "<key>" forbids the empty string`. An optional input forbids it in any of three cases.

- It has a `minLength` above 0.
- Its `format` is `uri`, `email`, `date`, `date-time`, `uuid` or `hostname`.
- It has an `enum` that does not hold `""`.

No payload has been captured that shows Flow or Maestro sending `""` for a blank optional field, and the repo does not record why the gate has this rule. This page therefore does not say that the runtime sends it. The working assumption is that it does not.

To have no finding anyway, add `""` to the `enum` and treat `""` as the default in the handler, or drop `minLength` or `format` and check the value in the handler. Dropping `minLength` alone does not clear an `enum` finding, because the `enum` case fires on its own. The node behaves the same either way, because the handler maps a missing value and `""` to one result.

### Naming and versions

These rules apply to new work. Do not rename an existing function to match them (see "Change an output" below).

- Name a new input option in camel case, and name a new `errorCode` in upper snake case.
- Make a new option additive. Add it next to the old inputs and outputs, and default it to off, so a Flow that does not set it behaves as before.

**Change an output**

- Never rename a function. A Flow binds to the function name, so a rename breaks every Flow that uses the node.
- A minor version may change an output shape only where the old behavior is unsafe or wrong. Everything else stays additive: add new fields and options next to the old ones, default off.
- A released version is immutable, so a fix ships as the next version.
- Signal a breaking change in the pull request body, under a `Breaking` section. No other file records it today, and the index has no schema compatibility check that catches it.
- Whether Flow upgrades to the latest version of a node on its own is unverified. Until someone checks, treat a breaking minor version as able to break a Flow that is already published.

### What the gate checks

The gate starts after the CI workflow succeeds on your pull request (`.github/workflows/gate.yml::"workflow_run"`), and once more on the commit that the merge queue builds before the merge. A failed CI run, such as a commit message that commitlint rejects, means no gate run. [ONBOARDING.md](ONBOARDING.md) section 7 covers the commit format.

The `pack` job of CI packs your folder into the artifact `node-pack` (`node.nupkg` and `files.txt`). The gate reads that artifact from the CI run that started it. A pull request whose CI run has no `node-pack` artifact fails the `gate` job, and the report says the job did not finish.

The `node-tests` job runs without a token. For TypeScript functions it installs the lockfile and runs the `test` script. Python functions execute top-level `test_*.py` and `*_test.py` as scripts. The pack job leaves those Python Function test scripts out of the runtime package. Python agents with discovered tests run pytest. Connector JavaScript is checked for syntax. See [Testability](TESTABILITY.md) for the checks and their limits.

A pull request that only yanks or blocks versions skips the gate. It must change only the `registration.yaml` in your node folder, and each changed entry may only move from `listed` to `yanked` or `blocked`, or from `yanked` to `blocked` (`scripts/select.ts::onlyMovesStatus`). A move back toward `listed`, a new entry, a changed field and a changed source file all run the gate or are rejected. The version range check, the base registration check and the maintainer check (a listed maintainer or a repository writer) still run, and CI still packs the folder and runs the tests of a function node. The `validate` status then reads "No node source changed, nothing to gate." That means the gate was skipped, not that it passed.

The gate then does these things in order.

- `select` checks the shape of the pull request, as in the section above.
- `library` builds the gate library at the pinned commit.
- `gate` first checks the artifact. It reads your folder at the head commit through the API and compares it with `files.txt`, by path and size and then by sha-256. It installs your dependencies. Then it checks the names and the connector fork rule (`scripts/run-gates.ts::registrationNames`) and runs the gates of the gate library in `source` mode on the nupkg and the folder, with the lists in `policy/` as input. The gate library lists its gates in `packages/gates/src/registry.ts` of [`@uipath/uipath-extensions-gates`](https://www.npmjs.com/package/@uipath/uipath-extensions-gates).
- `report` sets the `validate` status (`scripts/post-report.ts::STATUS_CONTEXT`) and then posts a comment on your pull request. The comment has a `Next:` line that says what to do after a pass or a failure. A status belongs to a commit, so when another open pull request has the same head commit, or the head commit is a merge queue commit, `report` posts no status for your pull request (`scripts/post-report.ts::sharedHeadProblem`), and its comment names the other pull request or the merge queue commit. Push a new commit to get a verdict. When another pull request shares the commit, you can also ask a maintainer to close it and then re-run CI. You cannot close another person's pull request, and closing one does not start CI.

No script compares your node with the nodes already in the index. The reviewer reads your source for the hosts it calls and either asks you to add the operations to an existing node or accepts a second node. The `vendor-settings` gate of the gate library checks only that the `baseUrl` you pass to `connection()` is a literal https URL.

The name check rejects a package id that does not match the node id. It rejects a name part within two edits of a reserved name (`packages/gates/src/publisher.ts` of [`@uipath/uipath-extensions-gates`](https://www.npmjs.com/package/@uipath/uipath-extensions-gates)), a name part that contains a reserved name once hyphens are removed, such as `uipath-labs`, and an id within two edits of an existing node id. A `uipath` tier node may use a reserved name. These rules come from the gate library at the pinned commit, so a change to them needs a library release and a new pin.

For a new version of a function, the gate reads the newest approved entry with the status `listed` on the default branch. It flags changes to the operation schemas, credential inputs and direct dependencies for review. For a Node function it also checks for new packages and version changes against the matching `package-lock.json`. If a comparison lacks a baseline, the report asks for a manual review. A first registration has no comparison.

To let the next version compare schemas, copy the `surface_hash` line from the `schema-diff` result into the new `approved` entry before merge. This field is optional. The gate checks it against the packed function and rejects a mismatch. Earlier entries stay locked. For a Python function without a recorded hash, the gate can reconstruct it from the approved template, entry point and `pyproject.toml` (`scripts/run-gates.ts::previousFunction`).

### Follow your pull request

One status comment on your pull request shows the current step, apart from the gate report. Before the merge it reads one of these steps, and most of them say what happens next (`scripts/pr-status.ts::renderPreMerge`).

- Waiting for a maintainer, when CI on a pull request from a fork needs approval. A maintainer approves the run.
- Checks running.
- Checks failed, when CI or a gate failed. Fix the cause and run `uip extension submit` again.
- Checks did not finish, when a run was cancelled or the gate workflow broke. Ask a maintainer to rerun it.
- Awaiting approval. On a draft it says to request a code owner and to mark the pull request ready once the code owner approves.
- Changes requested.
- Approved. A code owner merges once every required review and check passes.

On a pull request from a fork, a separate comment asks the owning team to approve CI, once for each new head commit. When the checks of a draft pass and no reviewer is requested, another comment asks the team for a code owner, once (`scripts/pr-status.ts::ownerPing`).

After the merge, the same comment moves through Merged and Publishing to Published (`scripts/publish-status.ts::renderStatus`). For a new version, the check looks for it in the production index. If an earlier build does not include it and another build is pending, the check waits. For a yank or block, the version must be absent from the index and have the requested status in the same release of `control.json`. When there is no version change to verify, the comment says Build completed. If publication goes wrong, the comment reads Publish failed, Publishing delayed or Published state unknown, and says what happens next. Only a comment after the merge can mention you.

### When a gate fails

1. Open the gate report comment on your pull request. It lists each gate with its status and findings.
2. Fix the cause in the folder, and push a commit to the pull request branch. A body edit alone does not start CI, because `.github/workflows/ci.yml::"pull_request"` uses the default pull request events.

The gate runs again once CI succeeds.

### Delete a node

You can delete a node with a pull request that removes its whole folder, `nodes/<publisher>/<kind>/<name>/`. One pull request may delete several nodes, and it may change files outside `nodes/` too.

- First yank every version, in an earlier pull request. `select` refuses to delete a node that still lists a version, so a deletion never takes a live version out of the catalog by accident (`scripts/select.ts::selectRemoval`).
- A node with a `blocked` version keeps its folder. Its `registration.yaml` can be the only record of that block until the index build publishes it, so `select` refuses to delete it.
- The author needs the same right as for a new version of that node: write access for a node under `nodes/uipath/`, and otherwise a place in `maintainers` or write access. For a publisher with a file in `publishers/`, it is a person in the `members` list of a verified publisher or a person with write access.
- Nothing is packed and the gate is skipped, because no node code is left. The `validate` status reads "No node source changed, nothing to gate." The pull request still needs the approvals.
- A pull request that removes files and leaves the folder in place is a change to that node, and it is gated like any other.
- The id stays taken. A later first registration of it needs an author who is in the `maintainers` of its last `registration.yaml` on `main`, or who has write access to this repository (`scripts/select.ts::retiredProblem`). While the publisher still has other nodes, the publisher rule above applies too: the author must also be in the `maintainers` of one of them. For a publisher with a file in `publishers/`, the rule for that file replaces both.

Deleting the folder does not delete what the node released. Its package releases stay, and a code owner can still block any released version later. Only an `unblock` entry lifts a block.

### Block and unblock a version

The block lists are not in this repo. Ask a code owner to block or unblock a version.

### Report abuse

Report a listed node that behaves badly with the issue form `.github/ISSUE_TEMPLATE/abuse-report.yml`. It is for node behavior only, and it must not carry secrets. Report a vulnerability in this repo privately with GitHub private vulnerability reporting, as `SECURITY.md` says. Do not open a public issue for it.

## Part 2. Maintainers

### Change a policy file

Edit the file under `policy/`. The lists for reserved names, allowed dependencies, allowed node imports, trusted publishers and license exemptions are plain lists of strings. `scripts/policy-files.ts::readList` rejects anything else. `scripts/run-gates.ts::loadPolicy` shows which list feeds which part of the gate policy. The six `python-*.yaml` files feed the Python function gates. The dependency, stdlib, banned API and license exemption files are lists of strings. `python-import-aliases.yaml` and `python-license-overrides.yaml` are maps of strings. `accepted-advisories.yaml` is a list of entries with `id`, `package`, `expires` and `reason` (`scripts/policy-files.ts::readAdvisories`). `license-cve` reports a listed advisory as review through its expiry day and fails it again after that, so remove an entry once a fixed version ships. `pypi-cve` does the same for a Python agent. `license-cve` ignores the list for a JavaScript node. An entry matches an advisory by its id or by one of the OSV aliases that the index scanner passes. A missing file accepts nothing. A malformed file stops the gate, and an empty list adds no allowance.

`policy/gate-library.yaml` holds a commit, a `version` and `template_schema: 2`, and nothing else (`parseLibraryPin` in `scripts/library-pin.ts`). `version` is the version of `@uipath/uipath-extensions-gates` that root `package.json` depends on, and `commit` is the source commit it was published from. The index build fails when that commit is not on the `main` branch of the source repository (`scripts/library-pin.ts::assertOnMain`, tested in `tests/library-pin.test.ts`). To move the pin, run `npm install --save-exact --@uipath:registry=https://registry.npmjs.org @uipath/uipath-extensions-gates@<version>` and set both values. `tests/display.test.ts` fails when the pin and the installed version differ, and it runs when `GATE_LIBRARY_DIR` is set. Then run `GATE_LIBRARY_DIR=<folder> npm run docs:gen` ([ONBOARDING.md](ONBOARDING.md) section 5), which rewrites the limits table in [The node manifest](#the-node-manifest). `npm run docs:check` fails while the table differs, and the `verify` job runs it.

Check `tests/committed-policy.test.ts` after you change `policy/allowed-dependencies.yaml`. It asserts which SDK package names the list holds and that the retired `first-party-packages.yaml` and `signer-digests.yaml` are gone.

### Change a workflow

Read the Workflows and policy section of [AGENTS.md](../AGENTS.md) first. These habits keep a workflow change safe.

- Change `tests/workflow-policy.ts` or its test in the same pull request when the new workflow breaks one of its rules.
- The index build uses scripts of this repo, such as `scripts/pack-node.ts` and `scripts/run-gates.ts`. If you rename or remove a symbol that it imports, `tests/wf-contract.test.ts` fails. A maintainer then runs the index build tests on the branch before the merge.
- Run `actionlint` and `zizmor` with the versions from `.github/workflows/ci.yml`, as [ONBOARDING.md](ONBOARDING.md) section 6 describes.
- Expect a change to `.github/workflows/gate.yml` or `.github/workflows/pr-status.yml` to run only after it merges. GitHub runs the default branch copy of a `workflow_run` workflow, so the pull request itself cannot show the new behavior. For the same reason, the status comment steps that `pr-status.yml` writes before a merge work only after that workflow is on `main`. [TESTABILITY.md](TESTABILITY.md) has the verification steps.

### Review rule

[REVIEW.md](REVIEW.md) lists the review steps of a node pull request. A change under `policy/`, `schemas/`, `scripts/` or `.github/` needs a code owner review.

### Commit format

The rule is in [AGENTS.md](../AGENTS.md) under Conventions, and CI enforces it with `commitlint.config.mjs`. The config skips the machine-written titles of the `uip extension submit` command.
