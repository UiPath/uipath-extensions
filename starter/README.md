# UiPath Extensions Node Starter

This folder is the starter for a Maestro community node. It is a read-only example of the project layout. Copy it, or start with `uip function new` and `uip extension init`.

## What's included

The sample node, Text Cleanup, trims, normalizes and collapses the whitespace of a text value. It is a working example of the layout.

- [uipath-extensions.json](uipath-extensions.json) - the node template, with the version, the display block and the operation name and description.
- [functions/cleanRecord.ts](functions/cleanRecord.ts) - the function that the `cleanRecord` operation runs. It declares the input and output schemas.
- [fixtures/](fixtures/) and [tests/](tests/) - the test cases and the vitest tests.
- [README_TEMPLATE.md](README_TEMPLATE.md) - the README skeleton for your node.

Keep the code under `functions/` and `maestro/`, because the gates accept node code only there.

### Sample operation

| Operation     | Input                                                      | Output          |
| ------------- | ---------------------------------------------------------- | --------------- |
| `cleanRecord` | `text` (string, required, with a non-whitespace character) | `text` (string) |

`cleanRecord` normalizes the text to Unicode NFC, turns every run of whitespace into one space and trims both ends. The input schema rejects text that has only whitespace. If such text still reaches the handler, it fails with the error code `EMPTY_TEXT`.

Input.

```json
{ "text": "  Hello \t\n  world  " }
```

Output.

```json
{ "text": "Hello world" }
```

## Get started

You run four `uip extension` commands, `init`, `upload`, `run` and `submit`. `init` turns a project from `uip function new` into a node, `upload` puts it in your personal workspace, `run` tests it there and `submit` sends the folder to the index repo as one pull request. You need no repository of your own for the node and no release workflow.

1. Get a node folder. Either copy this folder, which already is one, or run `uip function new <name>` and then `uip extension init` in the new folder to make a project that already holds the hello function. The second way does not copy this sample.
2. Follow [docs/ONBOARDING.md](docs/ONBOARDING.md). It turns the sample into your node, tests it with `upload` and `run` and ends with the registration pull request that `submit` opens.
3. Replace this README with [README_TEMPLATE.md](README_TEMPLATE.md), filled in for your node, and delete `README_TEMPLATE.md`. `submit` sends `README.md` and stops while `README_TEMPLATE.md` exists.

## Available scripts

Run these from `starter/` or from your copy.

| Command             | What it does                                             |
| ------------------- | -------------------------------------------------------- |
| `npm ci`            | Installs the dependencies from the lockfile.             |
| `npm run lint`      | Runs `biome check .`.                                    |
| `npm run typecheck` | Runs `tsc` on `functions` and `tests`.                   |
| `npm test`          | Runs the vitest tests.                                   |
| `npm run validate`  | Runs the local gates.                                    |
| `npm run pack`      | Packs the node into a nupkg. It needs `uip` on the PATH. |

A gate that prints `skipped` in `npm run validate` has checked nothing.

The `uip extension` commands for the rest of the path have no script.

- `uip extension upload` uploads the node to your personal workspace and starts no job. It needs `uip login`.
- `uip extension run` starts a job for that upload and prints the output. It needs `uip login`.
- `uip extension submit --security-contact <email>` opens the registration pull request in the index repo. It needs `gh auth login`.

## Docs

This guide ships with the template. Keep it, edit it, or delete the `docs/` folder.

- [Architecture](docs/ARCHITECTURE.md) - the node layout, what `submit` sends and the workflow.
- [Onboarding](docs/ONBOARDING.md) - start a node, run the checks, test it with `upload` and `run`, and submit it.
- [Testability](docs/TESTABILITY.md) - what the tests and `validate` check, and what only `upload`, `run` and the index CI can.

## Resources

- Index of approved nodes: https://github.com/UiPath/uipath-extensions
- SDK: https://www.npmjs.com/package/@uipath/uipath-extensions-sdk
- Gate library: https://www.npmjs.com/package/@uipath/uipath-extensions-gates

## License

Licensed as the `UiPath/uipath-extensions` repository is. See its root `LICENSE`.
