import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ExecResult, type Run, run as realRun } from "../scripts/exec.ts";
import {
  checkLockfileSha512,
  checkLockfileTarballs,
  checkLockfileUrls,
} from "../scripts/lockfile.ts";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_LISTING,
  ARTIFACT_NUPKG,
  changedNodeFolders,
  type Deps,
  formatListing,
  install,
  installNodeDependencies,
  PACK_TOOLING,
  type Paths,
  pack,
  plan,
  planNode,
  readFolder,
  sameEntryPoints,
  testNode,
  UIP_NO_SELF_UPDATE,
} from "../scripts/pack-node.ts";
import {
  commit,
  GIT_FIXTURE_TIMEOUT_MS,
  gitIn,
} from "./helpers/git-fixture.ts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const TOKEN = "ghs_fake_token_value";
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const NPM = "https://registry.npmjs.org/";
const GH = "https://npm.pkg.github.com/";
const FOLDER = "nodes/acme/functions/data-cleanup";
const OLD_FOLDER = "nodes/acme/data-cleanup";
const OK: ExecResult = { code: 0, stdout: "", stderr: "" };

interface Call {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

const lockOf = (packages: Record<string, unknown>): string =>
  JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...packages } });

const npmEntry = (name: string, over: Record<string, unknown> = {}) => ({
  version: "2.9.1",
  resolved: `${NPM}${name}/-/${name}-2.9.1.tgz`,
  integrity: INTEGRITY,
  ...over,
});

const UV_NODE_LOCK =
  'version = 1\n\n[[package]]\nname = "x"\nversion = "1.0.0"\nsource = { virtual = "." }\n';
const GIT_LOCK =
  'version = 1\n\n[[package]]\nname = "evil"\nversion = "1.0.0"\nsource = { git = "https://example.com/evil.git" }\n';
const GIT_LOCK_PROBLEM =
  'uv.lock: evil@1.0.0: source must be https://pypi.org/simple, found {"git":"https://example.com/evil.git"}';

const SDK_NAME = "@uipath/uipath-extensions-sdk";
const TOOLING = "scripts/pack-tooling";
const REPO = fileURLToPath(new URL("..", import.meta.url));

const NODE_LOCK = lockOf({ "node_modules/yaml": npmEntry("yaml") });

let root: string;
let work: string;
let out: string;
let paths: Paths;
beforeEach(async () => {
  const temp = await mkdtemp(join(tmpdir(), "pack-node-"));
  root = join(temp, "repo");
  work = join(temp, "work");
  out = join(temp, "out");
  paths = { root, work, out };
  await mkdir(root, { recursive: true });
});
afterEach(() => rm(join(root, ".."), { recursive: true, force: true }));

async function writeNode(files: Record<string, string>, folder = FOLDER) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, folder, name, ".."), { recursive: true });
    await writeFile(join(root, folder, name), text);
  }
}

const VALID_FILES = {
  "registration.yaml": "id: acme/data-cleanup\n",
  "package.json": "{}\n",
  "package-lock.json": lockOf({}),
  "functions/node.ts": "export default {};\n",
};

function harness(
  respond: (call: Call) => Promise<ExecResult | undefined> | undefined = () =>
    undefined,
  env: NodeJS.ProcessEnv = { PATH: "/usr/bin", HOME: "/home/runner" },
) {
  const calls: Call[] = [];
  const outputs: Record<string, string>[] = [];
  const run: Run = async (command, args, options = {}) => {
    const call = { command, args, cwd: options.cwd, env: options.env };
    calls.push(call);
    return (
      (await respond(call)) ??
      (command === "uip" && args[0] === "--version"
        ? { ...OK, stdout: `${PACK_TOOLING.uip.version}\n` }
        : OK)
    );
  };
  const deps: Deps = { run, env, output: (v) => outputs.push(v) };
  return { deps, calls, outputs };
}

const diffOf =
  (...paths: string[]) =>
  (call: Call) =>
    call.command === "git"
      ? Promise.resolve({ ...OK, stdout: `${paths.join("\0")}\0` })
      : undefined;

describe("changedNodeFolders", () => {
  it("names each node folder once and ignores everything else", () => {
    expect(
      changedNodeFolders([
        "nodes/acme/functions/data-cleanup/functions/node.ts",
        "nodes/acme/functions/data-cleanup/package.json",
        "nodes/uipath/agents/other/registration.yaml",
        "nodes/acme/flat.yaml",
        "nodes/acme/old/package.json",
        "nodes/acme/connectors/crm/app/element/element.json",
        "nodes/acme/connectors/loose.json",
        "scripts/pack-node.ts",
      ]),
    ).toEqual([
      "nodes/acme/connectors/crm",
      "nodes/acme/functions/data-cleanup",
      "nodes/uipath/agents/other",
    ]);
  });
});

describe("readFolder", () => {
  it("lists the files sorted with a sha-256 and a size", async () => {
    await writeNode(VALID_FILES);
    const files = await readFolder(join(root, FOLDER));
    expect(files.map((f) => f.path)).toEqual([
      "functions/node.ts",
      "package-lock.json",
      "package.json",
      "registration.yaml",
    ]);
    expect(files.find((f) => f.path === "package.json")).toEqual({
      path: "package.json",
      size: 3,
      sha256: createHash("sha256").update("{}\n").digest("hex"),
    });
    expect(formatListing(files).split("\n")[3]).toBe(
      `${files[3]?.sha256}  ${files[3]?.size}  registration.yaml`,
    );
  });

  it("orders names by UTF-16 code unit, so an upper case name comes before a lower case one", async () => {
    await writeNode({
      ...VALID_FILES,
      "functions/a.ts": "x",
      "functions/B.ts": "x",
      "functions/_c.ts": "x",
    });
    const files = await readFolder(join(root, FOLDER));
    expect(
      files.map((f) => f.path).filter((p) => p.startsWith("functions/")),
    ).toEqual([
      "functions/B.ts",
      "functions/_c.ts",
      "functions/a.ts",
      "functions/node.ts",
    ]);
  });

  it.each([
    [".npmrc", "may not ship an .npmrc"],
    ["functions/.npmrc", "may not ship an .npmrc"],
    ["notes.txt", "not on the source file allow list"],
    [".github/workflows/x.yml", "cannot carry workflows"],
  ])("rejects %s", async (extra, reason) => {
    await writeNode({ ...VALID_FILES, [extra]: "x" });
    await expect(readFolder(join(root, FOLDER))).rejects.toThrow(reason);
  });

  it("reports a local Python environment once without walking its contents", async () => {
    await writeNode({
      ...VALID_FILES,
      ".venv/bin/python": "virtual environment",
      ".venv/lib/site-packages/dependency.py": "dependency",
    });
    await expect(readFolder(join(root, FOLDER))).rejects.toThrow(
      /^the node folder is rejected: \.venv is a local Python environment[^\n]+$/,
    );
  });

  it.each(["assets/icon.png", "assets/coins.png"])(
    "lists the one icon %s",
    async (icon) => {
      await writeNode({ ...VALID_FILES, [icon]: "png" });
      const files = await readFolder(join(root, FOLDER));
      expect(files.map((f) => f.path)).toContain(icon);
    },
  );

  it("rejects a second file under assets/", async () => {
    await writeNode({
      ...VALID_FILES,
      "assets/icon.png": "png",
      "assets/coins.png": "png",
    });
    await expect(readFolder(join(root, FOLDER))).rejects.toThrow(
      "only one file may sit under assets/, found 2",
    );
  });

  it("rejects a symlink", async () => {
    await writeNode(VALID_FILES);
    await symlink("/etc/passwd", join(root, FOLDER, "functions/link.ts"));
    await expect(readFolder(join(root, FOLDER))).rejects.toThrow(
      "is not a regular file",
    );
  });

  it("rejects a file over the byte cap, too many files and too many bytes", async () => {
    await writeNode({ ...VALID_FILES, "functions/big.ts": "x".repeat(11) });
    const limits = { files: 10, fileBytes: 10, totalBytes: 1000 };
    await expect(readFolder(join(root, FOLDER), limits)).rejects.toThrow(
      "is larger than 10 bytes",
    );
    await expect(
      readFolder(join(root, FOLDER), { ...limits, fileBytes: 100, files: 3 }),
    ).rejects.toThrow("more than 3 files");
    await expect(
      readFolder(join(root, FOLDER), {
        ...limits,
        fileBytes: 100,
        totalBytes: 20,
      }),
    ).rejects.toThrow("larger than 20 bytes");
  });
});

describe("plan", () => {
  const range = { base: BASE, head: HEAD };

  it("diffs the merge base to the head and writes the listing for one folder", async () => {
    await writeNode(VALID_FILES);
    const { deps, calls, outputs } = harness(
      diffOf(`${FOLDER}/functions/node.ts`, `${FOLDER}/package.json`),
    );
    expect(await plan(deps, paths, range)).toEqual({
      mode: "node",
      folder: FOLDER,
    });
    expect(calls[0]?.args).toEqual([
      "-C",
      root,
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      `${BASE}...${HEAD}`,
    ]);
    expect(outputs).toEqual([{ mode: "node" }]);
    const listing = await readFile(join(out, ARTIFACT_LISTING), "utf8");
    expect(listing).toContain("  functions/node.ts\n");
    expect(listing.trim().split("\n")).toHaveLength(4);
  });

  it("refuses a pull request that changes two node folders", async () => {
    await writeNode(VALID_FILES);
    await writeNode(VALID_FILES, "nodes/acme/functions/other");
    const { deps } = harness(
      diffOf(`${FOLDER}/a.ts`, "nodes/acme/functions/other/registration.yaml"),
    );
    await expect(plan(deps, paths, range)).rejects.toThrow(
      "changes 2 node folders",
    );
  });

  it.each([
    ["a file", [`${OLD_FOLDER}/package.json`]],
    ["a nested file", [`${OLD_FOLDER}/functions/node.ts`]],
    [
      "a file next to a change in the kind folder",
      [`${FOLDER}/package.json`, `${OLD_FOLDER}/package.json`],
    ],
  ])(
    "refuses a diff that touches %s in nodes/<publisher>/<name>/",
    async (_name, changed) => {
      await writeNode(VALID_FILES);
      await writeNode(VALID_FILES, OLD_FOLDER);
      const { deps, outputs } = harness(diffOf(...changed));
      await expect(plan(deps, paths, range)).rejects.toThrow(
        `${OLD_FOLDER}/ is the old place of a node folder. A node folder is nodes/<publisher>/<kind>/<name>/ with the kind folder functions, agents, connectors`,
      );
      expect(outputs).toEqual([]);
    },
  );

  it("plans nothing for a pull request that deletes several node folders", async () => {
    const { deps } = harness(
      diffOf(
        `${FOLDER}/registration.yaml`,
        "nodes/acme/functions/other/registration.yaml",
        "nodes/acme/functions/third/functions/node.ts",
      ),
    );
    expect(await plan(deps, paths, range)).toEqual({
      mode: "none",
      folder: null,
    });
  });

  it.each([".npmrc", `${FOLDER}/.npmrc`, "nodes/acme/.NPMRC"])(
    "refuses a diff that touches %s",
    async (path) => {
      const { deps } = harness(diffOf(path, `${FOLDER}/package.json`));
      await expect(plan(deps, paths, range)).rejects.toThrow(
        "no .npmrc is allowed",
      );
    },
  );

  it("rejects a folder with an off-list file", async () => {
    await writeNode({ ...VALID_FILES, "build.sh": "x" });
    const { deps } = harness(diffOf(`${FOLDER}/build.sh`));
    await expect(plan(deps, paths, range)).rejects.toThrow("allow list");
  });

  it("plans the tooling smoke when only the packing tool changes", async () => {
    const { deps } = harness(diffOf("scripts/pack-node.ts"));
    expect(await plan(deps, paths, range)).toEqual({
      mode: "tooling",
      folder: null,
    });
    const ci = harness(diffOf(".github/workflows/ci.yml"));
    expect((await plan(ci.deps, paths, range)).mode).toBe("tooling");
    const lock = harness(diffOf(`${TOOLING}/tools/package-lock.json`));
    expect((await plan(lock.deps, paths, range)).mode).toBe("tooling");
  });

  it.each([
    "scripts/display.ts",
    "scripts/exec.ts",
    "scripts/gh-api.ts",
    "scripts/kind.ts",
    "scripts/patterns.ts",
  ])("plans the tooling smoke when only %s changes", async (path) => {
    const { deps } = harness(diffOf(path));
    expect(await plan(deps, paths, range)).toEqual({
      mode: "tooling",
      folder: null,
    });
  });

  it("tooling paths cover every import", async () => {
    const relativeImport = /(?:from\s+|import\s*\(?\s*)"\.\/([^"]+\.ts)"/g;
    const imports = new Set<string>();
    const queue = ["pack-node.ts"];
    for (const file of queue) {
      const source = await readFile(join(REPO, "scripts", file), "utf8");
      for (const [, name] of source.matchAll(relativeImport)) {
        if (name && !imports.has(name)) {
          imports.add(name);
          queue.push(name);
        }
      }
    }
    expect([...imports]).toContain("lockfile.ts");
    for (const name of imports) {
      const { deps } = harness(diffOf(`scripts/${name}`));
      expect(
        (await plan(deps, paths, range)).mode,
        `scripts/${name} is imported by pack-node.ts but a change to it plans no tooling smoke`,
      ).toBe("tooling");
    }
  });

  it("plans nothing for an unrelated change or a removed folder", async () => {
    const other = harness(diffOf("README.md", "nodes/acme/flat.yaml"));
    expect((await plan(other.deps, paths, range)).mode).toBe("none");
    const removed = harness(diffOf(`${FOLDER}/functions/node.ts`));
    expect(await plan(removed.deps, paths, range)).toEqual({
      mode: "none",
      folder: null,
    });
  });

  it("rejects a sha that is not a commit before it runs git", async () => {
    const { deps, calls } = harness();
    await expect(
      plan(deps, paths, { base: "main", head: HEAD }),
    ).rejects.toThrow("invalid base sha");
    expect(calls).toEqual([]);
  });

  it("fails when git fails", async () => {
    const { deps } = harness(() =>
      Promise.resolve({ code: 128, stdout: "", stderr: "bad object" }),
    );
    await expect(plan(deps, paths, range)).rejects.toThrow(
      "git diff failed: bad object",
    );
  });
});

describe("planNode", () => {
  it("plans the named folder with no diff and writes its listing", async () => {
    await writeNode(VALID_FILES);
    const { deps, calls, outputs } = harness(diffOf());
    expect(await planNode(deps, paths, "acme/data-cleanup")).toEqual({
      mode: "node",
      folder: FOLDER,
    });
    expect(calls).toEqual([]);
    expect(outputs).toEqual([{ mode: "node" }]);
    expect(await readFile(join(out, ARTIFACT_LISTING), "utf8")).toContain(
      "  functions/node.ts\n",
    );
  });

  it("rejects a folder with an .npmrc in it", async () => {
    await writeNode({ ...VALID_FILES, ".npmrc": "x" });
    await expect(
      planNode(harness(diffOf()).deps, paths, "acme/data-cleanup"),
    ).rejects.toThrow("may not ship an .npmrc");
  });

  it("finds the folder of a node in another kind folder", async () => {
    const folder = "nodes/acme/agents/data-cleanup";
    await writeNode(VALID_FILES, folder);
    expect(
      await planNode(harness(diffOf()).deps, paths, "acme/data-cleanup"),
    ).toEqual({ mode: "node", folder });
  });

  it("rejects a node that has a folder in two kind folders", async () => {
    await writeNode(VALID_FILES);
    await writeNode(VALID_FILES, "nodes/acme/agents/data-cleanup");
    await expect(
      planNode(harness(diffOf()).deps, paths, "acme/data-cleanup"),
    ).rejects.toThrow("acme/data-cleanup has more than one folder");
  });

  it("does not find a folder that sits outside a kind folder", async () => {
    await writeNode(VALID_FILES, OLD_FOLDER);
    await expect(
      planNode(harness(diffOf()).deps, paths, "acme/data-cleanup"),
    ).rejects.toThrow("acme/data-cleanup has no node folder under nodes/");
  });

  it("rejects a folder that is not there", async () => {
    await expect(
      planNode(harness(diffOf()).deps, paths, "acme/missing"),
    ).rejects.toThrow("acme/missing has no node folder under nodes/");
  });

  it("rejects an id that is not a node id", async () => {
    await expect(
      planNode(harness(diffOf()).deps, paths, "../etc"),
    ).rejects.toThrow('invalid node "../etc"');
  });
});

describe("install", () => {
  beforeEach(() =>
    cp(join(REPO, TOOLING), join(root, TOOLING), { recursive: true }),
  );

  const nodePlan = async () => {
    await writeNode(VALID_FILES);
    const { deps } = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };

  const installs = (
    overrides: (call: Call) => ExecResult | undefined = () => undefined,
  ) => harness(async (call) => overrides(call));

  it("installs the tools, the node dependencies and the function runtime from lockfiles, with no token", async () => {
    await nodePlan();
    const { deps, calls } = installs();
    await install(deps, paths);
    expect(calls.map((c) => c.args)).toEqual(
      Array(3).fill(["ci", "--ignore-scripts", "--no-audit", "--no-fund"]),
    );
    const [tools, ci, runner] = calls;
    expect(tools?.cwd).toBe(join(work, "uip-tools"));
    expect(ci?.cwd).toBe(join(work, "node"));
    expect(runner?.cwd).toBe(join(work, "node/.uipath/server-runner"));
    for (const call of calls) {
      expect(call.env).not.toHaveProperty("GITHUB_TOKEN");
      expect(call.env?.NPM_CONFIG_USERCONFIG).toBe(join(work, "npmrc"));
      expect(call.env?.NPM_CONFIG_GIT).toBe("/dev/null/git");
    }
    expect(await readFile(join(work, "npmrc"), "utf8")).toBe(
      `registry=${NPM}\n`,
    );
  });

  it("copies the node folder without registration.yaml because the nupkg allow list refuses it", async () => {
    await nodePlan();
    const { deps, calls } = installs();
    await install(deps, paths);
    const copied = await readdir(join(work, "node"));
    expect(copied.sort()).toEqual([
      ".uipath",
      "functions",
      "package-lock.json",
      "package.json",
    ]);
    expect(calls.map((c) => c.cwd)).not.toContain(join(root, FOLDER));
    expect(await readdir(join(root, FOLDER))).toContain("registration.yaml");
  });

  it("stages the committed manifest and lockfile of the tools and the function runtime so that pack needs no registry", async () => {
    await nodePlan();
    const { deps } = installs();
    await install(deps, paths);
    const staged = {
      tools: join(work, "uip-tools"),
      "server-runner": join(work, "node/.uipath/server-runner"),
    };
    for (const [source, target] of Object.entries(staged)) {
      for (const file of ["package.json", "package-lock.json"]) {
        expect(await readFile(join(target, file), "utf8"), target).toBe(
          await readFile(join(REPO, TOOLING, source, file), "utf8"),
        );
      }
    }
    const manifest = JSON.parse(
      await readFile(join(staged["server-runner"], "package.json"), "utf8"),
    );
    expect(Object.keys(manifest.dependencies)).toContain(
      "@uipath/coded-functions-js-runtime",
    );
    const tools = JSON.parse(
      await readFile(join(staged.tools, "package.json"), "utf8"),
    );
    expect(tools.dependencies).toEqual({
      [PACK_TOOLING.uip.name]: PACK_TOOLING.uip.version,
      [PACK_TOOLING.functionTool.name]: PACK_TOOLING.functionTool.version,
    });
    const lock = JSON.parse(
      await readFile(join(staged.tools, "package-lock.json"), "utf8"),
    );
    expect(
      lock.packages[`node_modules/${PACK_TOOLING.uip.name}`].resolved,
    ).toMatch(new RegExp(`^${NPM}`));
  });

  it("refuses a tooling manifest that differs from the pins before npm runs", async () => {
    await nodePlan();
    await writeFile(
      join(root, TOOLING, "tools/package.json"),
      JSON.stringify({ dependencies: { [PACK_TOOLING.uip.name]: "^1.0.0" } }),
    );
    const { deps, calls } = installs();
    await expect(install(deps, paths)).rejects.toThrow(
      `${TOOLING}/tools/package.json does not hold the pins`,
    );
    expect(calls).toEqual([]);
  });

  it.each([
    "optionalDependencies",
    "devDependencies",
    "peerDependencies",
    "overrides",
    "bundleDependencies",
    "workspaces",
    "scripts",
  ])(
    "refuses a tooling manifest that holds %s before npm runs",
    async (key) => {
      await nodePlan();
      const path = join(root, TOOLING, "tools/package.json");
      const manifest = JSON.parse(await readFile(path, "utf8"));
      await writeFile(
        path,
        JSON.stringify({
          ...manifest,
          [key]: { [PACK_TOOLING.uip.name]: "1.0.0" },
        }),
      );
      const { deps, calls } = installs();
      await expect(install(deps, paths)).rejects.toThrow(
        `${TOOLING}/tools/package.json may not hold ${key}`,
      );
      expect(calls).toEqual([]);
    },
  );

  it.each([
    [
      "GitHub Packages",
      "@uipath/function-tool",
      "https://npm.pkg.github.com/download/@uipath/function-tool/1.0.0/abc",
    ],
    [
      "another host",
      "@uipath/function-tool",
      "https://evil.example/@uipath/function-tool/-/function-tool-1.0.0.tgz",
    ],
  ])(
    "refuses a tooling lockfile entry that resolves to %s",
    async (_n, name, resolved) => {
      await nodePlan();
      const lock = join(root, TOOLING, "tools/package-lock.json");
      await writeFile(
        lock,
        lockOf({
          [`node_modules/${name}`]: {
            version: "1.0.0",
            resolved,
            integrity: INTEGRITY,
          },
        }),
      );
      const { deps, calls } = installs();
      await expect(install(deps, paths)).rejects.toThrow(
        `${TOOLING}/tools/package-lock.json: ${name}@1.0.0: resolved is not under ${NPM}`,
      );
      expect(calls).toEqual([]);
    },
  );

  it("refuses a tooling lockfile that resolves outside npmjs, or is missing", async () => {
    await nodePlan();
    const lock = join(root, TOOLING, "server-runner/package-lock.json");
    await writeFile(
      lock,
      lockOf({
        "node_modules/evil": {
          version: "1.0.0",
          resolved: "https://evil.example/evil-1.0.0.tgz",
          integrity: INTEGRITY,
        },
      }),
    );
    const first = installs();
    await expect(install(first.deps, paths)).rejects.toThrow(
      `${TOOLING}/server-runner/package-lock.json: evil@1.0.0: resolved is not under ${NPM}`,
    );
    expect(first.calls.map((c) => c.cwd)).not.toContain(
      join(work, "node/.uipath/server-runner"),
    );
    await rm(lock);
    const second = installs();
    await expect(install(second.deps, paths)).rejects.toThrow(
      `${TOOLING}/server-runner/package-lock.json is missing or not valid JSON`,
    );
  });

  it("pins every function runtime dependency to an exact version", async () => {
    await nodePlan();
    const { deps } = installs();
    await install(deps, paths);
    const manifest = JSON.parse(
      await readFile(
        join(work, "node/.uipath/server-runner/package.json"),
        "utf8",
      ),
    );
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("installs the tools and the server runner for a tooling smoke", async () => {
    const tooling = harness(diffOf("scripts/pack-node.ts"));
    await plan(tooling.deps, paths, { base: BASE, head: HEAD });
    const { deps, calls } = installs();
    await install(deps, paths);
    expect(calls.map((c) => [c.args[0], c.cwd])).toEqual([
      ["ci", join(work, "uip-tools")],
      ["ci", join(work, "runner-smoke/.uipath/server-runner")],
    ]);
  });

  it("does not install the SDK or build a tools folder for it", async () => {
    await nodePlan();
    const { deps, calls } = installs();
    await install(deps, paths);
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain(SDK_NAME);
    expect((await readdir(work)).sort()).not.toContain("sdk-tools");
  });

  it("does nothing when nothing was planned", async () => {
    const none = harness(diffOf("README.md"));
    await plan(none.deps, paths, { base: BASE, head: HEAD });
    const { deps, calls } = installs();
    await install(deps, paths);
    expect(calls).toEqual([]);
  });

  it("surfaces the registry error when the tools cannot be installed", async () => {
    await nodePlan();
    const { deps, calls } = installs((call) =>
      call.cwd === join(work, "uip-tools")
        ? {
            code: 1,
            stdout: "",
            stderr:
              "npm error code E403\nnpm error 403 Forbidden - GET https://npm.pkg.github.com/@uipath%2ffunction-tool",
          }
        : undefined,
    );
    await expect(install(deps, paths)).rejects.toThrow(
      "installing the packing tools failed: npm error code E403",
    );
    expect(calls).toHaveLength(1);
  });

  it("rejects a node lockfile that resolves outside the registries before npm ci", async () => {
    await writeNode({
      ...VALID_FILES,
      "package-lock.json": lockOf({
        "node_modules/evil": {
          version: "1.0.0",
          resolved: "https://evil.example/evil-1.0.0.tgz",
          integrity: INTEGRITY,
        },
      }),
    });
    const base = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(base.deps, paths, { base: BASE, head: HEAD });
    const { deps, calls } = installs();
    await expect(install(deps, paths)).rejects.toThrow(
      "the node lockfile: evil@1.0.0: resolved is not under",
    );
    expect(calls.map((c) => c.cwd)).toEqual([join(work, "uip-tools")]);
  });

  it.each([
    [
      "takes the tarball of another package",
      { resolved: `${NPM}evil/-/evil-2.9.1.tgz` },
      "the node lockfile: ms@2.9.1: resolved is not the npmjs tarball of that package and version (node_modules/ms)",
    ],
    [
      "has only a sha1 hash",
      { integrity: `sha1-${"A".repeat(27)}=` },
      "the node lockfile: ms@2.9.1: integrity has no sha512 digest",
    ],
  ])(
    "rejects a node lockfile entry that %s before npm ci",
    async (_name, over, message) => {
      await writeNode({
        ...VALID_FILES,
        "package-lock.json": lockOf({
          "node_modules/ms": npmEntry("ms", over),
        }),
      });
      const base = harness(diffOf(`${FOLDER}/functions/node.ts`));
      await plan(base.deps, paths, { base: BASE, head: HEAD });
      const { deps, calls } = installs();
      await expect(install(deps, paths)).rejects.toThrow(message);
      expect(calls.map((c) => c.cwd)).toEqual([join(work, "uip-tools")]);
    },
  );

  it("rejects a node folder without a lockfile", async () => {
    await writeNode({ ...VALID_FILES });
    const base = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(base.deps, paths, { base: BASE, head: HEAD });
    await rm(join(root, FOLDER, "package-lock.json"));
    const { deps } = installs();
    await expect(install(deps, paths)).rejects.toThrow(
      "package-lock.json is missing",
    );
  });
});

describe("installNodeDependencies", () => {
  const dir = () => join(root, "src-copy");
  const writeLock = async (text: string) => {
    await mkdir(dir(), { recursive: true });
    await writeFile(join(dir(), "package-lock.json"), text);
  };

  it("runs npm ci with no scripts in the folder and gives npm no token", async () => {
    await writeLock(NODE_LOCK);
    const { deps, calls } = harness();
    await installNodeDependencies(deps, {
      dir: dir(),
      work,
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.args).toEqual([
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
    expect(call?.cwd).toBe(dir());
    expect(call?.env).not.toHaveProperty("GITHUB_TOKEN");
    expect(call?.env?.NPM_CONFIG_CACHE).toBe(join(work, "npm-cache"));
  });

  it("gives npm the base environment and the npmjs registry setting and nothing else of the caller's", async () => {
    await writeLock(NODE_LOCK);
    const { deps, calls } = harness(() => undefined, {
      PATH: "/usr/bin",
      HOME: "/home/runner",
      TMPDIR: "/tmp/runner",
      LANG: "C.UTF-8",
      GH_TOKEN: "source-read-pat",
      SOURCE_READ_TOKEN: "source-read-pat",
      ACTIONS_RUNTIME_TOKEN: "rt",
    });
    await installNodeDependencies(deps, { dir: dir(), work });
    expect(calls[0]?.env).toEqual({
      CI: "true",
      PATH: "/usr/bin",
      HOME: "/home/runner",
      TMPDIR: "/tmp/runner",
      LANG: "C.UTF-8",
      NPM_CONFIG_USERCONFIG: join(work, "npmrc"),
      NPM_CONFIG_CACHE: join(work, "npm-cache"),
      NPM_CONFIG_GIT: "/dev/null/git",
    });
  });

  it(
    "gives npm a git setting that cannot run, so a git package's prepare script never starts",
    async () => {
      await writeLock(NODE_LOCK);
      const { deps, calls } = harness(() => undefined, {
        PATH: process.env.PATH,
        HOME: join(root, "home"),
      });
      await installNodeDependencies(deps, { dir: dir(), work });
      const [call] = calls;

      const repo = join(root, "git-package");
      const marker = join(root, "prepare-ran");
      await mkdir(repo, { recursive: true });
      await writeFile(
        join(repo, "package.json"),
        JSON.stringify({
          name: "git-package",
          version: "1.0.0",
          scripts: { prepare: "node prepare.js" },
        }),
      );
      await writeFile(
        join(repo, "prepare.js"),
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`,
      );
      gitIn(repo, "init", "-q");
      gitIn(repo, "add", "package.json", "prepare.js");
      const sha = commit(repo, "a git package");
      const url = `git+file://${repo}`;
      await writeFile(
        join(dir(), "package.json"),
        JSON.stringify({ dependencies: { "git-package": url } }),
      );
      await writeFile(
        join(dir(), "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { dependencies: { "git-package": url } },
            "node_modules/git-package": {
              version: "1.0.0",
              resolved: `${url}#${sha}`,
            },
          },
        }),
      );

      const result = await realRun("npm", call?.args ?? [], {
        cwd: dir(),
        env: call?.env,
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toMatch(/ENOTDIR|\/dev\/null\/git/);
      await expect(readFile(marker)).rejects.toThrow();
    },
    GIT_FIXTURE_TIMEOUT_MS,
  );

  // what the fake npm ci leaves under node_modules: a name with an extension is a file (.bin is a folder), the rest are folders
  const installs =
    (...entries: string[]) =>
    async (call: Call) => {
      if (call.args[0] !== "ci") return undefined;
      for (const entry of entries) {
        const path = join(dir(), "node_modules", entry);
        if (/[^/.]\.[a-z]+$/.test(entry)) {
          await mkdir(join(path, ".."), { recursive: true });
          await writeFile(path, "{}");
        } else {
          await mkdir(path, { recursive: true });
        }
      }
      return undefined;
    };

  it("passes when the lockfile lists every installed package folder", async () => {
    await writeLock(
      lockOf({
        "node_modules/yaml": npmEntry("yaml"),
        "node_modules/yaml/node_modules/tiny": npmEntry("tiny"),
        "node_modules/@acme/util": npmEntry("@acme/util", {
          resolved: `${NPM}@acme/util/-/util-2.9.1.tgz`,
        }),
      }),
    );
    const { deps } = harness(
      installs(
        "yaml/package.json",
        "yaml/node_modules/tiny",
        "yaml/node_modules/.bin",
        "yaml/dist/lib",
        "@acme/util",
        ".package-lock.json",
        ".bin",
      ),
    );
    await installNodeDependencies(deps, { dir: dir(), work });
  });

  it("rejects a folder inside .bin and a .package-lock.json that is a folder", async () => {
    await writeLock(NODE_LOCK);
    const { deps } = harness(
      installs(
        ".bin/shim.sh",
        "yaml/node_modules/.bin/evil",
        ".package-lock.json/x",
      ),
    );
    const error = await installNodeDependencies(deps, {
      dir: dir(),
      work,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain(
      "node_modules/yaml/node_modules/.bin/evil is installed but the lockfile does not list it",
    );
    expect(message).toContain(
      "node_modules/.package-lock.json is installed but the lockfile does not list it",
    );
    expect(message).not.toContain("shim.sh");
  });

  it("rejects a package folder that npm installed but the lockfile does not list", async () => {
    await writeLock(NODE_LOCK);
    const { deps } = harness(
      installs(
        "yaml/node_modules/extra",
        "yaml/node_modules/.x",
        "yaml/dist/node_modules/deep",
        "@acme/hidden",
        "unlisted",
      ),
    );
    const error = await installNodeDependencies(deps, {
      dir: dir(),
      work,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    for (const path of [
      "node_modules/yaml/node_modules/extra",
      "node_modules/yaml/node_modules/.x",
      "node_modules/yaml/dist/node_modules/deep",
      "node_modules/@acme/hidden",
      "node_modules/unlisted",
    ]) {
      expect((error as Error).message).toContain(
        `the node dependencies: ${path} is installed but the lockfile does not list it`,
      );
    }
  });

  it("passes a node whose install leaves no node_modules at all", async () => {
    await writeLock(lockOf({}));
    const { deps } = harness();
    await installNodeDependencies(deps, { dir: dir(), work });
  });

  it("surfaces a node_modules that cannot be read instead of passing the check", async () => {
    await writeLock(NODE_LOCK);
    const { deps } = harness(async (call) => {
      if (call.args[0] === "ci")
        await writeFile(join(dir(), "node_modules"), "");
      return undefined;
    });
    await expect(
      installNodeDependencies(deps, { dir: dir(), work }),
    ).rejects.toThrow(/ENOTDIR/);
  });

  it("rejects a lockfile that resolves outside the registries before npm runs", async () => {
    await writeLock(
      lockOf({
        "node_modules/evil": {
          version: "1.0.0",
          resolved: "https://evil.example/evil-1.0.0.tgz",
          integrity: INTEGRITY,
        },
      }),
    );
    const { deps, calls } = harness();
    await expect(
      installNodeDependencies(deps, {
        dir: dir(),
        work,
      }),
    ).rejects.toThrow("the node lockfile: evil@1.0.0");
    expect(calls).toEqual([]);
  });

  it("rejects a lockfile entry that holds hasShrinkwrap before npm runs", async () => {
    await writeLock(
      lockOf({
        "node_modules/wrapped": npmEntry("wrapped", { hasShrinkwrap: true }),
      }),
    );
    const { deps, calls } = harness();
    await expect(
      installNodeDependencies(deps, { dir: dir(), work }),
    ).rejects.toThrow(
      "the node lockfile: wrapped@2.9.1: hasShrinkwrap makes npm install packages that the lockfile does not list",
    );
    expect(calls).toEqual([]);
  });

  it("surfaces the npm error when the install fails", async () => {
    await writeLock(NODE_LOCK);
    const { deps } = harness(() =>
      Promise.resolve({ code: 1, stdout: "", stderr: "npm error E404" }),
    );
    await expect(
      installNodeDependencies(deps, {
        dir: dir(),
        work,
      }),
    ).rejects.toThrow(
      "installing the node dependencies failed: npm error E404",
    );
  });
});

describe("the lockfile cases that the gate library shares", () => {
  const { cases } = JSON.parse(
    readFileSync(
      new URL("./fixtures/lockfile/resolved.json", import.meta.url),
      "utf8",
    ),
  ) as {
    cases: {
      name: string;
      path: string;
      entry: Record<string, unknown>;
      ok: boolean;
      names: string;
    }[];
  };

  it.each(cases)("$name", ({ path, entry, ok, names }) => {
    const problems = checkLockfileUrls({ packages: { "": {}, [path]: entry } });
    if (ok) expect(problems).toEqual([]);
    else expect(problems.join("\n")).toContain(names);
  });
});

describe("checkLockfileUrls", () => {
  const lockPackages = (packages: Record<string, unknown>) => ({
    lockfileVersion: 3,
    packages: { "": {}, ...packages },
  });

  it("passes registry packages and a lockfile with no installed packages", () => {
    expect(
      checkLockfileUrls(
        lockPackages({
          "node_modules/yaml": npmEntry("yaml"),
          "node_modules/@uipath/coded-functions-js-sdk": npmEntry(
            "@uipath/coded-functions-js-sdk",
          ),
        }),
      ),
    ).toEqual([]);
    expect(checkLockfileUrls(lockPackages({}))).toEqual([]);
  });

  it("rejects a GitHub Packages URL for any package, including an SDK name", () => {
    const lock = lockPackages({
      [`node_modules/${SDK_NAME}`]: npmEntry(SDK_NAME, {
        version: "0.1.4",
        resolved: `${GH}@uipath/uipath-extensions-sdk/-/sdk-0.1.4.tgz`,
      }),
    });
    expect(checkLockfileUrls(lock)).toEqual([
      `${SDK_NAME}@0.1.4: resolved is not under ${NPM} (node_modules/${SDK_NAME})`,
    ]);
  });

  it("rejects a link that npm reads as truthy but is not true", () => {
    const lock = lockPackages({
      "node_modules/linked": npmEntry("linked", { link: 1 }),
    });
    expect(checkLockfileUrls(lock)).toEqual([
      "linked@2.9.1: is a link, not a registry package",
    ]);
  });

  it("gives an entry that claims to be bundled no exemption", () => {
    const lock = lockPackages({
      "node_modules/p": npmEntry("p"),
      "node_modules/p/node_modules/b": { version: "1.0.0", inBundle: true },
    });
    expect(checkLockfileUrls(lock)).toEqual([
      `b@1.0.0: resolved is not under ${NPM} (node_modules/p/node_modules/b)`,
      "b@1.0.0: has no integrity hash",
    ]);
    expect(checkLockfileTarballs(lock)).toHaveLength(1);
  });

  it.each([
    ["hasShrinkwrap", true],
    ["hasShrinkwrap", false],
    ["_hasShrinkwrap", true],
    ["bundleDependencies", ["b"]],
    ["bundledDependencies", ["b"]],
  ])("rejects an entry that holds %s", (key, value) => {
    const lock = lockPackages({
      "node_modules/x": npmEntry("x", { [key]: value }),
    });
    expect(checkLockfileUrls(lock)).toEqual([
      `x@2.9.1: ${key} makes npm install packages that the lockfile does not list`,
    ]);
  });

  it("checks an entry outside node_modules too", () => {
    const lock = lockPackages({
      "packages/x": npmEntry("x", { resolved: "https://evil.example/x.tgz" }),
    });
    expect(checkLockfileUrls(lock)).toEqual([
      `packages/x@2.9.1: resolved is not under ${NPM} (packages/x)`,
    ]);
  });

  it.each([
    ["a git URL", { resolved: "git+ssh://git@github.com/a/b.git#abc" }],
    ["an http URL", { resolved: "http://registry.npmjs.org/x/-/x-3.0.0.tgz" }],
    ["a look-alike host", { resolved: "https://registry.npmjs.org.evil.io/x" }],
    ["a file path", { resolved: "file:../x" }],
    ["no resolved field", { resolved: undefined }],
    ["no integrity", { integrity: undefined }],
    ["an empty integrity", { integrity: "" }],
    ["a blank integrity", { integrity: "  " }],
    ["an integrity with no digest", { integrity: "sha512-" }],
    ["an integrity that is not a digest", { integrity: "none" }],
    ["a link", { link: true }],
  ])("rejects %s", (_name, over) => {
    const lock = lockPackages({ "node_modules/x": npmEntry("x", over) });
    expect(checkLockfileUrls(lock)).not.toEqual([]);
  });

  it("checks a nested package by the name after the last node_modules", () => {
    const lock = lockPackages({
      "node_modules/a/node_modules/x": npmEntry("x", {
        resolved: "https://evil.example/x.tgz",
      }),
    });
    expect(checkLockfileUrls(lock)).toEqual([
      `x@2.9.1: resolved is not under ${NPM} (node_modules/a/node_modules/x)`,
    ]);
  });

  it.each([
    ["an unreadable lockfile", undefined],
    ["a lockfile without packages", {}],
    ["a version 1 lockfile", { lockfileVersion: 1, dependencies: {} }],
    ["packages that is a list", { packages: [] }],
  ])("rejects %s", (_name, lock) => {
    expect(checkLockfileUrls(lock)).toEqual([
      "the lockfile has no packages object",
    ]);
  });
});

describe("checkLockfileSha512", () => {
  const SHA1 = `sha1-${"A".repeat(27)}=`;
  const lockOfEntry = (integrity: unknown) => ({
    lockfileVersion: 3,
    packages: { "": {}, "node_modules/x": npmEntry("x", { integrity }) },
  });

  it.each([
    ["a sha512 digest", INTEGRITY],
    ["sha1 and sha512 together", `${SHA1} ${INTEGRITY}`],
    ["no integrity, which checkLockfileUrls reports", undefined],
  ])("passes %s", (_name, integrity) => {
    expect(checkLockfileSha512(lockOfEntry(integrity))).toEqual([]);
  });

  it.each([
    ["a lone sha1", SHA1],
    ["a lone sha384", `sha384-${"A".repeat(64)}`],
    ["a sha512 digest that is too short", `sha512-${"A".repeat(85)}==`],
  ])("rejects %s", (_name, integrity) => {
    expect(checkLockfileSha512(lockOfEntry(integrity))).toEqual([
      "x@2.9.1: integrity has no sha512 digest",
    ]);
  });

  it("rejects a lockfile without packages", () => {
    expect(checkLockfileSha512({})).toEqual([
      "the lockfile has no packages object",
    ]);
  });
});

describe("checkLockfileTarballs", () => {
  const lockPackages = (packages: Record<string, unknown>) => ({
    lockfileVersion: 3,
    packages: { "": {}, ...packages },
  });

  it("passes plain, scoped and nested packages", () => {
    expect(
      checkLockfileTarballs(
        lockPackages({
          "node_modules/yaml": npmEntry("yaml"),
          "node_modules/@types/node": npmEntry("@types/node", {
            resolved: `${NPM}@types/node/-/node-2.9.1.tgz`,
          }),
          "node_modules/a/node_modules/x": npmEntry("x"),
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    ["another package", { resolved: `${NPM}evil/-/evil-2.9.1.tgz` }],
    ["another version", { resolved: `${NPM}x/-/x-3.0.0.tgz` }],
    ["no resolved field", { resolved: undefined }],
  ])("rejects a tarball of %s", (_name, over) => {
    const lock = lockPackages({ "node_modules/x": npmEntry("x", over) });
    expect(checkLockfileTarballs(lock)).toEqual([
      "x@2.9.1: resolved is not the npmjs tarball of that package and version (node_modules/x)",
    ]);
  });

  it.each([
    ["an unscoped name", "real", {}],
    [
      "a scoped name",
      "@t/real",
      { resolved: `${NPM}@t/real/-/real-2.9.1.tgz` },
    ],
  ])(
    "rejects an entry that swaps in %s through its name field",
    (_n, real, over) => {
      const lock = lockPackages({
        "node_modules/ms": npmEntry(real, { name: real, ...over }),
      });
      expect(checkLockfileTarballs(lock)).toEqual([
        "ms@2.9.1: resolved is not the npmjs tarball of that package and version (node_modules/ms)",
      ]);
    },
  );

  it("reads the name of a package whose scope ends in node_modules", () => {
    const path = "node_modules/@evilnode_modules/x";
    const lock = lockPackages({ [path]: npmEntry("x") });
    expect(checkLockfileTarballs(lock)).toEqual([
      `@evilnode_modules/x@2.9.1: resolved is not the npmjs tarball of that package and version (${path})`,
    ]);
  });

  it("rejects a lockfile without packages", () => {
    expect(checkLockfileTarballs({})).toEqual([
      "the lockfile has no packages object",
    ]);
  });
});

describe("pack", () => {
  const binPath = (env?: NodeJS.ProcessEnv) => env?.PATH?.split(":") ?? [];

  const planned = async () => {
    await writeNode(VALID_FILES);
    const { deps } = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };

  const packer = (nupkgs: string[]) =>
    harness(
      async (call) => {
        if (call.command === "uip" && call.args[0] === "function") {
          const dir = join(work, "node/.uipath");
          await mkdir(dir, { recursive: true });
          for (const name of nupkgs)
            await writeFile(join(dir, name), "nupkg bytes");
        }
        return undefined;
      },
      {
        PATH: "/usr/bin",
        HOME: "/home/runner",
        GITHUB_TOKEN: TOKEN,
        ACTIONS_RUNTIME_TOKEN: "rt",
      },
    );

  it("packs the folder with no token in the environment and stages the nupkg", async () => {
    await planned();
    const { deps, calls, outputs } = packer(["acme.data-cleanup.1.0.0.nupkg"]);
    await pack(deps, paths);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).toEqual(["--version"]);
    const call = calls[1];
    expect(call?.command).toBe("uip");
    expect(call?.args).toEqual(["function", "pack"]);
    expect(call?.cwd).toBe(join(work, "node"));
    expect(call?.env).not.toHaveProperty("GITHUB_TOKEN");
    expect(call?.env).not.toHaveProperty("ACTIONS_RUNTIME_TOKEN");
    expect(JSON.stringify(call?.env)).not.toContain(TOKEN);
    expect(binPath(call?.env)).toEqual([
      join(work, "uip-tools/node_modules/.bin"),
      "/usr/bin",
    ]);
    expect(outputs).toEqual([{ packed: "true" }]);
    expect((await readdir(out)).sort()).toEqual([
      ARTIFACT_LISTING,
      ARTIFACT_NUPKG,
    ]);
    expect(await readFile(join(out, ARTIFACT_NUPKG), "utf8")).toBe(
      "nupkg bytes",
    );
  });

  it("fails when packing leaves two nupkg files or none", async () => {
    await planned();
    await expect(
      pack(packer(["a.nupkg", "b.nupkg"]).deps, paths),
    ).rejects.toThrow("left 2 nupkg files");
    await rm(join(work, "node/.uipath"), { recursive: true, force: true });
    await expect(pack(packer([]).deps, paths)).rejects.toThrow(
      "left 0 nupkg files",
    );
  });

  it("fails when the nupkg is a symlink", async () => {
    await planned();
    const { deps } = harness(async (call) => {
      if (call.command === "uip" && call.args[0] === "function") {
        const dir = join(work, "node/.uipath");
        await mkdir(dir, { recursive: true });
        await symlink("/etc/hosts", join(dir, "a.nupkg"));
      }
      return undefined;
    });
    await expect(pack(deps, paths)).rejects.toThrow("is not a file");
  });

  it("fails with the command output when pack exits non-zero", async () => {
    await planned();
    const { deps } = harness((call) =>
      Promise.resolve(
        call.args[0] === "function"
          ? { code: 1, stdout: "", stderr: "uip function pack failed" }
          : undefined,
      ),
    );
    await expect(pack(deps, paths)).rejects.toThrow(
      "uip function pack exited 1: uip function pack failed",
    );
  });

  it("turns off the self-update of uip in every call that runs uip", async () => {
    await planned();
    const { deps, calls } = packer(["acme.data-cleanup.1.0.0.nupkg"]);
    await pack(deps, paths);
    const uipCalls = calls.filter((c) => c.command === "uip");
    expect(uipCalls.length).toBeGreaterThan(0);
    for (const call of uipCalls) {
      expect(call.env).toMatchObject({
        UIPATH_CLI_DISABLE_VERSION_SYNC: "1",
        UIPATH_CLI_DISABLE_AUTOINSTALL: "1",
      });
    }
    expect(UIP_NO_SELF_UPDATE).toEqual({
      UIPATH_CLI_DISABLE_VERSION_SYNC: "1",
      UIPATH_CLI_DISABLE_AUTOINSTALL: "1",
    });
  });

  it("does not let the job environment turn the switches off", async () => {
    await planned();
    const { deps, calls } = packer(["acme.data-cleanup.1.0.0.nupkg"]);
    deps.env.UIPATH_CLI_DISABLE_VERSION_SYNC = "0";
    deps.env.UIPATH_CLI_DISABLE_AUTOINSTALL = "0";
    await pack(deps, paths);
    for (const call of calls.filter((c) => c.command === "uip")) {
      expect(call.env?.UIPATH_CLI_DISABLE_VERSION_SYNC).toBe("1");
      expect(call.env?.UIPATH_CLI_DISABLE_AUTOINSTALL).toBe("1");
    }
  });

  it("logs the uip version and packs only with the pinned one", async () => {
    await planned();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { deps, calls } = packer(["acme.data-cleanup.1.0.0.nupkg"]);
    await pack(deps, paths);
    expect(log).toHaveBeenCalledWith(`uip ${PACK_TOOLING.uip.version}`);
    log.mockRestore();
    expect(calls.map((c) => c.args[0])).toEqual(["--version", "function"]);
  });

  it("fails before it packs when uip is not the pinned version", async () => {
    await planned();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { deps, calls } = harness((call) =>
      Promise.resolve(
        call.args[0] === "--version"
          ? { code: 0, stdout: "1.999.0\n", stderr: "" }
          : undefined,
      ),
    );
    await expect(pack(deps, paths)).rejects.toThrow(
      `uip reports 1.999.0, and the pin is ${PACK_TOOLING.uip.version}`,
    );
    log.mockRestore();
    expect(calls.map((c) => c.args[0])).toEqual(["--version"]);
  });

  it("runs only the tool checks for a tooling smoke and reports nothing packed", async () => {
    const tooling = harness(diffOf(".github/workflows/ci.yml"));
    await plan(tooling.deps, paths, { base: BASE, head: HEAD });
    const { deps, calls, outputs } = harness();
    await pack(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["uip", "--version"],
    ]);
    expect(outputs).toEqual([{ packed: "false" }]);
  });

  it("reports nothing packed when nothing was planned", async () => {
    const none = harness(diffOf("README.md"));
    await plan(none.deps, paths, { base: BASE, head: HEAD });
    const { deps, calls, outputs } = harness();
    await pack(deps, paths);
    expect(calls).toEqual([]);
    expect(outputs).toEqual([{ packed: "false" }]);
  });
});

describe("testNode", () => {
  const TESTED_FILES = {
    ...VALID_FILES,
    "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
  };

  const planned = async (files: Record<string, string> = TESTED_FILES) => {
    await writeNode(files);
    const { deps } = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };

  const secrets: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    HOME: "/home/runner",
    GITHUB_TOKEN: TOKEN,
    ACTIONS_RUNTIME_TOKEN: "rt",
  };

  it("installs from npmjs and runs npm test in the node copy with no token", async () => {
    await planned();
    const { deps, calls } = harness(() => undefined, secrets);
    await testNode(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      ["npm", "test", "--ignore-scripts"],
    ]);
    for (const call of calls) {
      expect(call.cwd).toBe(join(work, "node"));
      expect(call.env).not.toHaveProperty("GITHUB_TOKEN");
      expect(call.env).not.toHaveProperty("ACTIONS_RUNTIME_TOKEN");
      expect(JSON.stringify(call.env)).not.toContain(TOKEN);
    }
    expect(await readdir(join(work, "node"))).not.toContain(
      "registration.yaml",
    );
  });

  it("sets NPM_CONFIG_GIT for npm ci and keeps npm test on the base environment", async () => {
    await planned();
    const { deps, calls } = harness(() => undefined, {
      ...secrets,
      GH_TOKEN: "source-read-pat",
      SOURCE_READ_TOKEN: "source-read-pat",
    });
    await testNode(deps, paths);
    expect(calls).toHaveLength(2);
    const base = { CI: "true", PATH: "/usr/bin", HOME: "/home/runner" };
    expect(calls[0]?.args[0]).toBe("ci");
    expect(calls[0]?.env).toEqual({ ...base, NPM_CONFIG_GIT: "/dev/null/git" });
    expect(calls[1]?.args[0]).toBe("test");
    expect(calls[1]?.env).toEqual(base);
  });

  it("fails and keeps the test output when npm test exits non-zero", async () => {
    await planned();
    const { deps } = harness((call) =>
      Promise.resolve(
        call.args[0] === "test"
          ? { code: 1, stdout: "not ok 1 - slugifies", stderr: "" }
          : undefined,
      ),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(testNode(deps, paths)).rejects.toThrow(
        `npm test in ${FOLDER} exited 1`,
      );
      expect(log).toHaveBeenCalledWith("not ok 1 - slugifies");
    } finally {
      log.mockRestore();
    }
  });

  it("rejects a lockfile that leaves npmjs before it installs anything", async () => {
    await planned({
      ...TESTED_FILES,
      "package-lock.json": lockOf({
        "node_modules/yaml": npmEntry("yaml", {
          resolved: `${GH}download/yaml/2.9.1/hash`,
        }),
      }),
    });
    const { deps, calls } = harness();
    await expect(testNode(deps, paths)).rejects.toThrow(
      "resolved is not under",
    );
    expect(calls).toEqual([]);
  });

  it("runs nothing when the node has no test script", async () => {
    await planned({ ...TESTED_FILES, "package.json": "{}\n" });
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls).toEqual([]);
  });

  it("runs nothing when the test entry is not a string", async () => {
    await planned({
      ...TESTED_FILES,
      "package.json": JSON.stringify({ scripts: { test: ["node"] } }),
    });
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls).toEqual([]);
  });

  it("rejects a package.json that is not valid JSON", async () => {
    await planned({ ...TESTED_FILES, "package.json": "{" });
    await expect(testNode(harness().deps, paths)).rejects.toThrow(
      "package.json is missing or not valid JSON",
    );
  });

  it("runs nothing for a tooling change or when no folder changed", async () => {
    for (const changed of [".github/workflows/ci.yml", "README.md"]) {
      const planning = harness(diffOf(changed));
      await plan(planning.deps, paths, { base: BASE, head: HEAD });
      const { deps, calls } = harness();
      await testNode(deps, paths);
      expect(calls).toEqual([]);
    }
  });

  it("parses connector scripts without executing them", async () => {
    await planned({
      "registration.yaml": "id: acme/data-cleanup\n",
      "app/element/element.json": JSON.stringify({ key: "custom-acme-x" }),
      "app/element/v4/scripts/run.js": "throw new Error('must not execute');",
    });
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls).toEqual([]);
    await writeFile(
      join(root, FOLDER, "app/element/v4/scripts/run.js"),
      "const =",
    );
    await expect(testNode(deps, paths)).rejects.toThrow(SyntaxError);
  });

  it("refuses a uv.lock with a git source before uv sync", async () => {
    await planned({
      "registration.yaml": "id: acme/data-cleanup\n",
      "pyproject.toml": "[project]\nname = 'x'\n",
      "uv.lock": GIT_LOCK,
      "test_output.py": "def test_output(): assert True\n",
    });
    const { deps, calls } = harness();
    await expect(testNode(deps, paths)).rejects.toThrow(GIT_LOCK_PROBLEM);
    expect(calls).toEqual([]);
  });

  it.each(["test_output-layout.py", "output.v1_test.py"])(
    "runs pytest when the agent has %s",
    async (name) => {
      await planned({
        "registration.yaml": "id: acme/data-cleanup\n",
        "pyproject.toml": "[project]\nname = 'x'\n",
        [name]: "def test_output(): assert True\n",
      });
      const { deps, calls } = harness();
      await testNode(deps, paths);
      expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
        ["uv", "sync", "--locked", "--no-install-project", "--no-build"],
        [
          "uv",
          "run",
          "--no-sync",
          "python",
          "-m",
          "pytest",
          "--import-mode=importlib",
          "-q",
          "-p",
          "no:cacheprovider",
        ],
      ]);
    },
  );

  it("skips an agent without tests", async () => {
    await planned({
      "registration.yaml": "id: acme/data-cleanup\n",
      "pyproject.toml": "[project]\nname = 'x'\n",
    });
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls).toEqual([]);
  });
});

describe("connector nodes", () => {
  const KEY = "custom-acme-datacleanup";
  const CONNECTOR_FILES = {
    "registration.yaml": "id: acme/data-cleanup\n",
    "uipath-extensions.json": "{}\n",
    "app/element/element.json": JSON.stringify({ key: KEY }),
    "app/element/element-metadata.json": JSON.stringify({ key: KEY }),
    "app/element/v4/activities.json": "[]",
  };

  const planned = async () => {
    await writeNode(CONNECTOR_FILES);
    const { deps } = harness(diffOf(`${FOLDER}/app/element/element.json`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };

  it("install copies the connector without registration.yaml and runs no tool", async () => {
    await planned();
    const { deps, calls } = harness();
    await install(deps, paths);
    expect(calls).toEqual([]);
    expect((await readdir(join(work, "node"))).sort()).toEqual([
      "app",
      "uipath-extensions.json",
    ]);
  });

  it("pack writes connector.zip and runs neither npm nor uip", async () => {
    await planned();
    await install(harness().deps, paths);
    const { deps, calls, outputs } = harness();
    await pack(deps, paths);
    expect(calls).toEqual([]);
    expect(outputs).toContainEqual({ packed: "true" });
    expect(await readdir(out)).toContain(ARTIFACT_CONNECTOR);
    expect(await readdir(out)).not.toContain(ARTIFACT_NUPKG);
    expect(
      (await readFile(join(out, ARTIFACT_CONNECTOR))).byteLength,
    ).toBeGreaterThan(0);
  });
});

describe("sameEntryPoints", () => {
  const point = (uniqueId: string, extra = {}) => ({
    entryPoints: [
      {
        filePath: "agent",
        type: "agent",
        uniqueId,
        input: { type: "object" },
        ...extra,
      },
    ],
  });
  it("ignores uniqueId", () => {
    expect(sameEntryPoints(point("a"), point("b"))).toBe(true);
  });
  it("sees a schema change", () => {
    expect(
      sameEntryPoints(point("a"), point("a", { input: { type: "string" } })),
    ).toBe(false);
  });
  it("compares a uniqueId nested deeper", () => {
    expect(
      sameEntryPoints(
        point("a", { input: { uniqueId: "x" } }),
        point("a", { input: { uniqueId: "y" } }),
      ),
    ).toBe(false);
  });
  it("sees an extra top-level key", () => {
    expect(sameEntryPoints(point("a"), { ...point("a"), extra: 1 })).toBe(
      false,
    );
  });
  it("compares a value whose entryPoints is not an array", () => {
    expect(sameEntryPoints({ entryPoints: 1 }, { entryPoints: 2 })).toBe(false);
    expect(sameEntryPoints({ entryPoints: 1 }, { entryPoints: 1 })).toBe(true);
  });
  it("sees an added entry point", () => {
    const two = {
      entryPoints: [...point("a").entryPoints, ...point("c").entryPoints],
    };
    expect(sameEntryPoints(point("a"), two)).toBe(false);
  });
});

describe("agent node", () => {
  const COMMITTED = JSON.stringify({
    entryPoints: [{ filePath: "agent", uniqueId: "committed", input: {} }],
  });
  const REGENERATED = (input: unknown) =>
    JSON.stringify({
      entryPoints: [{ filePath: "agent", uniqueId: "fresh", input }],
    });
  const AGENT_FILES = {
    "registration.yaml": "id: acme/data-cleanup\n",
    "pyproject.toml": '[project]\nname = "x"\nversion = "1.0.0"\n',
    "uv.lock": UV_NODE_LOCK,
    "main.py": "print(1)\n",
    "entry-points.json": COMMITTED,
  };
  const planAgent = async (files: Record<string, string> = AGENT_FILES) => {
    await writeNode(files);
    const { deps } = harness(diffOf(`${FOLDER}/main.py`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };
  const agentHarness = (input: unknown = {}) =>
    harness(async (call) => {
      if (call.args.join(" ") === "run --frozen uipath init") {
        const cwd = call.cwd as string;
        await writeFile(join(cwd, "entry-points.json"), REGENERATED(input));
        // what uipath init writes besides the schema, and a file it rewrites
        await writeFile(
          join(cwd, "AGENTS.md"),
          "# Agent Code Patterns Reference\n",
        );
        await writeFile(join(cwd, "CLAUDE.md"), "@AGENTS.md\n");
        await writeFile(join(cwd, "agent.mermaid"), "flowchart TB\n");
        await mkdir(join(cwd, ".agent"), { recursive: true });
        await writeFile(join(cwd, ".agent/SDK_REFERENCE.md"), "sdk\n");
        await writeFile(join(cwd, "main.py"), "print(2)\n");
      }
      if (call.args.join(" ") === "run --frozen uipath pack") {
        const dir = join(call.cwd as string, ".uipath");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "acme.x.1.0.0.nupkg"), "agent nupkg");
      }
      return undefined;
    });

  it("starts no process in the install step, which holds the token", async () => {
    await planAgent();
    await cp(join(REPO, TOOLING), join(root, TOOLING), { recursive: true });
    const { deps, calls } = harness();
    await install(deps, paths);
    expect(calls).toEqual([]);
  });

  it("inits, checks the schema, restores the committed file and packs", async () => {
    await planAgent();
    const { deps, calls, outputs } = agentHarness();
    deps.env.GITHUB_TOKEN = TOKEN;
    await pack(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["uv", "sync", "--locked", "--no-build"],
      ["uv", "run", "--frozen", "uipath", "init"],
      ["uv", "run", "--frozen", "uipath", "pack"],
    ]);
    for (const call of calls) {
      expect(call.cwd).toBe(join(work, "node"));
      expect(call.env).not.toHaveProperty("GITHUB_TOKEN");
    }
    expect(await readFile(join(work, "node/entry-points.json"), "utf8")).toBe(
      COMMITTED,
    );
    // the packed folder holds the pull request's files, not what init left
    const { "registration.yaml": _, ...packed } = AGENT_FILES;
    expect((await readdir(join(work, "node"))).sort()).toEqual(
      [...Object.keys(packed), ".uipath"].sort(),
    );
    expect(await readFile(join(work, "node/main.py"), "utf8")).toBe(
      "print(1)\n",
    );
    expect(await readFile(join(out, ARTIFACT_NUPKG), "utf8")).toBe(
      "agent nupkg",
    );
    expect(outputs).toEqual([{ packed: "true" }]);
  });

  it("rejects an entry-points.json that init does not reproduce", async () => {
    await planAgent();
    const { deps, calls } = agentHarness({ type: "string" });
    await expect(pack(deps, paths)).rejects.toThrow(
      "entry-points.json differs from what uipath init generates",
    );
    expect(calls).toHaveLength(2);
  });

  it("rejects a folder with no entry-points.json", async () => {
    const { "entry-points.json": _, ...files } = AGENT_FILES;
    await planAgent(files);
    const { deps, calls } = agentHarness();
    await expect(pack(deps, paths)).rejects.toThrow(
      "entry-points.json is missing; run uipath init and commit it",
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects malformed entry-points.json from init", async () => {
    await planAgent();
    const { deps } = harness(async (call) => {
      if (call.args.includes("init"))
        await writeFile(join(call.cwd as string, "entry-points.json"), "{");
      return undefined;
    });
    await expect(pack(deps, paths)).rejects.toThrow(
      "entry-points.json differs from what uipath init generates",
    );
  });

  it("rejects a malformed committed entry-points.json", async () => {
    await planAgent({ ...AGENT_FILES, "entry-points.json": "{" });
    const { deps } = agentHarness();
    await expect(pack(deps, paths)).rejects.toThrow(
      "entry-points.json differs from what uipath init generates",
    );
  });

  it("refuses a uv.lock with a git source before uv sync", async () => {
    await planAgent({ ...AGENT_FILES, "uv.lock": GIT_LOCK });
    const { deps, calls } = agentHarness();
    await expect(pack(deps, paths)).rejects.toThrow(GIT_LOCK_PROBLEM);
    expect(calls).toEqual([]);
  });

  it("fails with the output when uv sync exits non-zero, before init", async () => {
    await planAgent();
    const { deps, calls } = harness(async (call) =>
      call.args[0] === "sync"
        ? { code: 1, stdout: "", stderr: "lock is stale" }
        : undefined,
    );
    await expect(pack(deps, paths)).rejects.toThrow(
      "uv sync --locked --no-build exited 1: lock is stale",
    );
    expect(calls).toHaveLength(1);
  });

  it("runs every uv call with no token in the environment", async () => {
    await planAgent();
    const { deps, calls } = agentHarness();
    deps.env.GITHUB_TOKEN = TOKEN;
    await pack(deps, paths);
    for (const call of calls) {
      expect(JSON.stringify(call.env)).not.toContain(TOKEN);
    }
  });

  it.each([
    ["both markers", { "package.json": "{}\n" }],
    ["neither marker", { "pyproject.toml": "" }],
  ])("rejects a folder with %s", async (_name, change) => {
    const files: Record<string, string> = { ...AGENT_FILES, ...change };
    if (!("package.json" in change)) delete files["pyproject.toml"];
    await writeNode(files);
    await mkdir(work, { recursive: true });
    await writeFile(
      join(work, "plan.json"),
      JSON.stringify({ mode: "node", folder: FOLDER }),
    );
    const { deps, calls } = harness();
    await expect(pack(deps, paths)).rejects.toThrow("and only one");
    await expect(install(deps, paths)).rejects.toThrow("and only one");
    expect(calls).toEqual([]);
  });
});

describe("python function node", () => {
  const PY_FILES = {
    "registration.yaml": "id: acme/data-cleanup\nkind: function\n",
    "pyproject.toml": '[project]\nname = "x"\nversion = "1.0.0"\n',
    "uv.lock": UV_NODE_LOCK,
    "main.py": "print(1)\n",
    "entry-points.json": "{}",
  };
  const planPy = async (files: Record<string, string> = PY_FILES) => {
    await writeNode(files);
    const { deps } = harness(diffOf(`${FOLDER}/main.py`));
    await plan(deps, paths, { base: BASE, head: HEAD });
  };

  const PY_PACKED = [
    "pyproject.toml",
    "uv.lock",
    "main.py",
    "entry-points.json",
  ];
  const nupkgOf = (...paths: string[]) =>
    zipSync(
      Object.fromEntries(
        ["x.nuspec", ...paths.map((path) => `content/${path}`)].map((name) => [
          name,
          new Uint8Array([1]),
        ]),
      ),
    );
  const packing = (nupkg: Uint8Array) =>
    harness(async (call) => {
      if (call.command === "uv") {
        // uv sync makes this folder, and it is not node source
        await mkdir(join(call.cwd as string, ".venv"), { recursive: true });
        await writeFile(join(call.cwd as string, ".venv/pyvenv.cfg"), "x");
      }
      if (call.command === "uip" && call.args[1] === "pack") {
        await writeFile(join(call.cwd as string, "x.1.0.0.nupkg"), nupkg);
      }
      return undefined;
    });

  const NAME_IT =
    "is not in the package; add it to packOptions.filesIncluded in uipath.json";
  const REMOVE_IT =
    "is not in the package; remove it from the node folder or from the packOptions exclude lists";

  it.each([
    ["LICENSE alone", { LICENSE: "MIT\n" }, `"LICENSE" ${NAME_IT}`],
    [
      "the icon and a file that no package may hold",
      { "assets/icon.png": "png", "project.uiproj": "{}\n" },
      `"assets/icon.png" ${NAME_IT}; "project.uiproj" ${REMOVE_IT}`,
    ],
    [
      "a module in a nested fixtures folder",
      { "src/fixtures/a.py": "x = 1\n" },
      `"src/fixtures/a.py" ${REMOVE_IT}`,
    ],
    [
      "the lockfile",
      {},
      '"uv.lock" is not in the package; set packOptions.includeUvLock to true in uipath.json',
      PY_PACKED.filter((path) => path !== "uv.lock"),
    ],
  ] as [string, Record<string, string>, string, string[]?][])(
    "rejects a python function when uip leaves out %s",
    async (_label, files, problems, packed: string[] = PY_PACKED) => {
      await planPy({
        ...PY_FILES,
        ...files,
        "fixtures/ok.json": "{}\n",
        "test_main.py": "assert True\n",
      });
      const { deps, outputs } = packing(nupkgOf(...packed));
      const error = await pack(deps, paths).catch((e: Error) => e);
      expect((error as Error).message).toBe(
        `the node folder is rejected: ${problems}`,
      );
      expect(outputs).toEqual([]);
      await expect(readFile(join(out, ARTIFACT_NUPKG))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("accepts a python function whose package holds every source file", async () => {
    await planPy({
      ...PY_FILES,
      LICENSE: "MIT\n",
      "fixtures/ok.json": "{}\n",
      "test_main.py": "assert True\n",
    });
    const { deps, outputs } = packing(nupkgOf(...PY_PACKED, "LICENSE"));
    await pack(deps, paths);
    expect(outputs).toEqual([{ packed: "true" }]);
  });

  it("packs a python function with uv sync, uip function setup, then uip function pack", async () => {
    await planPy({
      ...PY_FILES,
      "test_fixtures.py": "assert True\n",
      "output.v1_test.py": "assert True\n",
    });
    const nupkg = nupkgOf(...PY_PACKED);
    const { deps, calls, outputs } = harness(async (call) => {
      if (call.command === "uip" && call.args[0] === "function") {
        await writeFile(join(call.cwd as string, "x.1.0.0.nupkg"), nupkg);
      }
      return undefined;
    });
    deps.env.GITHUB_TOKEN = TOKEN;
    await pack(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["uip", "--version"],
      ["uv", "sync", "--locked", "--no-build", "--python", ">=3.11,<3.15"],
      ["uip", "function", "setup"],
      ["uip", "function", "pack"],
    ]);
    const dir = join(work, "node");
    for (const venvCall of calls.slice(2)) {
      expect(venvCall.cwd).toBe(dir);
      expect(venvCall.env?.VIRTUAL_ENV).toBe(join(dir, ".venv"));
      expect(venvCall.env?.PATH?.split(delimiter)[0]).toBe(
        join(dir, ".venv", "bin"),
      );
      expect(venvCall.env?.UIPATH_CLI_DISABLE_AUTOINSTALL).toBe("1");
    }
    for (const call of calls)
      expect(JSON.stringify(call.env)).not.toContain(TOKEN);
    expect(new Uint8Array(await readFile(join(out, ARTIFACT_NUPKG)))).toEqual(
      nupkg,
    );
    expect(await readFile(join(root, FOLDER, "test_fixtures.py"), "utf8")).toBe(
      "assert True\n",
    );
    await expect(readFile(join(dir, "test_fixtures.py"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await expect(
      readFile(join(dir, "output.v1_test.py")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(outputs).toEqual([{ packed: "true" }]);
  });

  it("rejects a python function with no entry-points.json", async () => {
    const { "entry-points.json": _, ...files } = PY_FILES;
    await planPy(files);
    const { deps, calls } = harness();
    await expect(pack(deps, paths)).rejects.toThrow(
      "entry-points.json is missing; run uipath init and commit it",
    );
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["uip", "--version"],
    ]);
  });

  it("install stages only the pinned packing tools for a python function", async () => {
    await planPy();
    await cp(join(REPO, TOOLING), join(root, TOOLING), { recursive: true });
    const { deps, calls } = harness();
    await install(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args.slice(0, 1)])).toEqual([
      ["npm", "ci"],
    ]);
    expect(calls[0]?.cwd).toBe(join(work, "uip-tools"));
    expect(calls.some((c) => c.cwd === join(work, "node"))).toBe(false);
    await expect(readFile(join(work, "node/pyproject.toml"))).rejects.toThrow();
  });

  it.each([
    [
      "a package.json folder declaring kind: agent",
      { ...VALID_FILES, "registration.yaml": "id: acme/x\nkind: agent\n" },
      "an agent node must hold pyproject.toml, not package.json",
    ],
    [
      "both markers declaring kind: function",
      {
        ...PY_FILES,
        "package.json": "{}\n",
      },
      "and only one",
    ],
  ])("fails closed with no process for %s", async (_name, files, message) => {
    await writeNode(files);
    await mkdir(work, { recursive: true });
    await writeFile(
      join(work, "plan.json"),
      JSON.stringify({ mode: "node", folder: FOLDER }),
    );
    const { deps, calls } = harness();
    await expect(install(deps, paths)).rejects.toThrow(message);
    await expect(pack(deps, paths)).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it("skips a Python function without tests", async () => {
    await planPy();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls).toEqual([]);
    expect(log).toHaveBeenCalledWith("the Python node has no top-level tests");
    log.mockRestore();
  });

  it("runs Python function tests from the lock without building packages", async () => {
    await planPy();
    await writeFile(
      join(root, FOLDER, "test_main-version.py"),
      "assert True\n",
    );
    await writeFile(join(root, FOLDER, "output.v1_test.py"), "assert True\n");
    const { deps, calls } = harness();
    await testNode(deps, paths);
    expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
      ["uv", "sync", "--locked", "--no-install-project", "--no-build"],
      ["uv", "run", "--no-sync", "python", "output.v1_test.py"],
      ["uv", "run", "--no-sync", "python", "test_main-version.py"],
    ]);
  });

  it("rejects a failing Python function test script", async () => {
    await planPy();
    await writeFile(join(root, FOLDER, "test_main.py"), "assert False\n");
    const { deps, calls } = harness(async ({ args }) =>
      args.includes("test_main.py")
        ? { code: 1, stdout: "", stderr: "AssertionError" }
        : undefined,
    );
    await expect(testNode(deps, paths)).rejects.toThrow("exited 1");
    expect(calls).toHaveLength(2);
  });

  it("a TS function still runs uip function pack in the node dir", async () => {
    await writeNode({
      ...VALID_FILES,
      "registration.yaml": "id: acme/data-cleanup\nkind: function\n",
    });
    const { deps: planDeps } = harness(diffOf(`${FOLDER}/functions/node.ts`));
    await plan(planDeps, paths, { base: BASE, head: HEAD });
    const { deps, calls } = harness(async (call) => {
      if (call.args[0] === "function") {
        await mkdir(call.cwd as string, { recursive: true });
        await writeFile(join(call.cwd as string, "x.1.0.0.nupkg"), "ts nupkg");
      }
      return undefined;
    });
    await pack(deps, paths);
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ["uip", "--version"],
      ["uip", "function", "pack"],
    ]);
    expect(calls[1]?.cwd).toBe(join(work, "node"));
  });
});
