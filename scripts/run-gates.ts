import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ACTIVITIES_FILE, activitiesFrom } from "./activities.ts";
import { connectorKeyFor, readFolderKey } from "./connector-zip.ts";
import { createRegistryClient, fetchJson, postJson } from "./dep-tree-gate.ts";
import {
  compactJson,
  MANIFEST_FILE,
  MAX_MANIFEST_BYTES,
  readNupkgJson,
  UnreadableNupkgError,
} from "./display.ts";
import { run as defaultRun, isEntryPoint, type Run } from "./exec.ts";
import { createApi, type GhApi, requireEnv, runMain } from "./gh-api.ts";
import { gatePassed, type HandOff, parseHandOff } from "./hand-off.ts";
import {
  MAX_PNG_ICON_BYTES,
  readNupkgIcon,
  reencodeIcon,
  renderSvgIcon,
  svgIconProblem,
} from "./icon.ts";
import {
  CONNECTOR_ELEMENT,
  isNodeKind,
  type Kind,
  type Language,
  type NodeKind,
  type PackedRuntime,
  readNupkgRuntime,
  resolveNodeKind,
  runtimeProblem,
} from "./kind.ts";
import {
  type GateResult,
  type Library,
  type LicenseScanClient,
  type Loaded,
  loadLibrary,
  type NodeTemplate,
  type NpmRegistryClient,
  type Policy,
  type PublisherInput,
  type PypiClient,
} from "./library.ts";
import { createLicenseScanner } from "./license-scan.ts";
import { isRecord } from "./lockfile.ts";
import { findNodeFolder, flatPathOf } from "./node-path.ts";
import { readPackArtifact } from "./pack-artifact.ts";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_ICON,
  ARTIFACT_MANIFEST,
  ARTIFACT_NUPKG,
  CONNECTOR_DIR,
  installNodeDependencies,
} from "./pack-node.ts";
import {
  check,
  DEFAULT_ICON_ENTRY,
  ICON_ENTRY,
  oneLine,
  REGISTRATION_FILE,
} from "./patterns.ts";
import {
  readAdvisories,
  readList,
  readMap,
  readPairs,
} from "./policy-files.ts";
import { createPypiClient } from "./pypi-client.ts";
import { createPypiLicenseScanner } from "./pypi-license-scan.ts";
import { pyprojectVersion } from "./pyproject.ts";
import {
  asSourceRegistration,
  type Files,
  indexReader,
  readNodeFiles,
  type SourceRegistration,
  tierOf,
} from "./registration.ts";
import {
  compareHashes,
  compareListing,
  materializeSource,
} from "./source-tree.ts";
import { UIPATH_PUBLISHER } from "./validate-registration.ts";
import { compareVersions, isVersion } from "./versions.ts";

const UNKNOWN_SHA256 = "0".repeat(64);

export function isolatedRun(run: Run, home: string): Run {
  return (command, args, options = {}) =>
    run(command, args, {
      ...options,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CI: "true",
        NO_COLOR: "1",
        npm_config_git: "git",
        npm_config_ignore_scripts: "true",
        npm_config_userconfig: "/dev/null",
      },
    });
}

export async function loadPolicy(
  root: string,
  library: Library,
): Promise<Policy> {
  const list = (name: string) => readList(root, name);
  return {
    ...library.DEFAULT_POLICY,
    reservedNames: await list("reserved-names.yaml"),
    allowedNodeImports: await list("allowed-node-imports.yaml"),
    allowedDependencies: await list("allowed-dependencies.yaml"),
    installScriptExempt: await list("install-script-exempt-packages.yaml"),
    trustedUipathScopePublishers: await list("trusted-uipath-publishers.yaml"),
    pythonAllowedDependencies: await list("python-allowed-dependencies.yaml"),
    pythonAllowedStdlib: await list("python-allowed-stdlib.yaml"),
    pythonBannedApis: await list("python-banned-apis.yaml"),
    pythonImportAliases: await readMap(root, "python-import-aliases.yaml"),
    acceptedAdvisories: await readAdvisories(root, "accepted-advisories.yaml"),
  };
}

const failure = (id: string, message: string): GateResult => ({
  id,
  status: "fail",
  findings: [{ gate: id, severity: "error", message }],
});

const problemsResult = (id: string, problems: string[]): GateResult => ({
  id,
  status: problems.length > 0 ? "fail" : "pass",
  findings: problems.map((message) => ({
    gate: id,
    severity: "error",
    message,
  })),
});

const reviewResult = (id: string, messages: string[]): GateResult => ({
  id,
  status: messages.length > 0 ? "review" : "pass",
  findings: messages.map((message) => ({
    gate: id,
    severity: "review",
    message,
  })),
});

interface Facts {
  sha256: string;
  sourceDigest: string;
}

const buildHandOff = (
  input: { pr: number; headSha: string; node: string; version: string },
  results: GateResult[],
  facts: Facts,
  extra: Partial<HandOff> = {},
): HandOff =>
  parseHandOff(
    JSON.stringify({
      pr: input.pr,
      head_sha: input.headSha,
      node: input.node,
      version: input.version,
      asset_sha256: facts.sha256,
      source_digest: facts.sourceDigest,
      results,
      ...extra,
    }),
  );

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

const ENTRY_POINTS_FILE = "entry-points.json";

// With sourceDir, the packed file must equal the committed one: the pack job runs author code, so its nupkg can hold a schema nobody reviewed.
async function agentEntryPoint(
  nupkgPath: string,
  sourceDir?: string,
): Promise<Record<string, unknown>> {
  const packed = await readNupkgJson(nupkgPath, ENTRY_POINTS_FILE);
  if (
    sourceDir &&
    !isDeepStrictEqual(
      packed,
      await readJson(join(sourceDir, ENTRY_POINTS_FILE)),
    )
  ) {
    throw new Error(
      `${ENTRY_POINTS_FILE} in the nupkg differs from the committed file`,
    );
  }
  return singleEntryPoint(packed);
}

function singleEntryPoint(packed: unknown): Record<string, unknown> {
  const points = isRecord(packed) ? packed.entryPoints : undefined;
  const [first] = Array.isArray(points) ? points : [];
  if (
    !Array.isArray(points) ||
    points.length !== 1 ||
    typeof first !== "object" ||
    first === null ||
    Array.isArray(first)
  ) {
    throw new Error(
      `${ENTRY_POINTS_FILE} in the nupkg must list exactly one entry point`,
    );
  }
  return first as Record<string, unknown>;
}

const buildManifest = async (
  library: Library,
  template: NodeTemplate,
  nupkgPath: string,
  version: string,
  agent: boolean,
  sourceDir?: string,
): Promise<Record<string, unknown>> =>
  agent
    ? library.buildManifest(
        template,
        await agentEntryPoint(nupkgPath, sourceDir),
        version,
      )
    : library.manifestFromPackage(template, nupkgPath, version);

const builtManifestProblem = (
  library: Library,
  manifest: Record<string, unknown>,
): string | undefined =>
  library.manifestProblem(manifest) ||
  (Buffer.byteLength(compactJson(manifest)) > MAX_MANIFEST_BYTES
    ? `the manifest is larger than ${MAX_MANIFEST_BYTES} bytes`
    : undefined);

async function readManifest(
  library: Library,
  dir: string,
  nupkgPath: string,
  version: string,
  agent: boolean,
): Promise<Loaded<Record<string, unknown>>> {
  let manifest: Record<string, unknown>;
  try {
    manifest = await buildManifest(
      library,
      await library.loadTemplate(dir),
      nupkgPath,
      version,
      agent,
      dir,
    );
  } catch (error) {
    return { error: oneLine(errorText(error), 400) };
  }
  const problem = builtManifestProblem(library, manifest);
  return problem
    ? { error: `${MANIFEST_FILE}: ${problem}` }
    : { value: manifest };
}

async function loadSource(
  library: Library,
  dir: string,
  nupkgPath: string,
  version: string,
  agent: boolean,
) {
  const manifest = await readManifest(library, dir, nupkgPath, version, agent);
  const packageJson = agent ? undefined : await library.readPackageJson(dir);
  return {
    manifest: "value" in manifest ? manifest.value : undefined,
    packageJson:
      packageJson && "value" in packageJson ? packageJson.value : undefined,
    problems: [manifest, packageJson].flatMap((loaded) =>
      loaded && "error" in loaded ? [loaded.error] : [],
    ),
    lockfile: await readJson(join(dir, "package-lock.json")),
  };
}

export interface SourceGateInputs {
  repo: string;
  pr: number;
  headSha: string;
  node: string;
  version: string;
  artifactDir: string;
  root: string;
  workDir: string;
}

export interface PrepareDeps {
  api: GhApi;
  runtimeOf: (nupkgPath: string) => Promise<PackedRuntime | undefined>;
  installDependencies: (dir: string) => Promise<void>;
}

export interface FinishDeps {
  isolated: Run;
  registry: NpmRegistryClient;
  scanner: LicenseScanClient;
  pypi: PypiClient;
  library: Library;
}

export interface Prepared {
  facts: Facts;
  nupkgPath: string;
  kind?: Kind;
  language?: Language;
  results: GateResult[];
  stop: boolean;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function readHead(dir: string) {
  try {
    const head = asSourceRegistration(
      await readFile(join(dir, REGISTRATION_FILE), "utf8"),
    );
    return typeof head?.id === "string" ? head : undefined;
  } catch {
    return undefined;
  }
}

function versionsBefore(
  head: { approved?: { version: string }[] },
  version: string,
): string[] {
  const approved = head.approved ?? [];
  const at = approved.findIndex((entry) => entry.version === version);
  return approved
    .slice(0, at < 0 ? approved.length : at)
    .map((entry) => entry.version);
}

const PREPARED_FILE = "prepared.json";

export async function prepareSource(
  deps: PrepareDeps,
  input: SourceGateInputs,
): Promise<Prepared> {
  const stopped = (
    id: string,
    problems: string[],
    facts: Facts,
    nupkgPath = "",
  ): Prepared => ({
    facts,
    nupkgPath,
    results: [problemsResult(id, problems)],
    stop: true,
  });
  const artifact = await readPackArtifact(input.artifactDir);
  if (!artifact.ok) {
    return stopped("pack-artifact", artifact.problems, {
      sha256: UNKNOWN_SHA256,
      sourceDigest: input.headSha,
    });
  }
  const facts = {
    sha256: artifact.nupkg.sha256,
    sourceDigest: input.headSha,
  };
  let packed: PackedRuntime | undefined;
  const connectorArtifact =
    basename(artifact.nupkg.path) === ARTIFACT_CONNECTOR;
  try {
    packed = connectorArtifact
      ? undefined
      : await deps.runtimeOf(artifact.nupkg.path);
  } catch (error) {
    return stopped(
      error instanceof UnreadableNupkgError ? "pack-artifact" : "kind",
      [errorText(error)],
      facts,
      artifact.nupkg.path,
    );
  }
  const sourceDir = join(input.workDir, "source");
  const source = await materializeSource(
    deps.api,
    { repo: input.repo, headSha: input.headSha, node: input.node },
    sourceDir,
  );
  if (!source.ok) return stopped("source-tree", source.problems, facts);
  const paths = source.files.map((file) => file.path);
  const declared = (await readHead(sourceDir))?.kind;
  let node: NodeKind;
  try {
    node = resolveNodeKind(paths, isNodeKind(declared) ? declared : undefined);
  } catch (error) {
    return stopped("kind", [errorText(error)], facts, artifact.nupkg.path);
  }
  const { kind, language } = node;
  const packedKind = connectorArtifact ? "connector" : packed?.kind;
  if ((packedKind ?? "function") !== kind) {
    return stopped(
      "kind",
      [
        `${packedKind === "connector" ? `the artifact is ${ARTIFACT_CONNECTOR}` : `operate.json in the nupkg says ${packedKind ?? "function"}`}, but the folder kind is ${kind}`,
      ],
      facts,
      artifact.nupkg.path,
    );
  }
  const mismatch = runtimeProblem(node, packed);
  if (mismatch) return stopped("kind", [mismatch], facts, artifact.nupkg.path);
  const pythonFunction = kind === "function" && language === "python";
  if (pythonFunction && !paths.includes("uv.lock")) {
    return stopped(
      "kind",
      ["a python function must commit uv.lock"],
      facts,
      artifact.nupkg.path,
    );
  }

  const results: GateResult[] = [
    problemsResult(
      "pack-listing-paths",
      compareListing(source.files, artifact.files),
    ),
    problemsResult(
      "pack-listing-sha256",
      compareHashes(source.files, artifact.files),
    ),
  ];
  if (kind === "function" && language === "node") {
    try {
      await deps.installDependencies(sourceDir);
    } catch (error) {
      results.push(failure("install", errorText(error)));
    }
  }
  return {
    facts,
    nupkgPath: artifact.nupkg.path,
    kind,
    ...(language && { language }),
    results,
    stop: false,
  };
}

interface LastApproved {
  version: string;
  surfaceHash?: string;
  lockfile?: unknown;
}

// The node's registration on the default branch, and the folder it is in, or undefined when the node is new.
async function baseRegistration(
  files: Files,
  node: string,
): Promise<{
  folder: string | undefined;
  registration: SourceRegistration | undefined;
}> {
  const folder = await findNodeFolder(node, (path) =>
    files.has(`${path}/${REGISTRATION_FILE}`),
  );
  const [publisher = "", name = ""] = node.split("/");
  const text = files.get(
    folder ? `${folder}/${REGISTRATION_FILE}` : flatPathOf({ publisher, name }),
  );
  return {
    folder,
    registration: text ? asSourceRegistration(text) : undefined,
  };
}

// Only the default-branch checkout can supply the previous version. The PR
// controls both its registration and its packed artifact.
export async function previousFunction(
  library: Library,
  input: Pick<SourceGateInputs, "root" | "node" | "version">,
  files: Files,
  python: boolean,
): Promise<
  (LastApproved & { problem?: string }) | { problem: string } | undefined
> {
  const { folder, registration: base } = await baseRegistration(
    files,
    input.node,
  );
  if (!base) return;
  const approved = base.approved;
  // The index build checks out the merged node, so it has no earlier folder.
  if (
    approved.length === 0 ||
    approved.some((entry) => entry.version === input.version)
  )
    return;
  const listed = approved.filter((entry) => entry.status === "listed");
  if (!listed.every((entry) => isVersion(entry.version))) {
    return {
      problem:
        "An approved version holds a number too large to compare, so the gate cannot pick the version to compare with. Review the schema and dependency changes manually.",
    };
  }
  const [first, ...rest] = listed;
  if (!first) {
    return {
      problem:
        "No approved version is listed, so the gate has no version to compare with. Review the schema and dependency changes manually.",
    };
  }
  const previous = rest.reduce(
    (newest, entry) =>
      compareVersions(entry.version, newest.version) > 0 ? entry : newest,
    first,
  );

  const { version, surface_hash: surfaceHash } = previous;
  if (!folder) return { version, surfaceHash };
  const dir = join(input.root, folder);
  if (!python) {
    const pkg = await readJson(join(dir, "package.json"));
    const lockfile = await readJson(join(dir, "package-lock.json"));
    if (
      isRecord(pkg) &&
      pkg.version === version &&
      isRecord(lockfile) &&
      isRecord(lockfile.packages) &&
      isRecord(lockfile.packages[""]) &&
      lockfile.packages[""].version === version
    ) {
      return { version, surfaceHash, lockfile };
    }
    return { version, surfaceHash };
  }

  if (surfaceHash) return { version, surfaceHash };
  // Python commits its entry point. Let the pinned gate normalize the old
  // dependencies and schemas exactly as it does for the candidate.
  try {
    if (
      pyprojectVersion(await readFile(join(dir, "pyproject.toml"), "utf8")) !==
      version
    ) {
      return {
        version,
        problem: recoveryProblem(
          version,
          "the pyproject.toml on the default branch holds another version",
        ),
      };
    }
    const entry = singleEntryPoint(
      await readJson(join(dir, ENTRY_POINTS_FILE)),
    );
    const manifest = library.buildManifest(
      await library.loadTemplate(dir),
      entry,
      version,
    );
    const report = await library.runGates(
      { rootDir: dir, manifest, mode: "source", index: indexReader(files) },
      library.PYTHON_FUNCTION_GATES?.filter(({ id }) => id === "schema-diff") ??
        [],
    );
    if (report.surfaceHash) return { version, surfaceHash: report.surfaceHash };
    const reasons = report.results.flatMap(({ findings }) =>
      findings.map(({ message }) => message),
    );
    return {
      version,
      problem: recoveryProblem(
        version,
        reasons.join("; ") || "schema-diff returned no hash",
      ),
    };
  } catch (error) {
    return { version, problem: recoveryProblem(version, errorText(error)) };
  }
}

const recoveryProblem = (version: string, reason: string) =>
  `The surface hash of approved version ${version} could not be recovered: ${oneLine(reason, 400)}. Compare the schemas manually.`;

export async function finishSourceGate(
  deps: FinishDeps,
  input: SourceGateInputs,
  prepared: Prepared,
): Promise<HandOff> {
  const { isolated, registry, scanner, pypi, library } = deps;
  if (prepared.stop) {
    return buildHandOff(input, prepared.results, prepared.facts);
  }
  const sourceDir = join(input.workDir, "source");
  if (prepared.kind === "connector") {
    return finishConnectorGate(deps, input, prepared, sourceDir);
  }
  const pythonFunction =
    prepared.kind === "function" && prepared.language === "python";
  const agent = prepared.kind === "agent" || pythonFunction;
  const loaded = await loadSource(
    library,
    sourceDir,
    prepared.nupkgPath,
    input.version,
    agent,
  );
  const extras: GateResult[] = loaded.problems.map((problem) =>
    failure("manifest", problem),
  );

  const baseFiles = await readNodeFiles(input.root);
  const policy = await loadPolicy(input.root, library);
  const names = await registrationNames(
    library,
    input,
    prepared.kind ?? "function",
    baseFiles,
    policy,
  );
  const { tier } = names;
  extras.push(names.result);

  if (prepared.kind === "agent") extras.push(...agentResults(library));
  const unrunnable = pythonFunction ? pythonFunctionResults(library) : [];
  extras.push(...unrunnable);

  const previous =
    prepared.kind === "function"
      ? await previousFunction(library, input, baseFiles, pythonFunction)
      : undefined;
  if (previous?.problem) {
    extras.push(reviewResult("last-approved", [previous.problem]));
  }
  let lastApproved: LastApproved | undefined;
  if (previous && "version" in previous) {
    const { problem: _problem, ...entry } = previous;
    lastApproved = entry;
  }
  if (lastApproved && !pythonFunction && !("lockfile" in lastApproved)) {
    extras.push(
      reviewResult("lockfile-diff", [
        `No matching package-lock.json for approved version ${lastApproved.version}. Review the dependency changes manually.`,
      ]),
    );
  }
  const ctx = {
    ...(lastApproved && { lastApproved }),
    rootDir: sourceDir,
    manifest: loaded.manifest ?? {},
    packageJson: loaded.packageJson,
    lockfile: loaded.lockfile,
    nupkgPath: prepared.nupkgPath,
    mode: "source",
    sourceFolder: input.node,
    registry,
    index: indexReader(baseFiles),
    scanner,
    policy: tier === "uipath" ? { ...policy, reservedNames: [] } : policy,
    fixtureRunner: library.createFixtureRunner(loaded.manifest ?? {}),
    exec: (command: string, args: string[], options?: object) =>
      isolated(command, args, options),
    ...(agent && { pypi }),
  };
  const agentGates = pythonFunction
    ? unrunnable.length === 0
      ? library.PYTHON_FUNCTION_GATES
      : []
    : library.PYTHON_AGENT_GATES;
  const report = agent
    ? await library.runGates(ctx, agentGates ?? [])
    : await library.runGates(ctx, library.GATES);
  if (prepared.kind === "function") {
    const claimed = (await readHead(sourceDir))?.approved?.find(
      (entry) => entry.version === input.version,
    )?.surface_hash;
    // A hash the default branch already approved is locked, and it was checked when it was
    // recorded. Checking it again fails the merge when a later library pin changes
    // surfaceHashOf, and the locked field cannot be fixed.
    const approvedBefore = (
      await baseRegistration(baseFiles, input.node)
    ).registration?.approved.find(
      (entry) => entry.version === input.version,
    )?.surface_hash;
    if (
      claimed !== undefined &&
      approvedBefore === undefined &&
      claimed !== report.surfaceHash
    ) {
      extras.push(
        failure(
          "surface-hash",
          "surface_hash must match the hash computed by schema-diff for this version",
        ),
      );
    }
  }
  return buildHandOff(
    input,
    [...prepared.results, ...extras, ...report.results],
    prepared.facts,
    {
      gateLibraryVersion: report.gateLibraryVersion,
      ...(report.surfaceHash && { surfaceHash: report.surfaceHash }),
    },
  );
}

async function sharedConnectorFacts(
  root: string,
  baseFiles: Files,
  name: string,
): Promise<Pick<PublisherInput, "sharedConnector" | "sharedKind">> {
  const shared = await findNodeFolder(`${UIPATH_PUBLISHER}/${name}`, (folder) =>
    baseFiles.has(`${folder}/${REGISTRATION_FILE}`),
  );
  if (shared === undefined) {
    const flat = baseFiles.has(
      flatPathOf({ publisher: UIPATH_PUBLISHER, name }),
    );
    return { sharedConnector: flat ? "wrong-kind" : "absent" };
  }
  const holds = (file: string) =>
    lstat(join(root, shared, file)).then(
      (stats) => stats.isFile(),
      () => false,
    );
  if (await holds(CONNECTOR_ELEMENT)) return { sharedConnector: "present" };
  if (await holds("package.json")) {
    return { sharedConnector: "wrong-kind", sharedKind: "function" };
  }
  if (await holds("pyproject.toml")) {
    return { sharedConnector: "wrong-kind", sharedKind: "agent" };
  }
  return { sharedConnector: "wrong-kind" };
}

export async function registrationNames(
  library: Library,
  input: Pick<SourceGateInputs, "repo" | "node" | "root" | "workDir">,
  kind: Kind,
  baseFiles: Files,
  policy: Policy,
): Promise<{ result: GateResult; tier: string | undefined }> {
  const head = await readHead(join(input.workDir, "source"));
  const tier = head && tierOf(head, "folder");
  if (!head || !tier) {
    return {
      result: failure(
        "registration-names",
        `${REGISTRATION_FILE} in the source cannot be read or has no tier`,
      ),
      tier: undefined,
    };
  }
  const [, name = ""] = input.node.split("/");
  const forkProblems = library.publisherProblems({
    id: input.node,
    kind,
    index: input.repo,
    ...(kind === "connector" &&
      (await sharedConnectorFacts(input.root, baseFiles, name))),
  });
  const nameProblems = library.nameProblems(
    { id: head.id, package: head.package, tier, layout: "folder" },
    {
      existingIds: [...baseFiles.values()].map(
        (text) => asSourceRegistration(text).id,
      ),
      reserved: policy.reservedNames,
      allowedLookalikes: await readPairs(input.root, "allowed-lookalikes.yaml"),
    },
  );
  return {
    result: problemsResult("registration-names", [
      ...forkProblems,
      ...nameProblems,
    ]),
    tier,
  };
}

export async function connectorKeyResult(
  input: SourceGateInputs,
  sourceDir: string,
): Promise<GateResult> {
  const key = await readFolderKey(sourceDir);
  if (key === undefined) {
    return failure("connector-key", "element.json has no connector key");
  }
  let expected: string;
  try {
    expected = connectorKeyFor(input.node);
  } catch (error) {
    return failure("connector-key", errorText(error));
  }
  return key === expected
    ? { id: "connector-key", status: "pass", findings: [] }
    : failure(
        "connector-key",
        `the connector key must be ${expected} for ${input.node}, not ${key}`,
      );
}

export async function connectorActivities(
  sourceDir: string,
): Promise<GateResult> {
  let text: string;
  try {
    text = await readFile(join(sourceDir, ACTIVITIES_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { id: "connector-activities", status: "pass", findings: [] };
    }
    return failure("connector-activities", `cannot read ${ACTIVITIES_FILE}`);
  }
  try {
    const kept = activitiesFrom(text).length;
    const listed = (JSON.parse(text) as unknown[]).length;
    if (listed > 0 && kept === 0) {
      return failure(
        "connector-activities",
        `${ACTIVITIES_FILE} lists ${listed} activities and none has both a name and a displayName`,
      );
    }
    return { id: "connector-activities", status: "pass", findings: [] };
  } catch (error) {
    return failure("connector-activities", errorText(error));
  }
}

const CONNECTOR_IMAGE = `${CONNECTOR_DIR}/image.svg`;
// The gate library's own connector-icon gate (CCN-112) runs the static check of image.svg. This gate
// also draws the image, which only the index can do, so it has its own id and the report has no two rows
// with one id.
export const CONNECTOR_ICON_RENDER = "connector-icon-render";

export async function connectorIcon(sourceDir: string): Promise<GateResult> {
  let svg: Uint8Array;
  try {
    svg = await readFile(join(sourceDir, CONNECTOR_IMAGE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { id: CONNECTOR_ICON_RENDER, status: "pass", findings: [] };
    }
    return failure(CONNECTOR_ICON_RENDER, `cannot read ${CONNECTOR_IMAGE}`);
  }
  const problem = await svgIconProblem(svg);
  return problem === undefined
    ? { id: CONNECTOR_ICON_RENDER, status: "pass", findings: [] }
    : failure(CONNECTOR_ICON_RENDER, `${CONNECTOR_IMAGE}: ${problem}`);
}

async function finishConnectorGate(
  deps: FinishDeps,
  input: SourceGateInputs,
  prepared: Prepared,
  sourceDir: string,
): Promise<HandOff> {
  const { library } = deps;
  const policy = await loadPolicy(input.root, library);
  const names = await registrationNames(
    library,
    input,
    "connector",
    await readNodeFiles(input.root),
    policy,
  );
  const extras = [
    names.result,
    await connectorKeyResult(input, sourceDir),
    await connectorActivities(sourceDir),
    await connectorIcon(sourceDir),
  ];
  if (
    !library.runConnectorGates ||
    !library.readLibraryVersion ||
    !library.CONNECTOR_GATE_IDS
  ) {
    extras.push(
      failure(
        "connector-gates",
        "the pinned gate library has no connector gates",
      ),
    );
    return buildHandOff(
      input,
      [...prepared.results, ...extras],
      prepared.facts,
    );
  }
  const head = await readHead(sourceDir);
  const report = await library.runConnectorGates(
    {
      rootDir: sourceDir,
      mode: "source",
      archive: new Uint8Array(await readFile(prepared.nupkgPath)),
      expectedVersion: input.version,
      nodeId: input.node,
      ...(head && { previousVersions: versionsBefore(head, input.version) }),
    },
    library.readLibraryVersion(),
  );
  const returned = new Set(report.results.map((result) => result.id));
  const missing = library.CONNECTOR_GATE_IDS.filter(
    (gateId) => !returned.has(gateId),
  );
  if (missing.length > 0) {
    extras.push(
      failure(
        "connector-gates",
        `the gate library returned no result for ${missing.join(", ")}`,
      ),
    );
  }
  return buildHandOff(
    input,
    [...prepared.results, ...extras, ...report.results],
    prepared.facts,
    { gateLibraryVersion: report.gateLibraryVersion },
  );
}

export async function writeConnectorManifest(
  library: Library,
  input: SourceGateInputs,
): Promise<void> {
  if (
    !library.loadConnectorTemplate ||
    !library.readConnectorFiles ||
    !library.connectorFacts ||
    !library.buildConnectorManifest
  ) {
    throw new Error(
      "the pinned gate library cannot build a connector manifest",
    );
  }
  const sourceDir = join(input.workDir, "source");
  const template = await library.loadConnectorTemplate(sourceDir);
  const { files } = await library.readConnectorFiles(sourceDir);
  const manifest = library.buildConnectorManifest(
    template,
    library.connectorFacts(files),
  );
  if (manifest.version !== input.version) {
    throw new Error(
      `the connector version ${String(manifest.version)} differs from the registered version ${input.version}`,
    );
  }
  const target = join(input.artifactDir, ARTIFACT_MANIFEST);
  await rm(target, { force: true });
  await writeFile(target, JSON.stringify(manifest), { flag: "wx" });
}

function pythonFunctionResults(library: Library): GateResult[] {
  if (!library.PYTHON_FUNCTION_GATES?.length) {
    return [
      failure(
        "python-function-gates",
        "the pinned gate library has no Python function gates",
      ),
    ];
  }
  return library.parseTomlText
    ? []
    : [
        failure(
          "python-function-gates",
          "the pinned gate library has no TOML parser for the PyPI scan",
        ),
      ];
}

const AGENT_PARITY_GAPS =
  "identity, version, vendor settings, secrets, contract, package contents, and license";

function agentResults(library: Library): GateResult[] {
  const gates = library.PYTHON_AGENT_GATES ?? [];
  const gaps = gates.some(({ id }) => id === "pypi-cve")
    ? AGENT_PARITY_GAPS
    : `${AGENT_PARITY_GAPS} and CVE`;
  const results = [
    reviewResult("agent-parity", [
      `the Python agent gates do not cover ${gaps}, so a reviewer checks those areas`,
    ]),
  ];
  if (!gates.length) {
    results.push(
      failure(
        "agent-gates",
        "the pinned gate library has no Python agent gates",
      ),
    );
  }
  return results;
}

export function mergeRunId(text: string): number {
  const id = Number(text);
  if (!/^[1-9][0-9]{0,17}$/.test(text) || !Number.isSafeInteger(id)) {
    throw new Error(`invalid run id "${text.slice(0, 80)}"`);
  }
  return id;
}

function sourceInputs(merge: boolean): SourceGateInputs {
  return {
    repo: check("repo", requireEnv("REPO")),
    pr: merge
      ? mergeRunId(requireEnv("RUN_ID"))
      : Number(check("number", requireEnv("PR"))),
    headSha: check("commit", requireEnv("HEAD_SHA")),
    node: check("node", requireEnv("NODE_ID")),
    version: check("version", requireEnv("VERSION")),
    artifactDir: requireEnv("PACK_DIR"),
    root: process.cwd(),
    workDir: requireEnv("WORK_DIR"),
  };
}

async function prepareMain(merge: boolean): Promise<void> {
  const input = sourceInputs(merge);
  const { workDir } = input;
  await mkdir(workDir, { recursive: true });
  requireEnv("GITHUB_TOKEN");
  const api = createApi(defaultRun);
  const prepared = await prepareSource(
    {
      api,
      runtimeOf: (path) => readNupkgRuntime(path),
      installDependencies: (dir) =>
        installNodeDependencies(
          { run: defaultRun, output: () => undefined, env: process.env },
          { dir, work: join(workDir, "install") },
        ),
    },
    input,
  );
  await writeFile(join(workDir, PREPARED_FILE), JSON.stringify(prepared));
}

export const tomlParser =
  (parseTomlText: (text: string) => unknown) => (text: string) => {
    const parsed = parseTomlText(text) as { value?: unknown; error?: string };
    if (parsed.value === undefined) {
      throw new Error(parsed.error ?? "file is not valid TOML");
    }
    return parsed.value;
  };

export async function scannerFor(
  prepared: Pick<Prepared, "kind" | "language">,
  library: Pick<Library, "parseTomlText">,
  root: string,
  isolated: Run,
) {
  const { parseTomlText } = library;
  if (prepared.kind === "agent" && parseTomlText) {
    return createPypiLicenseScanner(fetchJson, postJson, {
      exempt: [],
      vulnerabilitiesOnly: true,
      parseToml: tomlParser(parseTomlText),
    });
  }
  return prepared.kind === "function" &&
    prepared.language === "python" &&
    parseTomlText
    ? createPypiLicenseScanner(fetchJson, postJson, {
        exempt: await readList(root, "python-license-exempt-packages.yaml"),
        overrides: await readMap(root, "python-license-overrides.yaml"),
        parseToml: tomlParser(parseTomlText),
      })
    : createLicenseScanner(isolated, undefined, {
        exempt: await readList(root, "license-exempt-packages.yaml"),
      });
}

export async function sourceGateDeps(
  prepared: Pick<Prepared, "kind" | "language">,
  library: Library,
  root: string,
  workDir: string,
  run: Run = defaultRun,
): Promise<FinishDeps> {
  const isolated = isolatedRun(run, join(workDir, "home"));
  return {
    isolated,
    registry: createRegistryClient(isolated),
    scanner: await scannerFor(prepared, library, root, isolated),
    pypi: createPypiClient(),
    library,
  };
}

async function gateMain(merge: boolean, library: Library): Promise<HandOff> {
  const input = sourceInputs(merge);
  const { workDir, root } = input;
  const prepared = JSON.parse(
    await readFile(join(workDir, PREPARED_FILE), "utf8"),
  ) as Prepared;
  const handOff = await finishSourceGate(
    await sourceGateDeps(prepared, library, root, workDir),
    input,
    prepared,
  );
  await writeFile(
    join(workDir, "gate-report.json"),
    `${JSON.stringify(handOff, null, 2)}\n`,
  );
  return handOff;
}

export const failedGateIds = (handOff: HandOff): string[] =>
  handOff.results.filter((result) => !gatePassed(result)).map(({ id }) => id);

async function packedTemplate(
  library: Library,
  nupkgPath: string,
): Promise<NodeTemplate> {
  const template = await readNupkgJson(nupkgPath, MANIFEST_FILE);
  const problems = library.templateProblems(template);
  if (problems.length > 0) {
    throw new Error(
      `the packed ${MANIFEST_FILE} is invalid: ${oneLine(problems.join("; "), 400)}`,
    );
  }
  return template as NodeTemplate;
}

export async function writePackManifest(
  library: Library,
  input: SourceGateInputs,
): Promise<Record<string, unknown>> {
  const nupkgPath = join(input.artifactDir, ARTIFACT_NUPKG);
  const packed = await readNupkgRuntime(nupkgPath);
  const manifest = await buildManifest(
    library,
    await packedTemplate(library, nupkgPath),
    nupkgPath,
    input.version,
    packed?.kind === "agent" || packed?.targetRuntime === "python",
  );
  const problem = builtManifestProblem(library, manifest);
  if (problem) {
    throw new Error(
      `the packed ${MANIFEST_FILE} builds an invalid manifest: ${oneLine(problem, 400)}`,
    );
  }
  const target = join(input.artifactDir, ARTIFACT_MANIFEST);
  await rm(target, { force: true });
  await writeFile(target, JSON.stringify(manifest), { flag: "wx" });
  return manifest;
}

export function namedIcon(
  manifest: Record<string, unknown>,
): string | undefined {
  const { display } = manifest;
  const icon =
    typeof display === "object" && display !== null
      ? (display as Record<string, unknown>).icon
      : undefined;
  return typeof icon === "string" ? icon : undefined;
}

export async function writePackIcon(
  input: SourceGateInputs,
  named: string | undefined,
): Promise<void> {
  const target = join(input.artifactDir, ARTIFACT_ICON);
  await rm(target, { force: true });
  const entry = named ?? DEFAULT_ICON_ENTRY;
  if (!ICON_ENTRY.test(entry)) {
    throw new Error(
      `display.icon ${JSON.stringify(oneLine(entry, 80))} is not an assets/<name>.png path`,
    );
  }
  const icon = await readNupkgIcon(
    join(input.artifactDir, ARTIFACT_NUPKG),
    entry,
  );
  if (icon === undefined) {
    if (named !== undefined) {
      throw new Error(`the nupkg has no ${entry}, which display.icon names`);
    }
    return;
  }
  if (icon.byteLength > MAX_PNG_ICON_BYTES) {
    throw new Error(`the icon is larger than ${MAX_PNG_ICON_BYTES} bytes`);
  }
  await writeFile(target, reencodeIcon(icon), { flag: "wx" });
}

export async function writeConnectorIcon(
  input: SourceGateInputs,
): Promise<void> {
  const target = join(input.artifactDir, ARTIFACT_ICON);
  await rm(target, { force: true });
  let svg: Uint8Array;
  try {
    svg = await readFile(join(input.workDir, "source", CONNECTOR_IMAGE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await writeFile(target, await renderSvgIcon(svg), { flag: "wx" });
}

async function mergeMain(): Promise<void> {
  const library = await loadLibrary(requireEnv("LIBRARY_DIR"));
  const failed = failedGateIds(await gateMain(true, library));
  if (failed.length > 0) {
    throw new Error(
      `the gates failed on the merged tree: ${failed.join(", ")}`,
    );
  }
  const merged = sourceInputs(true);
  const prepared = JSON.parse(
    await readFile(join(merged.workDir, PREPARED_FILE), "utf8"),
  ) as Prepared;
  if (prepared.kind === "connector") {
    await writeConnectorManifest(library, merged);
    await writeConnectorIcon(merged);
    return;
  }
  const manifest = await writePackManifest(library, merged);
  await writePackIcon(merged, namedIcon(manifest));
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const phase = process.argv[2];
    if (phase === "prepare") return prepareMain(false);
    if (phase === "source") {
      return void (await gateMain(
        false,
        await loadLibrary(requireEnv("LIBRARY_DIR")),
      ));
    }
    if (phase === "prepare-merge") return prepareMain(true);
    if (phase === "merge") return mergeMain();
    throw new Error("usage: run-gates.ts prepare|source|prepare-merge|merge");
  });
}
