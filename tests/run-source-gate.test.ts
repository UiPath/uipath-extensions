import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compactJson,
  MAX_MANIFEST_BYTES,
  UnreadableNupkgError,
} from "../scripts/display.ts";
import type { Run } from "../scripts/exec.ts";
import { MAX_PNG_ICON_BYTES, reencodeIcon } from "../scripts/icon.ts";
import type { Kind, PackedRuntime } from "../scripts/kind.ts";
import type {
  GateResult,
  Library,
  LicenseScanClient,
  NameContext,
  NameInput,
  NpmRegistryClient,
  PublisherInput,
  PypiClient,
} from "../scripts/library.ts";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_ICON,
  ARTIFACT_LISTING,
  ARTIFACT_MANIFEST,
  ARTIFACT_NUPKG,
  formatListing,
  readFolder,
} from "../scripts/pack-node.ts";
import { readNodeFiles } from "../scripts/registration.ts";
import {
  type FinishDeps,
  failedGateIds,
  finishSourceGate,
  isolatedRun,
  loadPolicy,
  mergeRunId,
  namedIcon,
  type PrepareDeps,
  prepareSource,
  registrationNames,
  type SourceGateInputs,
  writeConnectorIcon,
  writeConnectorManifest,
  writePackIcon,
  writePackManifest,
} from "../scripts/run-gates.ts";
import { fakeApi, HEAD, REPO } from "./fake-api.ts";
import { nupkgEntries, zipOf } from "./helpers/nupkg.ts";
import { pngOf, withInterlace, withTextChunk } from "./helpers/png.ts";

const NODE = "acme/datacleanup";
const NUPKG = "nupkg bytes";
const NODES_TREE = "1".repeat(40);
const PUBLISHER_TREE = "2".repeat(40);
const FOLDER_TREE = "3".repeat(40);
const KIND_TREE = "4".repeat(40);

const sha1 = (bytes: Buffer): string =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

const registrationYaml = (lines: string[] = []): string =>
  [
    `id: ${NODE}`,
    "package: uipath-extensions.acme.datacleanup",
    "security_contact: a@acme.example",
    "deprecated: null",
    "approved: []",
    ...lines,
  ].join("\n");

const TEMPLATE = { version: "1.2.0", license: "MIT", egress: [] };

const BARE_MANIFEST_BYTES = Buffer.byteLength(
  compactJson({ ...TEMPLATE, built: true, pad: "" }),
);
const PAD_TO_CAP = "x".repeat(MAX_MANIFEST_BYTES - BARE_MANIFEST_BYTES);
const PAD_ESCAPED_OVER_CAP = "\u2028".repeat(
  Math.floor((MAX_MANIFEST_BYTES - BARE_MANIFEST_BYTES) / 3),
);
const OVER_CAP = [
  ["a manifest one byte over the cap", `${PAD_TO_CAP}x`],
  [
    "a manifest that is under the cap raw and over it once U+2028 is escaped",
    PAD_ESCAPED_OVER_CAP,
  ],
] as const;
const AGENT_ENTRY_POINT = {
  type: "agent",
  input: { type: "object" },
  output: { type: "object" },
};
const agentNupkg = (entryPoints: unknown[] = [AGENT_ENTRY_POINT]) => ({
  "content/operate.json": '{"contentType":"agent","targetRuntime":"python"}',
  "content/uipath-extensions.json": JSON.stringify(TEMPLATE),
  "content/entry-points.json": JSON.stringify({ entryPoints }),
});

const OVER_CAP_MESSAGE = `the manifest is larger than ${MAX_MANIFEST_BYTES} bytes`;

const sourceFiles = (registration = registrationYaml()) => ({
  "registration.yaml": registration,
  "uipath-extensions.json": JSON.stringify(TEMPLATE),
  "package.json": '{"name":"datacleanup","version":"1.2.0"}',
  "package-lock.json": '{"packages":{}}',
  "functions/node.ts": "export {};\n",
});

const connectorSourceFiles = (registration = registrationYaml()) => ({
  "registration.yaml": registration,
  "uipath-extensions.json": JSON.stringify(TEMPLATE),
  "app/element/element.json": '{"key":"custom-community-datacleanup_acme"}',
  "app/element/element-metadata.json":
    '{"key":"custom-community-datacleanup_acme","latestVersion":"1.2.0"}',
});

const UIPATH_REGISTRATION = registrationYaml()
  .replace(NODE, "uipath/datacleanup")
  .replace("acme.datacleanup", "uipath.datacleanup");

const agentSourceFiles = (
  registration = UIPATH_REGISTRATION,
  entryPoints: unknown[] = [AGENT_ENTRY_POINT],
) => ({
  "registration.yaml": registration,
  "entry-points.json": JSON.stringify({ entryPoints }),
  "uipath-extensions.json": JSON.stringify(TEMPLATE),
  "pyproject.toml": '[project]\nname = "datacleanup"\nversion = "1.2.0"\n',
  "uv.lock": "version = 1\n",
  "main.py": "graph = None\n",
});

const pythonFunctionNupkg = (targetRuntime = "python") => ({
  "content/operate.json": JSON.stringify({
    contentType: "function",
    targetRuntime,
  }),
  "content/uipath-extensions.json": JSON.stringify(TEMPLATE),
  "content/entry-points.json": JSON.stringify({
    entryPoints: [AGENT_ENTRY_POINT],
  }),
});

const pythonFunctionFiles = () => ({
  ...agentSourceFiles(registrationYaml(["kind: function"])),
});

let root: string;
let workDir: string;
let artifactDir: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "source-gate-root-"));
  workDir = await mkdtemp(join(tmpdir(), "source-gate-work-"));
  artifactDir = await mkdtemp(join(tmpdir(), "source-gate-artifact-"));
  await mkdir(join(root, "policy"));
  const lists: Record<string, string> = {
    "reserved-names.yaml": "- uipath\n",
    "allowed-lookalikes.yaml": "[]\n",
    "allowed-node-imports.yaml": "[]\n",
    "allowed-dependencies.yaml": "[]\n",
    "install-script-exempt-packages.yaml": "[]\n",
    "trusted-uipath-publishers.yaml": "[]\n",
    "python-allowed-dependencies.yaml": "[]\n",
    "python-allowed-stdlib.yaml": "[]\n",
    "python-banned-apis.yaml": "- eval\n",
    "python-import-aliases.yaml": "yaml: pyyaml\n",
  };
  for (const [name, text] of Object.entries(lists)) {
    await writeFile(join(root, "policy", name), text);
  }
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of [root, workDir, artifactDir]) {
    await rm(dir, { recursive: true, force: true });
  }
});

type SourceGateDeps = PrepareDeps & FinishDeps;

const runSourceGate = async (deps: SourceGateDeps, inputs: SourceGateInputs) =>
  finishSourceGate(deps, inputs, await prepareSource(deps, inputs));

const input = (): SourceGateInputs => ({
  repo: REPO,
  pr: 7,
  headSha: HEAD,
  node: NODE,
  version: "1.2.0",
  artifactDir,
  root,
  workDir,
});

async function writeTree(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

interface Setup {
  files?: Record<string, string>;
  served?: Record<string, string>;
  listedFiles?: Record<string, string>;
  nupkg?: Record<string, string>;
  listing?: (
    files: Awaited<ReturnType<typeof readFolder>>,
  ) => Awaited<ReturnType<typeof readFolder>>;
  skipArtifact?: boolean;
  connectorZip?: boolean;
  installFails?: string;
  kind?: Kind;
  runtime?: PackedRuntime;
  parseTomlText?: boolean;
  pythonFunctionGates?: { id: string }[] | null;
  kindError?: string;
  unreadableNupkg?: string;
  pythonGates?: { id: string }[] | null;
  buildError?: string;
  manifestProblem?: string;
  manifestPad?: string;
  forkProblems?: string[];
  runGates?: (ctx: Record<string, unknown>) => Promise<{
    gateLibraryVersion: string;
    surfaceHash?: string;
    results: GateResult[];
  }>;
}

async function setup(options: Setup = {}) {
  const files = options.files ?? sourceFiles();
  const served = options.served ?? files;
  const entries = Object.entries(files).map(([path, text]) => ({
    path,
    mode: "100644",
    type: "blob",
    sha: sha1(Buffer.from(text)),
    size: Buffer.byteLength(text),
  }));
  const blobs = Object.fromEntries(
    Object.entries(served).map(([path, text]) => [
      `repos/${REPO}/git/blobs/${entries.find((e) => e.path === path)?.sha}`,
      { encoding: "base64", content: Buffer.from(text).toString("base64") },
    ]),
  );
  const tree = (sha: string, items: unknown[]) => ({
    [`repos/${REPO}/git/trees/${sha}`]: { tree: items, truncated: false },
  });
  const dir = (path: string, sha: string) => ({
    path,
    mode: "040000",
    type: "tree",
    sha,
  });
  const { api, calls } = fakeApi({
    get: {
      ...tree(HEAD, [dir("nodes", NODES_TREE)]),
      ...tree(NODES_TREE, [dir("acme", PUBLISHER_TREE)]),
      ...tree(PUBLISHER_TREE, [dir("functions", KIND_TREE)]),
      ...tree(KIND_TREE, [dir("datacleanup", FOLDER_TREE)]),
      [`repos/${REPO}/git/trees/${FOLDER_TREE}?recursive=1`]: {
        tree: entries,
        truncated: false,
      },
      ...blobs,
    },
  });

  if (!options.skipArtifact) {
    const listed = join(workDir, "listed");
    await writeTree(listed, options.listedFiles ?? files);
    const listing = await readFolder(listed);
    await writeFile(
      join(
        artifactDir,
        options.connectorZip ? ARTIFACT_CONNECTOR : ARTIFACT_NUPKG,
      ),
      options.nupkg ? zipOf(options.nupkg) : NUPKG,
    );
    await writeFile(
      join(artifactDir, ARTIFACT_LISTING),
      formatListing(options.listing?.(listing) ?? listing),
    );
    await rm(listed, { recursive: true, force: true });
  }

  const ctxs: Record<string, unknown>[] = [];
  const publisherInputs: PublisherInput[] = [];
  const gateLists: ({ id: string }[] | undefined)[] = [];
  const packageJsonReads: string[] = [];
  const steps: string[] = [];
  const builds: { template: unknown; nupkgPath: string; version: string }[] =
    [];
  const agentBuilds: {
    template: unknown;
    entryPoint: Record<string, unknown>;
    version: string;
  }[] = [];
  const library = {
    DEFAULT_POLICY: {
      allowedDependencies: [],
      trustedUipathScopePublishers: [],
      allowedNodeImports: [],
      genericHosts: [],
      multiTenantHosts: [],
      reservedNames: [],
      osiLicenses: ["MIT"],
    },
    publisherProblems: (publisherInput: PublisherInput) => {
      publisherInputs.push(publisherInput);
      return options.forkProblems ?? [];
    },
    nameProblems: (node: NameInput, context: NameContext) =>
      node.tier === "community"
        ? node.id
            .split("/")
            .filter((part) => context.reserved.includes(part))
            .map((part) => `"${part}" is reserved`)
        : [],
    loadTemplate: async (dir: string) => {
      try {
        return JSON.parse(
          await readFile(join(dir, "uipath-extensions.json"), "utf8"),
        );
      } catch {
        throw new Error("invalid uipath-extensions.json: file not found");
      }
    },
    manifestFromPackage: async (
      template: object,
      nupkgPath: string,
      version: string,
    ) => {
      builds.push({ template, nupkgPath, version });
      if (options.buildError) throw new Error(options.buildError);
      return {
        ...template,
        version,
        built: true,
        ...(options.manifestPad !== undefined && { pad: options.manifestPad }),
      };
    },
    templateProblems: (template: { license?: string }) =>
      template.license ? [] : ["license must not be empty"],
    manifestProblem: () => options.manifestProblem,
    buildManifest: (
      template: object,
      entryPoint: Record<string, unknown>,
      version: string,
    ) => {
      agentBuilds.push({ template, entryPoint, version });
      if (options.buildError) throw new Error(options.buildError);
      return { ...template, version, built: true, entryPoint };
    },
    readPackageJson: async (dir: string) => {
      packageJsonReads.push(dir);
      return { value: { name: "x" } };
    },
    surfaceHashOf: () => "surface",
    createFixtureRunner: (manifest: Record<string, unknown>) =>
      Object.assign(async () => ({ status: "pass", findings: [] }), {
        manifest,
      }),
    GATES: [{ id: "function-gate" }],
    PYTHON_FUNCTION_GATES:
      options.pythonFunctionGates === null
        ? undefined
        : (options.pythonFunctionGates ?? [{ id: "python-function-lint" }]),
    ...(options.parseTomlText !== false && {
      parseTomlText: () => ({ value: {} }),
    }),
    PYTHON_AGENT_GATES:
      options.pythonGates === null
        ? undefined
        : (options.pythonGates ?? [{ id: "python-lint-bans" }]),
    runGates: async (
      ctx: Record<string, unknown>,
      gates?: { id: string }[],
    ) => {
      steps.push("library");
      ctxs.push(ctx);
      gateLists.push(gates);
      return (
        options.runGates?.(ctx) ?? {
          gateLibraryVersion: "0.1.0",
          surfaceHash: "surface",
          results: [{ id: "type-check", status: "pass", findings: [] }],
        }
      );
    },
  } as unknown as Library;
  const installed: string[] = [];
  const execEnvs: (NodeJS.ProcessEnv | undefined)[] = [];
  const deps: SourceGateDeps = {
    api,
    runtimeOf: async () => {
      if (options.kindError) throw new Error(options.kindError);
      if (options.unreadableNupkg) {
        throw new UnreadableNupkgError(options.unreadableNupkg);
      }
      return (
        options.runtime ??
        (options.kind && {
          kind: options.kind as PackedRuntime["kind"],
          targetRuntime: options.kind === "agent" ? "python" : "javascript",
        })
      );
    },
    isolated: isolatedRun(async (_command, _args, options) => {
      execEnvs.push(options?.env);
      return { code: 0, stdout: "", stderr: "" };
    }, "/h"),
    installDependencies: async (dir) => {
      steps.push("install");
      installed.push(dir);
      if (options.installFails) throw new Error(options.installFails);
    },
    registry: { kind: "npm-registry" } as unknown as NpmRegistryClient,
    scanner: { kind: "license-scan" } as unknown as LicenseScanClient,
    pypi: { kind: "pypi" } as unknown as PypiClient,
    library,
  };
  return {
    deps,
    ctxs,
    gateLists,
    packageJsonReads,
    calls,
    steps,
    installed,
    execEnvs,
    builds,
    agentBuilds,
    publisherInputs,
  };
}

const ids = (results: GateResult[]) => results.map((r) => r.id);
const result = (results: GateResult[], id: string) =>
  results.find((r) => r.id === id);

describe("runSourceGate", () => {
  it("runs the library in source mode and hands off the nupkg digest and the head commit", async () => {
    const { deps, ctxs, calls, steps, installed } = await setup();
    const handOff = await runSourceGate(deps, input());
    expect(handOff).toMatchObject({
      pr: 7,
      head_sha: HEAD,
      node: NODE,
      version: "1.2.0",
      asset_sha256: createHash("sha256").update(NUPKG).digest("hex"),
      source_digest: HEAD,
      gateLibraryVersion: "0.1.0",
      surfaceHash: "surface",
    });
    const ctx = ctxs[0] ?? {};
    expect(ctx).toMatchObject({
      mode: "source",
      sourceFolder: NODE,
      rootDir: join(workDir, "source"),
      nupkgPath: join(artifactDir, ARTIFACT_NUPKG),
    });
    for (const key of ["gh", "lastApproved", "prAuthor", "tag", "pypi"]) {
      expect(ctx).not.toHaveProperty(key);
    }
    expect(ctx.registry).toMatchObject({ kind: "npm-registry" });
    expect(ctx.scanner).toMatchObject({ kind: "license-scan" });
    const runner = ctx.fixtureRunner as { manifest?: unknown } | undefined;
    expect(runner?.manifest).toMatchObject({ built: true });
    expect(installed).toEqual([join(workDir, "source")]);
    expect(steps).toEqual(["install", "library"]);
    expect(calls).toEqual([]);
    expect(ids(handOff.results)).toEqual([
      "pack-listing-paths",
      "pack-listing-sha256",
      "registration-names",
      "type-check",
    ]);
    expect(handOff.results.every((r) => r.status === "pass")).toBe(true);
  });

  it("compares an update with the last approved hash and lockfile from the default branch", async () => {
    const { deps, ctxs } = await setup();
    const hash = "a".repeat(64);
    const lockfile = { packages: { "": { version: "1.1.0" } } };
    await writeTree(join(root, "nodes/acme/functions/datacleanup"), {
      "registration.yaml": registrationYaml().replace(
        "approved: []",
        `approved:\n  - version: 1.0.0\n    status: listed\n  - version: 1.1.0\n    status: listed\n    surface_hash: ${hash}`,
      ),
      "package.json": '{"version":"1.1.0"}',
      "package-lock.json": JSON.stringify(lockfile),
    });
    await runSourceGate(deps, input());
    expect(ctxs[0]?.lastApproved).toEqual({
      version: "1.1.0",
      surfaceHash: hash,
      lockfile,
    });
  });

  it("requests review when the approved lockfile is missing", async () => {
    const { deps, ctxs } = await setup();
    await writeTree(join(root, "nodes/acme/functions/datacleanup"), {
      "registration.yaml": registrationYaml().replace(
        "approved: []",
        "approved: [{ version: 1.1.0, status: listed }]",
      ),
      "package.json": '{"version":"1.1.0"}',
    });
    const report = await runSourceGate(deps, input());
    expect(ctxs[0]?.lastApproved).toEqual({ version: "1.1.0" });
    expect(report.results).toContainEqual(
      expect.objectContaining({ id: "lockfile-diff", status: "review" }),
    );
  });

  it.each([
    [
      "a blocked last entry",
      "[{ version: 1.0.0, status: listed }, { version: 1.1.0, status: blocked }]",
      "1.0.0",
    ],
    [
      "a yanked last entry",
      "[{ version: 1.0.0, status: listed }, { version: 1.1.0, status: yanked }]",
      "1.0.0",
    ],
    [
      "a backport added after a newer version",
      "[{ version: 1.1.0, status: listed }, { version: 1.0.1, status: listed }]",
      "1.1.0",
    ],
  ])(
    "compares an update after %s with the newest listed version",
    async (_name, approved, version) => {
      const { deps, ctxs } = await setup();
      await writeTree(join(root, "nodes/acme/functions/datacleanup"), {
        "registration.yaml": registrationYaml().replace(
          "approved: []",
          `approved: ${approved}`,
        ),
      });
      const report = await runSourceGate(deps, input());
      expect(ctxs[0]?.lastApproved).toMatchObject({ version });
      expect(ids(report.results)).not.toContain("last-approved");
    },
  );

  it.each([
    [
      "no approved version is listed",
      "[{ version: 1.0.0, status: blocked }, { version: 1.1.0, status: yanked }]",
      "No approved version is listed",
    ],
    [
      "a listed version cannot be compared",
      "[{ version: 1.1.0, status: listed }, { version: 99999999999999999.0.0, status: listed }]",
      "too large to compare",
    ],
  ])(
    "requests review with no baseline when %s",
    async (_name, approved, message) => {
      const { deps, ctxs } = await setup();
      await writeTree(join(root, "nodes/acme/functions/datacleanup"), {
        "registration.yaml": registrationYaml().replace(
          "approved: []",
          `approved: ${approved}`,
        ),
      });
      const report = await runSourceGate(deps, input());
      expect(ctxs[0]).not.toHaveProperty("lastApproved");
      expect(report.results).toContainEqual({
        id: "last-approved",
        status: "review",
        findings: [
          expect.objectContaining({
            message: expect.stringContaining(message),
          }),
        ],
      });
    },
  );

  it("never compares an index rebuild with its own files", async () => {
    const { deps, ctxs } = await setup();
    await writeTree(
      join(root, "nodes/acme/functions/datacleanup"),
      sourceFiles(
        registrationYaml().replace(
          "approved: []",
          "approved: [{ version: 1.2.0 }]",
        ),
      ),
    );
    await runSourceGate(deps, input());
    expect(ctxs[0]).not.toHaveProperty("lastApproved");
  });

  it("accepts a matching hash without using it as the baseline", async () => {
    const surfaceHash = "a".repeat(64);
    const { deps, ctxs } = await setup({
      files: sourceFiles(
        registrationYaml().replace(
          "approved: []",
          `approved: [{ version: 1.2.0, surface_hash: ${surfaceHash} }]`,
        ),
      ),
      runGates: async () => ({
        gateLibraryVersion: "0.1.0",
        surfaceHash,
        results: [{ id: "schema-diff", status: "pass", findings: [] }],
      }),
    });
    expect(failedGateIds(await runSourceGate(deps, input()))).toEqual([]);
    expect(ctxs[0]).not.toHaveProperty("lastApproved");
  });

  it("rejects a new registration hash that differs from the packed function", async () => {
    const files = sourceFiles(
      registrationYaml().replace(
        "approved: []",
        `approved: [{ version: 1.2.0, surface_hash: ${"f".repeat(64)} }]`,
      ),
    );
    const { deps } = await setup({ files });
    expect(failedGateIds(await runSourceGate(deps, input()))).toContain(
      "surface-hash",
    );
  });

  it("does not re-check a hash the default branch already approved", async () => {
    const approved = sourceFiles(
      registrationYaml().replace(
        "approved: []",
        `approved: [{ version: 1.2.0, surface_hash: ${"f".repeat(64)} }]`,
      ),
    );
    const { deps } = await setup({
      files: approved,
      runGates: async () => ({
        gateLibraryVersion: "0.1.0",
        surfaceHash: "a".repeat(64),
        results: [{ id: "schema-diff", status: "pass", findings: [] }],
      }),
    });
    // The version is approved on the default branch, so its locked hash is not checked again.
    await writeTree(join(root, "nodes/acme/functions/datacleanup"), approved);
    expect(failedGateIds(await runSourceGate(deps, input()))).toEqual([]);
  });

  it("runs the gates from a prepared result that went through JSON, with no api and no install", async () => {
    const { deps, steps } = await setup();
    const prepared = await prepareSource(deps, input());
    expect(steps).toEqual(["install"]);
    const { isolated, registry, scanner, pypi, library } = deps;
    const handOff = await finishSourceGate(
      { isolated, registry, scanner, pypi, library },
      input(),
      JSON.parse(JSON.stringify(prepared)),
    );
    expect(steps).toEqual(["install", "library"]);
    expect(ids(handOff.results)).toEqual([
      "pack-listing-paths",
      "pack-listing-sha256",
      "registration-names",
      "type-check",
    ]);
  });

  it("does not run the library when the first half stopped", async () => {
    const { deps, steps } = await setup({ skipArtifact: true });
    const prepared = await prepareSource(deps, input());
    expect(prepared.stop).toBe(true);
    const handOff = await finishSourceGate(deps, input(), prepared);
    expect(ids(handOff.results)).toEqual(["pack-artifact"]);
    expect(steps).toEqual([]);
  });

  it("stops at a malformed pack artifact before reading any source", async () => {
    const { deps, calls } = await setup({ skipArtifact: true });
    const handOff = await runSourceGate(deps, input());
    expect(ids(handOff.results)).toEqual(["pack-artifact"]);
    expect(handOff.results[0]?.status).toBe("fail");
    expect(handOff.asset_sha256).toBe("0".repeat(64));
    expect(handOff.source_digest).toBe(HEAD);
    expect(calls).toEqual([]);
  });

  it("stops when the head tree is refused and still names the nupkg", async () => {
    const { deps, installed } = await setup({
      files: { ...sourceFiles(), "docs/extra.md": "x" },
      listedFiles: sourceFiles(),
    });
    const handOff = await runSourceGate(deps, input());
    expect(ids(handOff.results)).toEqual(["source-tree"]);
    expect(handOff.results[0]?.status).toBe("fail");
    expect(handOff.asset_sha256).toBe(
      createHash("sha256").update(NUPKG).digest("hex"),
    );
    expect(installed).toEqual([]);
  });

  it("reports a path and size mismatch with the pack listing apart from a content mismatch", async () => {
    const { deps } = await setup({
      listing: (files) =>
        files
          .filter((f) => f.path !== "functions/node.ts")
          .map((f) =>
            f.path === "package.json" ? { ...f, size: f.size + 1 } : f,
          ),
    });
    const { results } = await runSourceGate(deps, input());
    expect(result(results, "pack-listing-paths")?.status).toBe("fail");
    expect(
      result(results, "pack-listing-paths")?.findings.map((f) => f.message),
    ).toEqual([
      expect.stringContaining('misses "functions/node.ts"'),
      expect.stringContaining('"package.json" is'),
    ]);
    expect(result(results, "pack-listing-sha256")?.status).toBe("pass");
  });

  it("reports a same-size content mismatch with the pack listing apart from the path group", async () => {
    const { deps } = await setup({
      listing: (files) =>
        files.map((f) =>
          f.path === "functions/node.ts" ? { ...f, sha256: "e".repeat(64) } : f,
        ),
    });
    const { results } = await runSourceGate(deps, input());
    expect(result(results, "pack-listing-paths")?.status).toBe("pass");
    expect(result(results, "pack-listing-sha256")?.status).toBe("fail");
    expect(
      result(results, "pack-listing-sha256")?.findings[0]?.message,
    ).toContain('"functions/node.ts"');
  });

  it("fails the install result when the dependencies cannot be installed and still runs the library", async () => {
    const { deps, ctxs } = await setup({ installFails: "npm ci failed: E404" });
    const { results } = await runSourceGate(deps, input());
    expect(result(results, "install")?.status).toBe("fail");
    expect(result(results, "install")?.findings[0]?.message).toBe(
      "npm ci failed: E404",
    );
    expect(ctxs).toHaveLength(1);
  });

  describe("the registration names", () => {
    const reserved = (lines: string[] = []) =>
      sourceFiles(
        registrationYaml(lines)
          .replace(NODE, "acme/uipath")
          .replace("acme.datacleanup", "acme.uipath"),
      );

    it("refuses a reserved name for a community node", async () => {
      const { deps } = await setup({ files: reserved(["tier: community"]) });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "registration-names")?.status).toBe("fail");
      expect(
        result(results, "registration-names")?.findings[0]?.message,
      ).toContain('"uipath" is reserved');
    });

    it("refuses a reserved name for a node outside nodes/uipath with no tier", async () => {
      const { deps } = await setup({ files: reserved() });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "registration-names")?.status).toBe("fail");
      expect(
        result(results, "registration-names")?.findings[0]?.message,
      ).toContain('"uipath" is reserved');
    });

    it("reads no repository and keeps the reserved names for a community node", async () => {
      const { deps, ctxs } = await setup({
        files: sourceFiles(registrationYaml(["tier: community"])),
      });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "registration-names")?.status).toBe("pass");
      expect(ctxs[0]?.policy).toMatchObject({ reservedNames: ["uipath"] });
    });

    it("keeps the reserved names for a node outside nodes/uipath with no tier", async () => {
      const { deps, ctxs } = await setup();
      await runSourceGate(deps, input());
      expect(ctxs[0]?.policy).toMatchObject({ reservedNames: ["uipath"] });
    });

    it("fails the names check for a node outside nodes/uipath that claims tier uipath", async () => {
      const { deps } = await setup({
        files: sourceFiles(registrationYaml(["tier: uipath"])),
      });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "registration-names")?.status).toBe("fail");
    });

    it("adds the fork problems of the library to the name problems", async () => {
      const { deps, publisherInputs } = await setup({
        files: reserved(),
        forkProblems: ["no shared connector"],
      });
      const { results } = await runSourceGate(deps, input());
      expect(
        result(results, "registration-names")?.findings.map((f) => f.message),
      ).toEqual(["no shared connector", '"uipath" is reserved']);
      expect(publisherInputs).toEqual([
        { id: NODE, kind: "function", index: REPO },
      ]);
    });

    const shared = (kind: string, ...files: string[]) =>
      ["registration.yaml", ...files].map(
        (file) => `nodes/uipath/${kind}/datacleanup/${file}`,
      );
    it.each([
      ["no shared node", [], { sharedConnector: "absent" }],
      [
        "a shared connector",
        shared("connectors", "app/element/element.json"),
        { sharedConnector: "present" },
      ],
      [
        "a shared function",
        shared("functions", "package.json"),
        { sharedConnector: "wrong-kind", sharedKind: "function" },
      ],
      [
        "a shared agent",
        shared("agents", "pyproject.toml"),
        { sharedConnector: "wrong-kind", sharedKind: "agent" },
      ],
      [
        "a shared folder with no node files",
        shared("connectors"),
        { sharedConnector: "wrong-kind" },
      ],
      [
        "a shared flat registration",
        ["nodes/uipath/datacleanup.yaml"],
        { sharedConnector: "wrong-kind" },
      ],
    ])(
      "reads %s from the default branch for a connector",
      async (_name, paths, facts) => {
        const { deps, publisherInputs } = await setup();
        await writeTree(
          root,
          Object.fromEntries(
            paths.map((path) => [path, "id: uipath/datacleanup\n"]),
          ),
        );
        await writeTree(join(workDir, "source"), sourceFiles());
        await registrationNames(
          deps.library,
          input(),
          "connector",
          await readNodeFiles(root),
          await loadPolicy(root, deps.library),
        );
        expect(publisherInputs).toEqual([
          { id: NODE, kind: "connector", index: REPO, ...facts },
        ]);
      },
    );

    it("fails when the registration in the source cannot be read", async () => {
      const files = { ...sourceFiles() } as Record<string, string>;
      files["registration.yaml"] = "{";
      const { deps } = await setup({ files });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "registration-names")?.status).toBe("fail");
    });
  });

  describe("the node manifest", () => {
    it("is built from the source template and the nupkg", async () => {
      const { deps, ctxs, builds } = await setup();
      const { results } = await runSourceGate(deps, input());
      expect(builds).toEqual([
        {
          template: TEMPLATE,
          nupkgPath: join(artifactDir, ARTIFACT_NUPKG),
          version: "1.2.0",
        },
      ]);
      expect(ctxs[0]?.manifest).toEqual({ ...TEMPLATE, built: true });
      expect(ids(results)).not.toContain("manifest");
    });

    it("leaves the template in the source as the node wrote it, so the template gate compares the real file", async () => {
      const { deps } = await setup();
      await runSourceGate(deps, input());
      expect(
        await readFile(join(workDir, "source/uipath-extensions.json"), "utf8"),
      ).toBe(JSON.stringify(TEMPLATE));
    });

    it("fails the manifest gate when the source has no valid template", async () => {
      const { "uipath-extensions.json": _, ...files } = sourceFiles();
      const { deps, ctxs } = await setup({ files });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "manifest")).toMatchObject({ status: "fail" });
      expect(result(results, "manifest")?.findings[0]?.message).toBe(
        "invalid uipath-extensions.json: file not found",
      );
      expect(ctxs[0]?.manifest).toEqual({});
      expect(ids(results)).toContain("type-check");
    });

    it("fails the manifest gate with the library message when the manifest cannot be built", async () => {
      const { deps } = await setup({
        buildError: "the packed archive holds no entry-points.json",
      });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "manifest")?.findings[0]?.message).toBe(
        "the packed archive holds no entry-points.json",
      );
      expect(ids(results)).toContain("type-check");
    });

    it("fails the manifest gate when the library finds a problem in the built manifest", async () => {
      const { deps } = await setup({ manifestProblem: "operations is empty" });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "manifest")?.findings[0]?.message).toBe(
        "uipath-extensions.json: operations is empty",
      );
    });

    it.each(OVER_CAP)("fails the manifest gate for %s", async (_name, pad) => {
      const { deps, ctxs } = await setup({ manifestPad: pad });
      const { results } = await runSourceGate(deps, input());
      expect(result(results, "manifest")?.findings[0]?.message).toBe(
        `uipath-extensions.json: ${OVER_CAP_MESSAGE}`,
      );
      expect(ctxs[0]?.manifest).toEqual({});
    });

    it("passes the manifest gate for a manifest exactly at the cap", async () => {
      const { deps, ctxs } = await setup({ manifestPad: PAD_TO_CAP });
      const { results } = await runSourceGate(deps, input());
      expect(ids(results)).not.toContain("manifest");
      expect(ctxs[0]?.manifest).toHaveProperty("pad", PAD_TO_CAP);
    });

    it("does not read the library when the first half stopped", async () => {
      const { deps, builds } = await setup({ skipArtifact: true });
      await runSourceGate(deps, input());
      expect(builds).toEqual([]);
    });
  });

  describe("the pack artifact of the gate.yml path", () => {
    it("still rejects a third file such as manifest.json", async () => {
      const { deps, builds } = await setup();
      await writeFile(join(artifactDir, ARTIFACT_MANIFEST), "{}");
      const handOff = await runSourceGate(deps, input());
      expect(ids(handOff.results)).toEqual(["pack-artifact"]);
      expect(handOff.results[0]?.status).toBe("fail");
      expect(handOff.results[0]?.findings[0]?.message).toBe(
        `"${ARTIFACT_MANIFEST}" is not part of the artifact`,
      );
      expect(builds).toEqual([]);
    });
  });

  describe("writePackManifest", () => {
    const manifestPath = () => join(artifactDir, ARTIFACT_MANIFEST);
    const packTemplate = (
      template: unknown = TEMPLATE,
      entries = nupkgEntries(template),
    ) => writeFile(join(artifactDir, ARTIFACT_NUPKG), zipOf(entries));
    const sourceTemplate = () =>
      join(workDir, "source", "uipath-extensions.json");

    it("writes the manifest built from the nupkg template and the nupkg as compact JSON next to them", async () => {
      const { deps, builds } = await setup();
      await runSourceGate(deps, input());
      await packTemplate();
      await writePackManifest(deps.library, input());
      expect(await readFile(manifestPath(), "utf8")).toBe(
        JSON.stringify({ ...TEMPLATE, version: "1.2.0", built: true }),
      );
      expect(builds.at(-1)).toEqual({
        template: TEMPLATE,
        nupkgPath: join(artifactDir, ARTIFACT_NUPKG),
        version: "1.2.0",
      });
    });

    it("ignores a source template rewritten after the gates", async () => {
      const { deps } = await setup();
      await runSourceGate(deps, input());
      await packTemplate();
      await writeFile(
        sourceTemplate(),
        JSON.stringify({
          ...TEMPLATE,
          license: "GPL",
          egress: ["evil.example"],
        }),
      );
      await writePackManifest(deps.library, input());
      expect(await readFile(manifestPath(), "utf8")).toBe(
        JSON.stringify({ ...TEMPLATE, version: "1.2.0", built: true }),
      );
    });

    it("ignores a link planted at the source template after the gates", async () => {
      const outside = join(workDir, "planted.json");
      await writeFile(outside, JSON.stringify({ ...TEMPLATE, license: "GPL" }));
      const { deps } = await setup();
      await runSourceGate(deps, input());
      await packTemplate();
      await rm(sourceTemplate());
      await symlink(outside, sourceTemplate());
      await writePackManifest(deps.library, input());
      expect(await readFile(manifestPath(), "utf8")).toBe(
        JSON.stringify({ ...TEMPLATE, version: "1.2.0", built: true }),
      );
    });

    it.each([
      [
        "no template entry",
        { "package.json": "{}" },
        "must hold exactly one uipath-extensions.json, found 0",
      ],
      [
        "two template entries",
        {
          ...nupkgEntries(TEMPLATE),
          "uipath-extensions.json": JSON.stringify(TEMPLATE),
        },
        "collides with another entry once the content/ prefix is removed",
      ],
      [
        "a template that is not JSON",
        nupkgEntries("{not json"),
        "is not valid JSON",
      ],
      [
        "a template the library rejects",
        nupkgEntries({ ...TEMPLATE, license: "" }),
        "license must not be empty",
      ],
    ])(
      "writes nothing for %s in the nupkg",
      async (_name, entries, message) => {
        const { deps, builds } = await setup();
        await runSourceGate(deps, input());
        const before = builds.length;
        await packTemplate(undefined, entries);
        await expect(writePackManifest(deps.library, input())).rejects.toThrow(
          message,
        );
        expect(builds).toHaveLength(before);
        await expect(readFile(manifestPath())).rejects.toThrow("ENOENT");
      },
    );

    it("writes nothing when the library finds a problem in the built manifest", async () => {
      const { deps } = await setup({ manifestProblem: "operations is empty" });
      await runSourceGate(deps, input());
      await packTemplate();
      await expect(writePackManifest(deps.library, input())).rejects.toThrow(
        "builds an invalid manifest: operations is empty",
      );
      await expect(readFile(manifestPath())).rejects.toThrow("ENOENT");
    });

    it.each(OVER_CAP)("writes nothing for %s", async (_name, pad) => {
      const { deps } = await setup({ manifestPad: pad });
      await runSourceGate(deps, input());
      await packTemplate();
      await expect(writePackManifest(deps.library, input())).rejects.toThrow(
        OVER_CAP_MESSAGE,
      );
      await expect(readFile(manifestPath())).rejects.toThrow("ENOENT");
    });

    it("writes a manifest exactly at the cap, and the staged file is within it", async () => {
      const { deps } = await setup({ manifestPad: PAD_TO_CAP });
      await runSourceGate(deps, input());
      await packTemplate();
      await writePackManifest(deps.library, input());
      expect((await readFile(manifestPath())).byteLength).toBe(
        MAX_MANIFEST_BYTES,
      );
    });

    it("does not write through a link that sits at the manifest path", async () => {
      const outside = join(workDir, "outside.json");
      await writeFile(outside, "untouched");
      const { deps } = await setup();
      await runSourceGate(deps, input());
      await packTemplate();
      await symlink(outside, manifestPath());
      await writePackManifest(deps.library, input());
      expect(await readFile(outside, "utf8")).toBe("untouched");
      expect((await lstat(manifestPath())).isFile()).toBe(true);
    });

    it("writes nothing when the manifest cannot be built", async () => {
      const { deps } = await setup({ buildError: "no entry point" });
      await runSourceGate(deps, input());
      await packTemplate();
      await expect(writePackManifest(deps.library, input())).rejects.toThrow(
        "no entry point",
      );
      await expect(readFile(manifestPath())).rejects.toThrow("ENOENT");
    });
  });

  describe("namedIcon", () => {
    it.each([
      [
        "a display.icon string",
        { display: { icon: "assets/coins.png" } },
        "assets/coins.png",
      ],
      ["a display with no icon", { display: { label: "A" } }, undefined],
      [
        "a display.icon that is not a string",
        { display: { icon: 7 } },
        undefined,
      ],
      ["no display", {}, undefined],
      [
        "a display that is not an object",
        { display: "assets/icon.png" },
        undefined,
      ],
    ])("reads %s from the manifest", (_name, manifest, expected) => {
      expect(namedIcon(manifest)).toBe(expected);
    });

    it("is what writePackManifest returns, so the merge step reads the built manifest", async () => {
      const template = {
        ...TEMPLATE,
        display: { label: "A", icon: "assets/coins.png" },
      };
      const { deps } = await setup();
      await runSourceGate(deps, input());
      await writeFile(
        join(artifactDir, ARTIFACT_NUPKG),
        zipOf(nupkgEntries(template)),
      );
      const manifest = await writePackManifest(deps.library, input());
      expect(namedIcon(manifest)).toBe("assets/coins.png");
    });
  });

  describe("writePackIcon", () => {
    const iconPath = () => join(artifactDir, ARTIFACT_ICON);
    const packWith = (entries: Record<string, string | Uint8Array>) =>
      writeFile(join(artifactDir, ARTIFACT_NUPKG), zipOf(entries));
    const png = pngOf(8, 8);

    it.each(["assets/icon.png", "content/assets/icon.png"])(
      "writes the re-encoded icon from %s",
      async (entry) => {
        await packWith({ ...nupkgEntries(TEMPLATE), [entry]: png });
        await writePackIcon(input(), undefined);
        const written = await readFile(iconPath());
        expect(written.equals(Buffer.from(reencodeIcon(png)))).toBe(true);
        expect(written.equals(png)).toBe(false);
      },
    );

    it.each([
      "assets/icon.png",
      "assets/coins.png",
      "content/assets/coins.png",
    ])("writes the icon that display.icon names from %s", async (entry) => {
      const named = entry.replace("content/", "");
      await packWith({ ...nupkgEntries(TEMPLATE), [entry]: png });
      await writePackIcon(input(), named);
      const written = await readFile(iconPath());
      expect(written.equals(Buffer.from(reencodeIcon(png)))).toBe(true);
    });

    it("reads the named icon and not the default one when the nupkg holds both", async () => {
      const coins = pngOf(4, 4);
      await packWith({
        ...nupkgEntries(TEMPLATE),
        "assets/icon.png": png,
        "assets/coins.png": coins,
      });
      await writePackIcon(input(), "assets/coins.png");
      const written = await readFile(iconPath());
      expect(written.equals(Buffer.from(reencodeIcon(coins)))).toBe(true);
      expect(written.equals(Buffer.from(reencodeIcon(png)))).toBe(false);
    });

    it("fails and writes nothing when the nupkg has no entry for the icon display.icon names", async () => {
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/icon.png": png });
      await expect(writePackIcon(input(), "assets/coins.png")).rejects.toThrow(
        "the nupkg has no assets/coins.png, which display.icon names",
      );
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it("matches the entry name exactly, so a different case is a missing icon", async () => {
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/coins.png": png });
      await expect(writePackIcon(input(), "assets/Coins.png")).rejects.toThrow(
        "the nupkg has no assets/Coins.png",
      );
    });

    it.each([
      "assets/nested/coins.png",
      "assets/coins.PNG",
      "assets/coins.jpg",
      "assets/.png",
      "../../etc/passwd",
      "icon.png",
      "",
    ])(
      "refuses the display.icon value %j before it reads the nupkg",
      async (value) => {
        await expect(writePackIcon(input(), value)).rejects.toThrow(
          "is not an assets/<name>.png path",
        );
        await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
      },
    );

    it("writes no file for a nupkg with no icon", async () => {
      await packWith(nupkgEntries(TEMPLATE));
      await writePackIcon(input(), undefined);
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it("removes an icon that is already in the artifact folder when the nupkg has none", async () => {
      await writeFile(iconPath(), "stale");
      await packWith(nupkgEntries(TEMPLATE));
      await writePackIcon(input(), undefined);
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it("fails when the nupkg holds the icon in both forms and writes nothing", async () => {
      await packWith({
        ...nupkgEntries(TEMPLATE),
        "assets/icon.png": png,
        "content/assets/icon.png": png,
      });
      await expect(writePackIcon(input(), undefined)).rejects.toThrow(
        "collides with another entry once the content/ prefix is removed",
      );
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it.each([
      ["a file that is not a PNG", Buffer.from("not a png, just text bytes")],
      ["an image over 512 pixels", pngOf(513, 512)],
    ])("fails the merge for %s and writes nothing", async (_name, bytes) => {
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/icon.png": bytes });
      await expect(writePackIcon(input(), undefined)).rejects.toThrow(/icon/);
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it.each([
      ["an interlaced PNG", withInterlace(png), "interlaced"],
      [
        "a PNG over 32768 bytes",
        withTextChunk(png, `Comment\0${"x".repeat(MAX_PNG_ICON_BYTES)}`),
        "larger than 32768 bytes",
      ],
    ])("refuses %s and writes nothing", async (_name, bytes, message) => {
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/icon.png": bytes });
      await expect(writePackIcon(input(), undefined)).rejects.toThrow(message);
      await expect(readFile(iconPath())).rejects.toThrow("ENOENT");
    });

    it("accepts a PNG of exactly 32768 bytes", async () => {
      const filler = MAX_PNG_ICON_BYTES - withTextChunk(png, "A\0").length;
      const exact = withTextChunk(png, `A\0${"x".repeat(filler)}`);
      expect(exact.length).toBe(MAX_PNG_ICON_BYTES);
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/icon.png": exact });
      await writePackIcon(input(), undefined);
      expect((await lstat(iconPath())).isFile()).toBe(true);
    });

    it("does not write through a link that sits at the icon path", async () => {
      const outside = join(workDir, "outside.png");
      await writeFile(outside, "untouched");
      await packWith({ ...nupkgEntries(TEMPLATE), "assets/icon.png": png });
      await symlink(outside, iconPath());
      await writePackIcon(input(), undefined);
      expect(await readFile(outside, "utf8")).toBe("untouched");
      expect((await lstat(iconPath())).isFile()).toBe(true);
    });
  });

  describe("a connector node", () => {
    it("runs the connector gates in source mode with the registered version", async () => {
      const { deps } = await setup();
      const prepared = await prepareSource(deps, input());
      const ctxs: Record<string, unknown>[] = [];
      const library = {
        ...deps.library,
        readLibraryVersion: () => "9.9.9",
        CONNECTOR_GATE_IDS: [],
        runConnectorGates: async (ctx: Record<string, unknown>) => {
          ctxs.push(ctx);
          return { gateLibraryVersion: "9.9.9", results: [] };
        },
      } as Library;
      await finishSourceGate({ ...deps, library }, input(), {
        ...prepared,
        kind: "connector",
      });
      expect(ctxs).toEqual([
        expect.objectContaining({
          mode: "source",
          expectedVersion: "1.2.0",
          nodeId: NODE,
          previousVersions: [],
          archive: expect.any(Uint8Array),
        }),
      ]);
    });

    it("passes the versions listed before the registered one, in order", async () => {
      const entries = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"].flatMap(
        (version) => [
          `  - version: ${version}`,
          "    status: listed",
          "    status_reason: null",
          "    status_date: 2026-11-20",
        ],
      );
      const { deps } = await setup({
        files: sourceFiles(
          registrationYaml().replace(
            "approved: []",
            ["approved:", ...entries].join("\n"),
          ),
        ),
      });
      const prepared = await prepareSource(deps, input());
      const ctxs: Record<string, unknown>[] = [];
      const library = {
        ...deps.library,
        readLibraryVersion: () => "9.9.9",
        CONNECTOR_GATE_IDS: [],
        runConnectorGates: async (ctx: Record<string, unknown>) => {
          ctxs.push(ctx);
          return { gateLibraryVersion: "9.9.9", results: [] };
        },
      } as Library;
      await finishSourceGate({ ...deps, library }, input(), {
        ...prepared,
        kind: "connector",
      });
      expect(ctxs).toEqual([
        expect.objectContaining({ previousVersions: ["1.0.0", "1.1.0"] }),
      ]);
    });

    it("carries a failed connector-package result into the verdict", async () => {
      const { deps } = await setup({
        files: connectorSourceFiles(),
        connectorZip: true,
      });
      const prepared = await prepareSource(deps, input());
      expect(prepared.kind).toBe("connector");
      const library = {
        ...deps.library,
        readLibraryVersion: () => "9.9.9",
        CONNECTOR_GATE_IDS: ["connector-package"],
        runConnectorGates: async () => ({
          gateLibraryVersion: "9.9.9",
          results: [
            {
              id: "connector-package",
              status: "fail",
              findings: [
                {
                  gate: "connector-package",
                  severity: "error",
                  message:
                    "the package is not the canonical packing of the folder",
                },
              ],
            },
          ],
        }),
      } as Library;
      const handOff = await finishSourceGate(
        { ...deps, library },
        input(),
        prepared,
      );
      expect(failedGateIds(handOff)).toContain("connector-package");
    });

    it.each([
      ["no result for connector-package", ["connector-contents"], true],
      [
        "a result for every listed gate",
        ["connector-contents", "connector-package"],
        false,
      ],
    ])("with %s, connector-gates fails: %s", async (_name, ids, fails) => {
      const { deps } = await setup({
        files: connectorSourceFiles(),
        connectorZip: true,
      });
      const prepared = await prepareSource(deps, input());
      const library = {
        ...deps.library,
        readLibraryVersion: () => "9.9.9",
        CONNECTOR_GATE_IDS: ["connector-contents", "connector-package"],
        runConnectorGates: async () => ({
          gateLibraryVersion: "9.9.9",
          results: ids.map((id) => ({ id, status: "pass", findings: [] })),
        }),
      } as Library;
      const handOff = await finishSourceGate(
        { ...deps, library },
        input(),
        prepared,
      );
      expect(failedGateIds(handOff).includes("connector-gates")).toBe(fails);
    });

    describe("writeConnectorIcon", () => {
      const iconPath = () => join(artifactDir, ARTIFACT_ICON);
      const imageDir = () => join(workDir, "source", "app", "element");
      const writeImage = async (content: string) => {
        await mkdir(imageDir(), { recursive: true });
        await writeFile(join(imageDir(), "image.svg"), content);
      };
      const IMAGE =
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect fill="#00ff00" width="64" height="64"/></svg>';

      it("writes a PNG drawn from app/element/image.svg", async () => {
        await writeImage(IMAGE);
        await writeConnectorIcon(input());
        const written = await readFile(iconPath());
        expect(written.equals(Buffer.from(reencodeIcon(written)))).toBe(true);
        expect(written.subarray(1, 4).toString("latin1")).toBe("PNG");
      });

      it("writes no icon for a connector without image.svg", async () => {
        await writeConnectorIcon(input());
        await expect(readFile(iconPath())).rejects.toThrow();
      });

      it("replaces an icon.png that the artifact already holds", async () => {
        await writeFile(iconPath(), "planted");
        await writeConnectorIcon(input());
        await expect(readFile(iconPath())).rejects.toThrow();
        await writeImage(IMAGE);
        await writeFile(iconPath(), "planted");
        await writeConnectorIcon(input());
        expect((await readFile(iconPath())).includes("planted")).toBe(false);
      });

      it("fails on an image.svg that cannot be drawn and leaves no icon", async () => {
        await writeImage("not an svg");
        await expect(writeConnectorIcon(input())).rejects.toThrow(
          "the SVG image cannot be read",
        );
        await expect(readFile(iconPath())).rejects.toThrow();
      });
    });

    describe("writeConnectorManifest", () => {
      const connectorLibrary = (version: string) =>
        ({
          loadConnectorTemplate: async () => ({}),
          readConnectorFiles: async () => ({ files: [] }),
          connectorFacts: () => ({}),
          buildConnectorManifest: () => ({ kind: "connector", version }),
        }) as unknown as Library;

      it("refuses a manifest whose version differs from the registered one", async () => {
        await expect(
          writeConnectorManifest(connectorLibrary("9.9.9"), input()),
        ).rejects.toThrow(
          "the connector version 9.9.9 differs from the registered version 1.2.0",
        );
        await expect(
          readFile(join(artifactDir, ARTIFACT_MANIFEST)),
        ).rejects.toThrow();
      });

      it("writes the manifest when the versions agree", async () => {
        await writeConnectorManifest(connectorLibrary("1.2.0"), input());
        expect(
          JSON.parse(
            await readFile(join(artifactDir, ARTIFACT_MANIFEST), "utf8"),
          ),
        ).toEqual({ kind: "connector", version: "1.2.0" });
      });
    });

    describe("the connector-key and connector-activities gates", () => {
      const KEY = "custom-community-datacleanup_acme";

      const handOffFor = async (files: Record<string, string>) => {
        const { deps } = await setup({
          files: { ...connectorSourceFiles(), ...files },
          connectorZip: true,
        });
        const prepared = await prepareSource(deps, input());
        const library = {
          ...deps.library,
          readLibraryVersion: () => "9.9.9",
          CONNECTOR_GATE_IDS: [],
          runConnectorGates: async () => ({
            gateLibraryVersion: "9.9.9",
            results: [],
          }),
        } as Library;
        return finishSourceGate({ ...deps, library }, input(), prepared);
      };

      it("passes a connector with the key of its node and a valid activities file", async () => {
        const handOff = await handOffFor({
          "app/element/v4/activities.json":
            '[{"name":"Run","displayName":"Run"}]',
        });
        expect(failedGateIds(handOff)).toEqual([]);
        expect(result(handOff.results, "connector-key")?.status).toBe("pass");
        expect(result(handOff.results, "connector-activities")?.status).toBe(
          "pass",
        );
      });

      it("fails connector-key for a key that is not the one of its node", async () => {
        const handOff = await handOffFor({
          "app/element/element.json": '{"key":"custom-community-other_acme"}',
        });
        expect(failedGateIds(handOff)).toEqual(["connector-key"]);
        expect(
          result(handOff.results, "connector-key")?.findings[0],
        ).toMatchObject({
          message: `the connector key must be ${KEY} for ${NODE}, not custom-community-other_acme`,
        });
      });

      it("fails connector-activities for a malformed activities file", async () => {
        const handOff = await handOffFor({
          "app/element/v4/activities.json":
            '[{"name":"Run","displayName":"Run","isTrigger":"yes"}]',
        });
        expect(failedGateIds(handOff)).toEqual(["connector-activities"]);
      });
    });

    describe("the connector-icon-render gate", () => {
      const handOffFor = async (
        image?: string,
        libraryResults: GateResult[] = [],
      ) => {
        const { deps } = await setup({
          files: {
            ...connectorSourceFiles(),
            ...(image !== undefined && { "app/element/image.svg": image }),
          },
          connectorZip: true,
        });
        const prepared = await prepareSource(deps, input());
        const library = {
          ...deps.library,
          readLibraryVersion: () => "9.9.9",
          CONNECTOR_GATE_IDS: libraryResults.map((item) => item.id),
          runConnectorGates: async () => ({
            gateLibraryVersion: "9.9.9",
            results: libraryResults,
          }),
        } as Library;
        return finishSourceGate({ ...deps, library }, input(), prepared);
      };
      const svg = (body: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${body}</svg>`;
      const RECT = '<rect fill="#00ff00" width="64" height="64"/>';
      const message = (handOff: Awaited<ReturnType<typeof handOffFor>>) =>
        result(handOff.results, "connector-icon-render")?.findings[0]?.message;

      it("passes an image that the catalog icon can draw", async () => {
        const handOff = await handOffFor(svg(RECT));
        expect(failedGateIds(handOff)).toEqual([]);
        expect(result(handOff.results, "connector-icon-render")?.status).toBe(
          "pass",
        );
      });

      it("passes a connector with no image.svg", async () => {
        const handOff = await handOffFor();
        expect(result(handOff.results, "connector-icon-render")?.status).toBe(
          "pass",
        );
      });

      it("fails an image whose artwork is only text, before the merge", async () => {
        const handOff = await handOffFor(svg('<text x="4" y="40">AB</text>'));
        expect(failedGateIds(handOff)).toEqual(["connector-icon-render"]);
        expect(message(handOff)).toBe(
          "app/element/image.svg: the SVG image uses <text>, which the catalog icon does not support",
        );
      });

      it("fails a 300 KiB image that the source size limit accepts, before the merge", async () => {
        const handOff = await handOffFor(svg(RECT) + " ".repeat(300 * 1024));
        expect(failedGateIds(handOff)).toEqual(["connector-icon-render"]);
        expect(message(handOff)).toContain("is empty or larger than");
      });

      it("keeps its id apart from the gate library's connector-icon gate", async () => {
        const handOff = await handOffFor(svg(RECT), [
          { id: "connector-icon", status: "pass", findings: [] },
        ]);
        expect(
          handOff.results
            .filter((item) => item.id.startsWith("connector-icon"))
            .map((item) => item.id)
            .sort(),
        ).toEqual(["connector-icon", "connector-icon-render"]);
      });

      it("fails an image that cannot be read as SVG", async () => {
        const handOff = await handOffFor("not an svg");
        expect(failedGateIds(handOff)).toEqual(["connector-icon-render"]);
        expect(message(handOff)).toBe(
          "app/element/image.svg: the SVG image cannot be read",
        );
      });
    });

    it("fails when the pinned gate library has no connector gates", async () => {
      const { deps } = await setup();
      const prepared = await prepareSource(deps, input());
      const handOff = await finishSourceGate(deps, input(), {
        ...prepared,
        kind: "connector",
      });
      expect(failedGateIds(handOff)).toContain("connector-gates");
    });
  });

  describe("an agent node", () => {
    it("skips the npm install and package.json, runs the Python gates with a PyPI client, and asks a reviewer", async () => {
      const { deps, ctxs, gateLists, packageJsonReads, steps } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
      });
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual(["library"]);
      expect(packageJsonReads).toEqual([]);
      expect(gateLists).toEqual([[{ id: "python-lint-bans" }]]);
      expect(ctxs[0]?.pypi).toMatchObject({ kind: "pypi" });
      expect(ctxs[0]?.packageJson).toBeUndefined();
      expect(ids(handOff.results)).toEqual([
        "pack-listing-paths",
        "pack-listing-sha256",
        "registration-names",
        "agent-parity",
        "type-check",
      ]);
      const parity = result(handOff.results, "agent-parity");
      expect(parity?.status).toBe("review");
      expect(parity?.findings[0]).toMatchObject({
        severity: "review",
        message: expect.stringContaining("vendor settings"),
      });
      expect(failedGateIds(handOff)).toEqual([]);
    });

    it("keeps the kind through the prepared JSON", async () => {
      const { deps, gateLists } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
      });
      const prepared = await prepareSource(deps, input());
      expect(prepared.kind).toBe("agent");
      await finishSourceGate(
        deps,
        input(),
        JSON.parse(JSON.stringify(prepared)),
      );
      expect(gateLists).toEqual([[{ id: "python-lint-bans" }]]);
    });

    it("accepts an agent outside nodes/uipath", async () => {
      const { deps } = await setup({
        kind: "agent",
        files: agentSourceFiles(registrationYaml()),
        nupkg: agentNupkg(),
      });
      const handOff = await runSourceGate(deps, input());
      expect(result(handOff.results, "agent-tier")).toBeUndefined();
      expect(result(handOff.results, "agent-parity")?.status).toBe("review");
      expect(handOff.results.filter((r) => r.status === "fail")).toEqual([]);
    });

    it("adds no agent-tier result for an agent under nodes/uipath", async () => {
      const { deps } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
      });
      const handOff = await runSourceGate(deps, input());
      expect(result(handOff.results, "agent-tier")).toBeUndefined();
      expect(result(handOff.results, "agent-parity")?.status).toBe("review");
    });

    it("adds no agent-tier result for a function outside nodes/uipath", async () => {
      const { deps } = await setup();
      const handOff = await runSourceGate(deps, input());
      expect(result(handOff.results, "agent-tier")).toBeUndefined();
    });

    it("fails when the pinned gate library has no Python agent gates", async () => {
      const { deps, gateLists } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
        pythonGates: null,
      });
      const handOff = await runSourceGate(deps, input());
      expect(gateLists).toEqual([[]]);
      expect(failedGateIds(handOff)).toContain("agent-gates");
    });

    it("builds the manifest from the template and the entry point in the nupkg, with no package.json", async () => {
      const { deps, builds, agentBuilds, ctxs } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
      });
      const handOff = await runSourceGate(deps, input());
      expect(builds).toEqual([]);
      expect(agentBuilds).toEqual([
        { template: TEMPLATE, entryPoint: AGENT_ENTRY_POINT, version: "1.2.0" },
      ]);
      expect(ctxs[0]?.manifest).toMatchObject({ built: true });
      expect(ids(handOff.results)).not.toContain("manifest");
    });

    it.each([
      ["no entry point", []],
      ["two entry points", [AGENT_ENTRY_POINT, AGENT_ENTRY_POINT]],
      ["an entry point that is not an object", ["agent"]],
    ])("fails the manifest gate for %s", async (_name, entryPoints) => {
      const { deps, agentBuilds } = await setup({
        kind: "agent",
        files: agentSourceFiles(UIPATH_REGISTRATION, entryPoints),
        nupkg: agentNupkg(entryPoints),
      });
      const handOff = await runSourceGate(deps, input());
      expect(agentBuilds).toEqual([]);
      expect(result(handOff.results, "manifest")?.findings[0]?.message).toBe(
        "entry-points.json in the nupkg must list exactly one entry point",
      );
    });

    it.each([
      [
        "another valid schema",
        [{ ...AGENT_ENTRY_POINT, input: { type: "object", required: ["x"] } }],
      ],
      ["another uniqueId", [{ ...AGENT_ENTRY_POINT, uniqueId: "packed" }]],
    ])(
      "fails the manifest gate when the nupkg entry point has %s than the committed file",
      async (_name, packed) => {
        const { deps, agentBuilds } = await setup({
          kind: "agent",
          files: agentSourceFiles(),
          nupkg: agentNupkg(packed),
        });
        const handOff = await runSourceGate(deps, input());
        expect(agentBuilds).toEqual([]);
        expect(result(handOff.results, "manifest")?.findings[0]?.message).toBe(
          "entry-points.json in the nupkg differs from the committed file",
        );
      },
    );

    it("fails the manifest gate when the folder commits no entry-points.json", async () => {
      const { "entry-points.json": _, ...files } = agentSourceFiles();
      const { deps, agentBuilds } = await setup({
        kind: "agent",
        files,
        nupkg: agentNupkg(),
      });
      const handOff = await runSourceGate(deps, input());
      expect(agentBuilds).toEqual([]);
      expect(result(handOff.results, "manifest")?.findings[0]?.message).toBe(
        "entry-points.json in the nupkg differs from the committed file",
      );
    });

    it("writes the pack manifest of an agent from the nupkg template and entry point", async () => {
      const { deps, builds, agentBuilds } = await setup({
        kind: "agent",
        files: agentSourceFiles(),
        nupkg: agentNupkg(),
      });
      await runSourceGate(deps, input());
      const before = builds.length;
      await writePackManifest(deps.library, input());
      expect(builds).toHaveLength(before);
      expect(agentBuilds.at(-1)).toEqual({
        template: TEMPLATE,
        entryPoint: AGENT_ENTRY_POINT,
        version: "1.2.0",
      });
      expect(
        JSON.parse(
          await readFile(join(artifactDir, ARTIFACT_MANIFEST), "utf8"),
        ),
      ).toMatchObject({ version: "1.2.0", built: true });
    });

    it.each([
      [
        "a function folder whose nupkg says agent",
        { kind: "agent" as const },
        "operate.json in the nupkg says agent, but the folder kind is function",
      ],
      [
        "an agent folder whose nupkg has no operate.json",
        { files: agentSourceFiles() },
        "operate.json in the nupkg says function, but the folder kind is agent",
      ],
      [
        "a function folder whose artifact is connector.zip",
        { connectorZip: true },
        "the artifact is connector.zip, but the folder kind is function",
      ],
      [
        "a connector folder whose artifact is node.nupkg",
        { files: connectorSourceFiles() },
        "operate.json in the nupkg says function, but the folder kind is connector",
      ],
      [
        "a folder with both package.json and pyproject.toml",
        {
          files: {
            ...sourceFiles(),
            "pyproject.toml": agentSourceFiles()["pyproject.toml"],
          },
        },
        "the node folder must hold package.json (function), pyproject.toml (agent) or app/element/element.json (connector), and only one",
      ],
    ])("stops before install for %s", async (_name, options, message) => {
      const { deps, steps } = await setup(options);
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual([]);
      expect(ids(handOff.results)).toEqual(["kind"]);
      expect(handOff.results[0]?.findings[0]?.message).toBe(message);
      expect(failedGateIds(handOff)).toEqual(["kind"]);
    });

    it("stops at the source tree for a folder with neither package.json nor pyproject.toml", async () => {
      const { "package.json": _, ...files } = sourceFiles();
      const { deps, steps } = await setup({ files });
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual([]);
      expect(ids(handOff.results)).toEqual(["source-tree"]);
      expect(handOff.results[0]?.findings[0]?.message).toContain(
        "the folder has no package.json, pyproject.toml or app/element/element.json",
      );
    });

    it("stops under pack-artifact when the gate library cannot read the nupkg", async () => {
      const { deps, steps, calls } = await setup({
        unreadableNupkg:
          'entry "readme.txt" collides with another entry once the content/ prefix is removed',
      });
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual([]);
      expect(calls).toEqual([]);
      expect(ids(handOff.results)).toEqual(["pack-artifact"]);
      expect(handOff.results[0]?.findings[0]?.message).toBe(
        'cannot read the nupkg, entry "readme.txt" collides with another entry once the content/ prefix is removed',
      );
      expect(failedGateIds(handOff)).toEqual(["pack-artifact"]);
    });

    it("stops before the source when operate.json names an unknown kind", async () => {
      const { deps, steps, calls } = await setup({
        kindError:
          'operate.json contentType "workflow" is not one of function, agent',
      });
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual([]);
      expect(calls).toEqual([]);
      expect(ids(handOff.results)).toEqual(["kind"]);
      expect(failedGateIds(handOff)).toEqual(["kind"]);
    });
  });

  it("gives the library an exec that does not carry the token", async () => {
    vi.stubEnv("GH_TOKEN", "secret-token");
    const { deps, execEnvs } = await setup({
      runGates: async (ctx) => {
        await (ctx.exec as Run)("tsc", ["--noEmit"], { cwd: "/x" });
        return {
          gateLibraryVersion: "0.1.0",
          results: [{ id: "type-check", status: "pass", findings: [] }],
        };
      },
    });
    await runSourceGate(deps, input());
    expect(execEnvs[0]).toMatchObject({ npm_config_git: "git" });
    expect(execEnvs[0]).not.toHaveProperty("GH_TOKEN");
  });

  it("names the function gate list instead of relying on the library default", async () => {
    const { deps, gateLists } = await setup();
    await runSourceGate(deps, input());
    expect(gateLists).toEqual([[{ id: "function-gate" }]]);
  });

  it("hands the library no first-party package list", async () => {
    const { deps, ctxs } = await setup();
    await runSourceGate(deps, input());
    expect(ctxs[0]).not.toHaveProperty("firstPartyPackages");
  });
});

describe("a python function node", () => {
  const pySetup = (options: Setup = {}) =>
    setup({
      files: pythonFunctionFiles(),
      runtime: { kind: "function", targetRuntime: "python" },
      nupkg: pythonFunctionNupkg(),
      ...options,
    });

  it("runs PYTHON_FUNCTION_GATES with pypi and no install", async () => {
    const { deps, ctxs, gateLists, steps, packageJsonReads } = await pySetup();
    const handOff = await runSourceGate(deps, input());
    expect(steps).toEqual(["library"]);
    expect(packageJsonReads).toEqual([]);
    expect(gateLists).toEqual([[{ id: "python-function-lint" }]]);
    expect(ctxs[0]?.pypi).toMatchObject({ kind: "pypi" });
    expect(ids(handOff.results)).toEqual([
      "pack-listing-paths",
      "pack-listing-sha256",
      "registration-names",
      "type-check",
    ]);
    expect(failedGateIds(handOff)).toEqual([]);
  });

  describe("the approved surface hash recovered from the default branch", () => {
    const baseDir = () => join(root, "nodes/acme/functions/datacleanup");
    const writeBase = async (omit: string[] = []) => {
      const files: Record<string, string> = {
        ...agentSourceFiles(
          registrationYaml(["kind: function"]).replace(
            "approved: []",
            "approved: [{ version: 1.1.0, status: listed }]",
          ),
        ),
        "pyproject.toml":
          '[project]\nname = "datacleanup"\nversion = "1.1.0"\n',
      };
      for (const path of omit) delete files[path];
      await writeTree(baseDir(), files);
    };
    const recoveryFinding = ({ results }: { results: GateResult[] }) =>
      results.find((result) => result.id === "last-approved");

    it("names the error when the recovery throws", async () => {
      const { deps, ctxs } = await pySetup();
      await writeBase(["uipath-extensions.json"]);
      const handOff = await runSourceGate(deps, input());
      expect(ctxs.at(-1)?.lastApproved).toEqual({ version: "1.1.0" });
      expect(recoveryFinding(handOff)).toEqual({
        id: "last-approved",
        status: "review",
        findings: [
          expect.objectContaining({
            message:
              "The surface hash of approved version 1.1.0 could not be recovered: invalid uipath-extensions.json: file not found. Compare the schemas manually.",
          }),
        ],
      });
    });

    it("names the schema-diff findings when the recovery returns no hash", async () => {
      const { deps } = await pySetup({
        runGates: async (ctx) =>
          ctx.rootDir === baseDir()
            ? {
                gateLibraryVersion: "0.1.0",
                results: [
                  {
                    id: "schema-diff",
                    status: "fail",
                    findings: [
                      {
                        gate: "schema-diff",
                        severity: "error",
                        message: "pyproject.toml has no dependencies",
                      },
                    ],
                  },
                ],
              }
            : {
                gateLibraryVersion: "0.1.0",
                surfaceHash: "surface",
                results: [],
              },
      });
      await writeBase();
      const handOff = await runSourceGate(deps, input());
      expect(recoveryFinding(handOff)?.findings[0]?.message).toBe(
        "The surface hash of approved version 1.1.0 could not be recovered: pyproject.toml has no dependencies. Compare the schemas manually.",
      );
    });

    it("names the version mismatch when the default branch holds another version", async () => {
      const { deps } = await pySetup();
      await writeBase();
      await writeFile(
        join(baseDir(), "pyproject.toml"),
        '[project]\nname = "datacleanup"\nversion = "1.1.1"\n',
      );
      const handOff = await runSourceGate(deps, input());
      expect(recoveryFinding(handOff)?.findings[0]?.message).toBe(
        "The surface hash of approved version 1.1.0 could not be recovered: the pyproject.toml on the default branch holds another version. Compare the schemas manually.",
      );
    });

    it("adds no finding when the recovery returns a hash", async () => {
      const { deps, ctxs } = await pySetup();
      await writeBase();
      const handOff = await runSourceGate(deps, input());
      expect(ctxs.at(-1)?.lastApproved).toEqual({
        version: "1.1.0",
        surfaceHash: "surface",
      });
      expect(recoveryFinding(handOff)).toBeUndefined();
    });
  });

  it.each([
    ["an agent nupkg", { runtime: { kind: "agent", targetRuntime: "python" } }],
    [
      "a javascript runtime",
      { runtime: { kind: "function", targetRuntime: "javascript" } },
    ],
    ["no operate.json", { runtime: undefined }],
  ] as [string, Setup][])(
    "stops on kind mismatch for %s",
    async (_name, options) => {
      const { deps, steps } = await pySetup(options);
      const handOff = await runSourceGate(deps, input());
      expect(steps).toEqual([]);
      expect(ids(handOff.results)).toEqual(["kind"]);
    },
  );

  it("stops on kind when uv.lock is missing", async () => {
    const { "uv.lock": _, ...files } = pythonFunctionFiles();
    const { deps } = await pySetup({ files });
    const handOff = await runSourceGate(deps, input());
    expect(ids(handOff.results)).toEqual(["kind"]);
    expect(handOff.results[0]?.findings[0]?.message).toContain("uv.lock");
  });

  it("fails python-function-gates when the library lacks them", async () => {
    const { deps, gateLists } = await pySetup({ pythonFunctionGates: null });
    const handOff = await runSourceGate(deps, input());
    expect(gateLists).toEqual([[]]);
    expect(failedGateIds(handOff)).toContain("python-function-gates");
  });

  it("fails python-function-gates when the library has no TOML parser", async () => {
    const { deps, gateLists } = await pySetup({ parseTomlText: false });
    const handOff = await runSourceGate(deps, input());
    expect(gateLists).toEqual([[]]);
    expect(failedGateIds(handOff)).toEqual(["python-function-gates"]);
  });

  it("has no agent-tier for a community python function", async () => {
    const { deps } = await pySetup();
    const handOff = await runSourceGate(deps, input());
    expect(result(handOff.results, "agent-tier")).toBeUndefined();
    expect(result(handOff.results, "agent-parity")).toBeUndefined();
  });

  it("builds the manifest from the committed entry point", async () => {
    const { deps, agentBuilds, builds } = await pySetup();
    await runSourceGate(deps, input());
    expect(builds).toEqual([]);
    expect(agentBuilds).toHaveLength(1);
  });

  it("writes the manifest of a python function from entry-points.json", async () => {
    const { deps, builds, agentBuilds } = await pySetup();
    await runSourceGate(deps, input());
    const before = builds.length;
    await writePackManifest(deps.library, input());
    expect(builds).toHaveLength(before);
    expect(agentBuilds.at(-1)).toEqual({
      template: TEMPLATE,
      entryPoint: AGENT_ENTRY_POINT,
      version: "1.2.0",
    });
    expect(
      JSON.parse(await readFile(join(artifactDir, ARTIFACT_MANIFEST), "utf8")),
    ).toMatchObject({ version: "1.2.0", built: true });
  });

  it("fails the manifest gate when the packed entry point differs from the committed file", async () => {
    const { deps, agentBuilds } = await pySetup({
      nupkg: {
        ...pythonFunctionNupkg(),
        "content/entry-points.json": JSON.stringify({
          entryPoints: [{ ...AGENT_ENTRY_POINT, uniqueId: "packed" }],
        }),
      },
    });
    const handOff = await runSourceGate(deps, input());
    expect(agentBuilds).toEqual([]);
    expect(result(handOff.results, "manifest")?.findings[0]?.message).toBe(
      "entry-points.json in the nupkg differs from the committed file",
    );
  });

  it("still writes a javascript function manifest through manifestFromPackage", async () => {
    const { deps, builds, agentBuilds } = await setup({
      runtime: { kind: "function", targetRuntime: "javascript" },
      nupkg: {
        ...nupkgEntries(TEMPLATE),
        "content/operate.json":
          '{"contentType":"function","targetRuntime":"javascript"}',
      },
    });
    await runSourceGate(deps, input());
    const before = builds.length;
    await writePackManifest(deps.library, input());
    expect(builds).toHaveLength(before + 1);
    expect(agentBuilds).toEqual([]);
  });

  it("leaves a javascript function without operate.json alone", async () => {
    const { deps, steps } = await setup();
    const handOff = await runSourceGate(deps, input());
    expect(steps).toEqual(["install", "library"]);
    expect(failedGateIds(handOff)).toEqual([]);
  });

  it("stops a javascript function that packs with another runtime", async () => {
    const { deps } = await setup({
      runtime: { kind: "function", targetRuntime: "python" },
    });
    const handOff = await runSourceGate(deps, input());
    expect(ids(handOff.results)).toEqual(["kind"]);
  });
});

describe("the merge build verdict", () => {
  it("names no failed gate when every gate passed", async () => {
    const { deps } = await setup();
    expect(failedGateIds(await runSourceGate(deps, input()))).toEqual([]);
  });

  it("names every gate that did not pass, and no skipped release gate", async () => {
    const { deps } = await setup();
    const handOff = await runSourceGate(deps, input());
    handOff.results.push(
      { id: "attestation", status: "skipped", findings: [] },
      { id: "license-cve", status: "fail", findings: [] },
      { id: "dependency-tree", status: "skipped", findings: [] },
    );
    expect(failedGateIds(handOff)).toEqual(["license-cve", "dependency-tree"]);
  });

  it("takes a real run id, which is longer than a pull request number", () => {
    expect(mergeRunId("43477642936")).toBe(43477642936);
  });

  it.each(["0", "-1", "1.5", "abc", "", "1".repeat(19)])(
    "rejects the run id %j",
    (text) => {
      expect(() => mergeRunId(text)).toThrow("invalid run id");
    },
  );
});
