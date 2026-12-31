import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Script } from "node:vm";
import { unzipSync, zipSync } from "fflate";
import { run as defaultRun, isEntryPoint, type Run } from "./exec.ts";
import { requireEnv, runMain, setOutputs } from "./gh-api.ts";
import { isNodeKind, type NodeKind, resolveNodeKind } from "./kind.ts";
import {
  checkLockfileSha512,
  checkLockfileTarballs,
  checkLockfileUrls,
  installedTreeProblems,
  isRecord,
  NPM_REGISTRY,
} from "./lockfile.ts";
import {
  findNodeFolder,
  oldNodeFolderProblem,
  parseNodePath,
} from "./node-path.ts";
import {
  assetsProblem,
  check,
  oneLine,
  REGISTRATION_FILE,
  SOURCE_LIMITS,
  sourceFileProblem,
} from "./patterns.ts";
import { uvLockSourceProblems } from "./pyproject.ts";
import { asSourceRegistration } from "./registration.ts";

export const ARTIFACT_NAME = "node-pack";
export const ARTIFACT_NUPKG = "node.nupkg";
export const ARTIFACT_CONNECTOR = "connector.zip";
export const CONNECTOR_DIR = "app/element";
// fflate writes the zip time in local time, so build it from local parts to pack the same bytes in every timezone.
const CONNECTOR_ZIP_MTIME = new Date(1980, 0, 1, 0, 0, 0);
export const CONNECTOR_KEY =
  /^custom-[a-z0-9]+(?:-[a-z0-9]+)*(?:_[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
export const ARTIFACT_LISTING = "files.txt";
export const ARTIFACT_MANIFEST = "manifest.json";
export const ARTIFACT_ICON = "icon.png";
export const NUPKG_MAX_BYTES = 64 * 1024 * 1024;

export const PACK_TOOLING = {
  uip: { name: "@uipath/cli", version: "1.205.0-preview.290" },
  functionTool: {
    name: "@uipath/function-tool",
    version: "1.205.0-preview.290",
  },
} as const;

// Without these, uip checks the registry once a day and installs a newer CLI or tool over the pinned one.
export const UIP_NO_SELF_UPDATE = {
  UIPATH_CLI_DISABLE_VERSION_SYNC: "1",
  UIPATH_CLI_DISABLE_AUTOINSTALL: "1",
} as const;

const SERVER_RUNNER_DIR = ".uipath/server-runner";
const SERVER_RUNNER_MANIFEST = {
  name: "runner",
  private: true,
  type: "module",
  dependencies: {
    "@uipath/coded-functions-js-runtime": "0.10.1",
    "@uipath/coreipc": "2.5.3",
    tsx: "4.23.15",
    "@microsoft/signalr": "8.0.7",
    "@jridgewell/trace-mapping": "0.3.25",
  },
};

const TOOLS_SOURCE = "scripts/pack-tooling/tools";
const SERVER_RUNNER_SOURCE = "scripts/pack-tooling/server-runner";
const RUNNER_SMOKE_DIR = "runner-smoke";
const TOOLING_FILES = ["package.json", "package-lock.json"];
const TOOLING_MANIFEST_KEYS = ["name", "private", "type", "dependencies"];

const TOOLING_PATHS = [
  ".github/workflows/ci.yml",
  "scripts/pack-node.ts",
  ...[TOOLS_SOURCE, SERVER_RUNNER_SOURCE].flatMap((dir) =>
    TOOLING_FILES.map((file) => `${dir}/${file}`),
  ),
  "scripts/display.ts",
  "scripts/exec.ts",
  "scripts/gh-api.ts",
  "scripts/kind.ts",
  "scripts/lockfile.ts",
  "scripts/node-path.ts",
  "scripts/patterns.ts",
  "scripts/pyproject.ts",
  "scripts/library.ts",
  "scripts/registration.ts",
  "scripts/validate-registration.ts",
  "scripts/versions.ts",
];
const INSTALL_TIMEOUT_MS = 600_000;
const PACK_TIMEOUT_MS = 900_000;
// The Python versions uip function setup accepts; uv sync otherwise takes the newest one requires-python allows.
const FUNCTION_PYTHON = ">=3.11,<3.15";
const PLAN_FILE = "plan.json";

export type Mode = "none" | "tooling" | "node";

export interface Plan {
  mode: Mode;
  folder: string | null;
}

export interface Paths {
  root: string;
  work: string;
  out: string;
}

export interface Deps {
  run: Run;
  output: (values: Record<string, string>) => void;
  env: NodeJS.ProcessEnv;
}

export interface SourceFile {
  path: string;
  size: number;
  sha256: string;
}

export class PackRejected extends Error {
  constructor(problems: string[]) {
    const shown = problems.slice(0, 5).map((p) => oneLine(p, 160));
    const more = problems.length > 5 ? `, and ${problems.length - 5} more` : "";
    super(`the node folder is rejected: ${shown.join("; ")}${more}`);
    this.name = "PackRejected";
  }
}

export function changedNodeFolders(paths: string[]): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    const node = parseNodePath(path);
    if (node) folders.add(node.folder);
  }
  return [...folders].sort();
}

async function changedPaths(
  run: Run,
  root: string,
  base: string,
  head: string,
): Promise<string[]> {
  const result = await run(
    "git",
    [
      "-C",
      root,
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      `${check("commit", base, "base sha")}...${check("commit", head, "head sha")}`,
    ],
    { timeout: 60_000 },
  );
  if (result.code !== 0) {
    throw new Error(`git diff failed: ${oneLine(result.stderr, 300)}`);
  }
  return result.stdout.split("\0").filter((path) => path !== "");
}

// Code-unit order, not localeCompare: the pack job and the gate must agree on every runner locale.
export const compareNames = (a: string, b: string): number =>
  a === b ? 0 : a < b ? -1 : 1;

export async function readFolder(
  folder: string,
  limits: Record<keyof typeof SOURCE_LIMITS, number> = SOURCE_LIMITS,
): Promise<SourceFile[]> {
  const found: { path: string; size: number }[] = [];
  const problems: string[] = [];
  let total = 0;
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(join(folder, dir), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compareNames(a.name, b.name))) {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (found.length > limits.files) return;
      if (entry.isDirectory()) {
        if (path === ".venv") {
          problems.push(
            ".venv is a local Python environment. Set UV_PROJECT_ENVIRONMENT to a path outside the node folder before running uv sync.",
          );
          continue;
        }
        await visit(path);
        continue;
      }
      const shown = JSON.stringify(oneLine(path, 80));
      if (!entry.isFile()) {
        problems.push(`${shown} is not a regular file`);
        continue;
      }
      const problem = sourceFileProblem(path);
      if (problem) problems.push(problem);
      const { size } = await stat(join(folder, path));
      if (size > limits.fileBytes) {
        problems.push(`${shown} is larger than ${limits.fileBytes} bytes`);
      }
      total += size;
      found.push({ path, size });
    }
  };
  await visit("");
  const assets = assetsProblem(found.map((file) => file.path));
  if (assets) problems.push(assets);
  if (found.length > limits.files) {
    problems.push(`the folder holds more than ${limits.files} files`);
  }
  if (total > limits.totalBytes) {
    problems.push(`the folder is larger than ${limits.totalBytes} bytes`);
  }
  if (problems.length > 0) throw new PackRejected(problems);
  return Promise.all(
    found.map(async ({ path, size }) => ({
      path,
      size,
      sha256: createHash("sha256")
        .update(await readFile(join(folder, path)))
        .digest("hex"),
    })),
  );
}

export const formatListing = (files: SourceFile[]): string =>
  files.map((f) => `${f.sha256}  ${f.size}  ${f.path}\n`).join("");

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

async function savePlan(deps: Deps, paths: Paths, result: Plan): Promise<Plan> {
  await mkdir(paths.work, { recursive: true });
  await writeFile(join(paths.work, PLAN_FILE), JSON.stringify(result));
  deps.output({ mode: result.mode });
  return result;
}

async function planFolder(paths: Paths, folder: string): Promise<Plan> {
  await rm(paths.out, { recursive: true, force: true });
  await mkdir(paths.out, { recursive: true });
  await writeFile(
    join(paths.out, ARTIFACT_LISTING),
    formatListing(await readFolder(join(paths.root, folder))),
  );
  return { mode: "node", folder };
}

export async function planNode(
  deps: Deps,
  paths: Paths,
  node: string,
): Promise<Plan> {
  const folder = await findNodeFolder(check("node", node), (found) =>
    isDirectory(join(paths.root, found)),
  ).catch((error: Error) => {
    throw new PackRejected([error.message]);
  });
  if (folder === undefined) {
    throw new PackRejected([`${node} has no node folder under nodes/`]);
  }
  return savePlan(deps, paths, await planFolder(paths, folder));
}

export async function plan(
  deps: Deps,
  paths: Paths,
  range: { base: string; head: string },
): Promise<Plan> {
  const changed = await changedPaths(
    deps.run,
    paths.root,
    range.base,
    range.head,
  );
  const npmrc = changed.find((path) =>
    path.split("/").some((segment) => segment.toLowerCase() === ".npmrc"),
  );
  if (npmrc)
    throw new PackRejected([`${npmrc} is refused, no .npmrc is allowed`]);
  const old = oldNodeFolderProblem(changed);
  if (old !== undefined) throw new PackRejected([old]);
  // A deleted folder holds nothing to pack, so only the folders still there count.
  const folders: string[] = [];
  for (const found of changedNodeFolders(changed)) {
    if (await isDirectory(join(paths.root, found))) folders.push(found);
  }
  if (folders.length > 1) {
    throw new PackRejected([
      `the pull request changes ${folders.length} node folders (${folders.join(", ")}), and one is allowed`,
    ]);
  }
  const [folder] = folders;
  let result: Plan;
  if (folder) {
    result = await planFolder(paths, folder);
  } else if (changed.some((path) => TOOLING_PATHS.includes(path))) {
    result = { mode: "tooling", folder: null };
  } else {
    result = { mode: "none", folder: null };
  }
  return savePlan(deps, paths, result);
}

const readPlan = async (paths: Paths): Promise<Plan> =>
  JSON.parse(await readFile(join(paths.work, PLAN_FILE), "utf8")) as Plan;

const uipDir = (paths: Paths): string => join(paths.work, "uip-tools");

function baseEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = { CI: "true" };
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG"]) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

async function npm(
  deps: Deps,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  what: string,
): Promise<void> {
  // npm runs git, and a git package's prepare script, even with --ignore-scripts; this path cannot run
  const result = await deps.run(
    "npm",
    [...args, "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      ...options,
      env: { ...options.env, NPM_CONFIG_GIT: NO_GIT },
      timeout: INSTALL_TIMEOUT_MS,
    },
  );
  if (result.code !== 0) {
    throw new Error(
      `${what} failed: ${oneLine(result.stderr || result.stdout, 600)}`,
    );
  }
}

async function readLockfile(dir: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(dir, "package-lock.json"), "utf8"));
  } catch {
    throw new PackRejected(["package-lock.json is missing or not valid JSON"]);
  }
}

// uv sync --locked refuses a folder without uv.lock, so only a present one needs reading.
async function requirePypiLock(dir: string): Promise<void> {
  const text = await readFile(join(dir, "uv.lock"), "utf8").catch(
    () => undefined,
  );
  const problems = text === undefined ? [] : uvLockSourceProblems(text);
  if (problems.length > 0) {
    throw new PackRejected(problems.map((problem) => `uv.lock: ${problem}`));
  }
}

function requireNpmjsLockfile(lockfile: unknown, what: string): void {
  const problems = [
    ...checkLockfileUrls(lockfile),
    ...checkLockfileTarballs(lockfile),
    ...checkLockfileSha512(lockfile),
  ];
  if (problems.length > 0) {
    throw new PackRejected(problems.map((problem) => `${what}: ${problem}`));
  }
}

const NO_GIT = "/dev/null/git";

async function registryEnv(
  deps: Deps,
  work: string,
): Promise<NodeJS.ProcessEnv> {
  const npmrc = join(work, "npmrc");
  await mkdir(work, { recursive: true });
  await writeFile(npmrc, `registry=${NPM_REGISTRY}\n`);
  return {
    ...baseEnv(deps.env),
    NPM_CONFIG_USERCONFIG: npmrc,
    NPM_CONFIG_CACHE: join(work, "npm-cache"),
  };
}

async function installDependencies(
  deps: Deps,
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const lockfile = await readLockfile(dir);
  requireNpmjsLockfile(lockfile, "the node lockfile");
  await npm(
    deps,
    ["ci"],
    { cwd: dir, env },
    "installing the node dependencies",
  );
  const problems = await installedTreeProblems(dir, lockfile);
  if (problems.length > 0) {
    throw new PackRejected(
      problems.map((problem) => `the node dependencies: ${problem}`),
    );
  }
}

export async function installNodeDependencies(
  deps: Deps,
  input: {
    dir: string;
    work: string;
  },
): Promise<void> {
  await installDependencies(
    deps,
    input.dir,
    await registryEnv(deps, input.work),
  );
}

const ENTRY_POINTS_FILE = "entry-points.json";

const withoutUniqueId = (value: unknown): unknown => {
  if (!isRecord(value) || !Array.isArray(value.entryPoints)) return value;
  return {
    ...value,
    entryPoints: value.entryPoints.map((point) => {
      if (!isRecord(point)) return point;
      const { uniqueId: _, ...rest } = point;
      return rest;
    }),
  };
};

/** Every file under `dir` but the `.venv` that `uv sync` made, by path relative to `dir`, with its bytes. */
async function snapshotFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name).slice(dir.length + 1);
    if (path === ".venv" || path.startsWith(`.venv/`)) continue;
    files.set(path, await readFile(join(dir, path)));
  }
  return files;
}

/**
 * Put `dir` back to `before`: what `uipath init` added (AGENTS.md, CLAUDE.md,
 * .agent/, the .mermaid diagram, __pycache__) is removed and what it rewrote is
 * restored, so the package holds the pull request's files and no others.
 */
async function restoreFiles(
  dir: string,
  before: Map<string, Buffer>,
): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".venv") continue;
    const kept = [...before.keys()].some(
      (path) => path === entry.name || path.startsWith(`${entry.name}/`),
    );
    if (!kept)
      await rm(join(dir, entry.name), { recursive: true, force: true });
  }
  for (const path of (await snapshotFiles(dir)).keys()) {
    if (!before.has(path)) await rm(join(dir, path), { force: true });
  }
  for (const [path, bytes] of before) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), bytes);
  }
}

export const sameEntryPoints = (
  committed: unknown,
  regenerated: unknown,
): boolean =>
  isDeepStrictEqual(withoutUniqueId(committed), withoutUniqueId(regenerated));

async function nodeKindOfFolder(
  paths: Paths,
  folder: string,
): Promise<NodeKind> {
  const listing = await readdir(join(paths.root, folder));
  let declared: unknown;
  try {
    declared = asSourceRegistration(
      await readFile(join(paths.root, folder, REGISTRATION_FILE), "utf8"),
    ).kind;
  } catch {
    // a missing or invalid registration falls back to the folder; the gate rejects it
  }
  return resolveNodeKind(listing, isNodeKind(declared) ? declared : undefined);
}

const isPythonFunction = (node: NodeKind): boolean =>
  node.kind === "function" && node.language === "python";

const nodeDir = (paths: Paths): string => join(paths.work, "node");
const PYTHON_TEST_FILE = /^(?:test_[\w.-]+|\w[\w.-]*_test)\.py$/;

async function copyNode(
  paths: Paths,
  folder: string,
  options: { omitPythonTestScripts?: boolean } = {},
): Promise<string> {
  const source = join(paths.root, folder);
  const target = nodeDir(paths);
  await rm(target, { recursive: true, force: true });
  await cp(source, target, {
    recursive: true,
    filter: (path) =>
      path !== join(source, REGISTRATION_FILE) &&
      (!options.omitPythonTestScripts ||
        dirname(path) !== source ||
        !PYTHON_TEST_FILE.test(basename(path))),
  });
  return target;
}

const sorted = (pins: unknown): string =>
  JSON.stringify(Object.entries(isRecord(pins) ? pins : {}).sort());

async function stageTooling(
  paths: Paths,
  source: string,
  target: string,
  pins: Record<string, string>,
): Promise<void> {
  const from = join(paths.root, source);
  const read = async (file: string): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(join(from, file), "utf8"));
    } catch {
      throw new Error(`${source}/${file} is missing or not valid JSON`);
    }
  };
  const [manifest, lockfile] = await Promise.all(TOOLING_FILES.map(read));
  const extra = Object.keys(isRecord(manifest) ? manifest : {}).filter(
    (key) => !TOOLING_MANIFEST_KEYS.includes(key),
  );
  if (extra.length > 0) {
    throw new Error(
      `${source}/package.json may not hold ${oneLine(extra.join(", "), 200)}`,
    );
  }
  const found = isRecord(manifest) ? manifest.dependencies : undefined;
  if (sorted(found) !== sorted(pins)) {
    throw new Error(
      `${source}/package.json does not hold the pins of scripts/pack-node.ts`,
    );
  }
  const problems = checkLockfileUrls(lockfile);
  if (problems.length > 0) {
    throw new Error(
      `${source}/package-lock.json: ${oneLine(problems.join("; "), 600)}`,
    );
  }
  await mkdir(target, { recursive: true });
  for (const file of TOOLING_FILES) {
    await copyFile(join(from, file), join(target, file));
  }
}

async function prepareServerRunner(
  deps: Deps,
  paths: Paths,
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const runner = join(dir, SERVER_RUNNER_DIR);
  await stageTooling(
    paths,
    SERVER_RUNNER_SOURCE,
    runner,
    SERVER_RUNNER_MANIFEST.dependencies,
  );
  await npm(
    deps,
    ["ci"],
    { cwd: runner, env },
    "installing the function runtime dependencies",
  );
}

export async function install(deps: Deps, paths: Paths): Promise<void> {
  const { mode, folder } = await readPlan(paths);
  let pythonFunction = false;
  if (mode === "none") {
    console.log("no node folder or packing tool changed, nothing to install");
    return;
  }
  if (mode === "node" && folder) {
    if (await isConnectorFolder(join(paths.root, folder))) {
      await copyNode(paths, folder);
      return;
    }
    const node = await nodeKindOfFolder(paths, folder);
    if (node.kind === "agent") {
      console.log("an agent installs nothing, pack does the work");
      return;
    }
    pythonFunction = isPythonFunction(node);
  }
  const env = await registryEnv(deps, paths.work);

  const tools = uipDir(paths);
  await stageTooling(
    paths,
    TOOLS_SOURCE,
    tools,
    Object.fromEntries(
      Object.values(PACK_TOOLING).map(({ name, version }) => [name, version]),
    ),
  );
  await npm(
    deps,
    ["ci"],
    { cwd: tools, env: env },
    "installing the packing tools",
  );

  if (pythonFunction) {
    // only the pinned packing tools are installed; pack runs uv and no npm install of author code happens
    return;
  }
  if (mode === "node" && folder) {
    const dir = await copyNode(paths, folder);
    await installDependencies(deps, dir, env);
    await prepareServerRunner(deps, paths, dir, env);
  } else if (mode === "tooling") {
    await prepareServerRunner(
      deps,
      paths,
      join(paths.work, RUNNER_SMOKE_DIR),
      env,
    );
  }
}

export const isConnectorFolder = (dir: string): Promise<boolean> =>
  stat(join(dir, CONNECTOR_DIR, "element.json")).then(
    (found) => found.isFile(),
    () => false,
  );

export async function packConnectorFolder(dir: string): Promise<Uint8Array> {
  const files = (await readFolder(dir)).filter((file) =>
    file.path.startsWith(`${CONNECTOR_DIR}/`),
  );
  let element: unknown;
  try {
    element = JSON.parse(
      await readFile(join(dir, CONNECTOR_DIR, "element.json"), "utf8"),
    );
  } catch {
    throw new PackRejected(["element.json is not valid JSON"]);
  }
  const key =
    typeof element === "object" && element !== null && "key" in element
      ? element.key
      : undefined;
  if (typeof key !== "string" || !CONNECTOR_KEY.test(key)) {
    throw new PackRejected(["element.json has no custom- connector key"]);
  }
  // The gate library's packConnector rebuilds this zip and requires the same bytes:
  // keep the code-unit order, mtime and level in step with it.
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const entries: Record<string, [Uint8Array, { mtime: Date; level: 9 }]> = {};
  for (const file of files) {
    entries[`periodic-${key}/${file.path}`] = [
      new Uint8Array(await readFile(join(dir, file.path))),
      { mtime: CONNECTOR_ZIP_MTIME, level: 9 },
    ];
  }
  const zipped = zipSync(entries);
  if (zipped.byteLength > NUPKG_MAX_BYTES) {
    throw new PackRejected([
      `the connector zip is ${zipped.byteLength} bytes, over the cap`,
    ]);
  }
  return zipped;
}

async function findNupkg(folder: string): Promise<string> {
  const found: string[] = [];
  for (const dir of [join(folder, ".uipath"), folder]) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.name.endsWith(".nupkg")) continue;
      if (!entry.isFile())
        throw new PackRejected([`${entry.name} is not a file`]);
      found.push(join(dir, entry.name));
    }
  }
  if (found.length !== 1) {
    throw new PackRejected([
      `packing left ${found.length} nupkg files, not one`,
    ]);
  }
  const [nupkg] = found as [string];
  const { size } = await stat(nupkg);
  if (size === 0 || size > NUPKG_MAX_BYTES) {
    throw new PackRejected([
      `the nupkg is ${size} bytes, over the cap or empty`,
    ]);
  }
  return nupkg;
}

// uip packs a file of a Python function only when it knows the extension or
// packOptions names the file. The index build refuses a package that lacks a
// source file, after the merge, so refuse it here. It does not require fixtures/.
// Only the license and the assets may be named: the package-contents gate refuses
// any other file that uip does not pack on its own.
async function requireSourceInNupkg(
  nupkg: string,
  source: Iterable<string>,
): Promise<void> {
  const packed = new Set<string>();
  unzipSync(await readFile(nupkg), {
    filter: ({ name }) => {
      packed.add(name);
      return false;
    },
  });
  const fix = (path: string): string => {
    if (path === "LICENSE" || path.startsWith("assets/")) {
      return "add it to packOptions.filesIncluded in uipath.json";
    }
    return path === "uv.lock"
      ? "set packOptions.includeUvLock to true in uipath.json"
      : "remove it from the node folder or from the packOptions exclude lists";
  };
  const problems = [...source]
    .filter(
      (path) => !path.startsWith("fixtures/") && !packed.has(`content/${path}`),
    )
    .sort(compareNames)
    .map(
      (path) =>
        `${JSON.stringify(oneLine(path, 80))} is not in the package; ${fix(path)}`,
    );
  if (problems.length > 0) throw new PackRejected(problems);
}

export async function pack(deps: Deps, paths: Paths): Promise<void> {
  const { mode, folder } = await readPlan(paths);
  if (mode === "none") {
    deps.output({ packed: "false" });
    return;
  }
  const env: NodeJS.ProcessEnv = {
    ...baseEnv(deps.env),
    ...UIP_NO_SELF_UPDATE,
    PATH: [
      join(uipDir(paths), "node_modules", ".bin"),
      deps.env.PATH ?? "",
    ].join(delimiter),
  };
  const call = async (
    command: string,
    args: string[],
    timeout: number,
    cwd = paths.root,
    callEnv = env,
  ): Promise<string> => {
    const result = await deps.run(command, args, {
      cwd,
      env: callEnv,
      timeout,
    });
    if (result.code !== 0) {
      throw new Error(
        // The error comes last, after any progress notes, and uip writes it to stdout.
        `${[command, ...args].join(" ")} exited ${result.code}: ${oneLine(`${result.stderr} ${result.stdout}`.slice(-600), 600)}`,
      );
    }
    return result.stdout;
  };
  const requirePinnedUip = async () => {
    const version = (await call("uip", ["--version"], 60_000)).trim();
    console.log(`uip ${version}`);
    if (version !== PACK_TOOLING.uip.version) {
      throw new Error(
        `uip reports ${oneLine(version, 80)}, and the pin is ${PACK_TOOLING.uip.version}`,
      );
    }
  };
  if (mode === "tooling" || !folder) {
    await requirePinnedUip();
    deps.output({ packed: "false" });
    return;
  }
  if (await isConnectorFolder(nodeDir(paths))) {
    await writeFile(
      join(paths.out, ARTIFACT_CONNECTOR),
      await packConnectorFolder(nodeDir(paths)),
    );
    deps.output({ packed: "true" });
    return;
  }
  let pythonSource: string[] = [];
  const node = await nodeKindOfFolder(paths, folder);
  if (node.kind !== "agent") await requirePinnedUip();
  if (node.kind === "agent" || isPythonFunction(node)) {
    const dir = await copyNode(paths, folder, {
      omitPythonTestScripts: isPythonFunction(node),
    });
    const file = join(dir, ENTRY_POINTS_FILE);
    const committed = await readFile(file, "utf8").catch(() => {
      throw new PackRejected([
        "entry-points.json is missing; run uipath init and commit it",
      ]);
    });
    await requirePypiLock(dir);
    if (isPythonFunction(node)) {
      pythonSource = [...(await snapshotFiles(dir)).keys()];
    }
    // --locked refuses a uv.lock that pyproject.toml has moved past; --frozen would install the old set.
    // --no-build installs only the locked wheels, so no package or build backend runs here.
    await call(
      "uv",
      node.kind === "function"
        ? ["sync", "--locked", "--no-build", "--python", FUNCTION_PYTHON]
        : ["sync", "--locked", "--no-build"],
      INSTALL_TIMEOUT_MS,
      dir,
    );
    if (node.kind === "function") {
      const venv = join(dir, ".venv");
      const venvEnv = {
        ...env,
        VIRTUAL_ENV: venv,
        PATH: [join(venv, "bin"), env.PATH].join(delimiter),
      };
      // uip function pack refuses a Python project until setup has recorded its interpreter.
      await call(
        "uip",
        ["function", "setup"],
        INSTALL_TIMEOUT_MS,
        dir,
        venvEnv,
      );
      await call("uip", ["function", "pack"], PACK_TIMEOUT_MS, dir, venvEnv);
    } else {
      const source = await snapshotFiles(dir);
      await call(
        "uv",
        ["run", "--frozen", "uipath", "init"],
        PACK_TIMEOUT_MS,
        dir,
      );
      const regenerated = await readFile(file, "utf8");
      let same = false;
      try {
        same = sameEntryPoints(JSON.parse(committed), JSON.parse(regenerated));
      } catch {
        // unparseable JSON on either side counts as a difference
      }
      if (!same) {
        throw new PackRejected([
          "entry-points.json differs from what uipath init generates",
        ]);
      }
      await restoreFiles(dir, source);
      await call(
        "uv",
        ["run", "--frozen", "uipath", "pack"],
        PACK_TIMEOUT_MS,
        dir,
      );
    }
  } else {
    await call("uip", ["function", "pack"], PACK_TIMEOUT_MS, nodeDir(paths));
  }
  const nupkg = await findNupkg(nodeDir(paths));
  if (pythonSource.length > 0) await requireSourceInNupkg(nupkg, pythonSource);
  await copyFile(nupkg, join(paths.out, ARTIFACT_NUPKG));
  deps.output({ packed: "true" });
}

const TEST_TIMEOUT_MS = 300_000;

async function testScript(dir: string): Promise<string | undefined> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  } catch {
    throw new PackRejected(["package.json is missing or not valid JSON"]);
  }
  const scripts = isRecord(manifest) ? manifest.scripts : undefined;
  const script = isRecord(scripts) ? scripts.test : undefined;
  return typeof script === "string" ? script : undefined;
}

export async function testNode(deps: Deps, paths: Paths): Promise<void> {
  const { mode, folder } = await readPlan(paths);
  if (mode !== "node" || !folder) {
    console.log("no node folder changed, no node tests to run");
    return;
  }
  if (await isConnectorFolder(join(paths.root, folder))) {
    const dir = join(paths.root, folder);
    const scripts = (await readFolder(dir)).filter(
      ({ path }) =>
        /^app\/element\/(?:v4\/scripts|hooks|event-hooks)\//.test(path) &&
        path.endsWith(".js"),
    );
    for (const { path } of scripts) {
      new Script(await readFile(join(dir, path), "utf8"), { filename: path });
    }
    console.log(`Parsed ${scripts.length} connector scripts`);
    return;
  }
  const node = await nodeKindOfFolder(paths, folder);
  if (node.kind === "agent" || isPythonFunction(node)) {
    const dir = await copyNode(paths, folder);
    const files = (await readdir(dir, { withFileTypes: true }))
      .filter((file) => file.isFile() && PYTHON_TEST_FILE.test(file.name))
      .map(({ name }) => name)
      .sort();
    if (files.length === 0) {
      console.log("the Python node has no top-level tests");
      return;
    }
    await requirePypiLock(dir);
    const options = {
      cwd: dir,
      env: baseEnv(deps.env),
      timeout: TEST_TIMEOUT_MS,
    };
    const commands =
      node.kind === "agent"
        ? [
            [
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
          ]
        : files.map((name) => ["run", "--no-sync", "python", name]);
    for (const args of [
      ["sync", "--locked", "--no-install-project", "--no-build"],
      ...commands,
    ]) {
      const result = await deps.run("uv", args, options);
      for (const text of [result.stdout, result.stderr]) {
        if (text !== "") console.log(text);
      }
      if (result.code !== 0) {
        throw new Error(
          `uv ${args[0]} for tests in ${folder} exited ${result.code}`,
        );
      }
    }
    return;
  }
  const dir = await copyNode(paths, folder);
  if ((await testScript(dir)) === undefined) {
    console.log("the node has no test script, so it has no tests to run");
    return;
  }
  const env = baseEnv(deps.env);
  await installDependencies(deps, dir, env);
  const result = await deps.run("npm", ["test", "--ignore-scripts"], {
    cwd: dir,
    env,
    timeout: TEST_TIMEOUT_MS,
  });
  for (const text of [result.stdout, result.stderr]) {
    if (text !== "") console.log(text);
  }
  if (result.code !== 0) {
    throw new Error(`npm test in ${folder} exited ${result.code}`);
  }
}

const PHASES = ["plan", "install", "pack", "test"] as const;

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const phase = process.argv[2];
    if (!PHASES.some((name) => name === phase)) {
      throw new Error(`usage: pack-node.ts ${PHASES.join("|")}`);
    }
    const temp = requireEnv("RUNNER_TEMP");
    const paths: Paths = {
      root: process.cwd(),
      work: join(temp, "pack-work"),
      out: join(temp, ARTIFACT_NAME),
    };
    const deps: Deps = {
      run: defaultRun,
      output: setOutputs,
      env: process.env,
    };
    if (phase === "plan" && process.env.NODE_ID) {
      await planNode(deps, paths, process.env.NODE_ID);
    } else if (phase === "plan") {
      await plan(deps, paths, {
        base: requireEnv("BASE_SHA"),
        head: requireEnv("HEAD_SHA"),
      });
    } else if (phase === "install") {
      await install(deps, paths);
    } else if (phase === "test") {
      await testNode(deps, paths);
    } else {
      await pack(deps, paths);
    }
  });
}
