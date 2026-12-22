import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, expectTypeOf, it } from "vitest";
import { createRegistryClient } from "../scripts/dep-tree-gate.ts";
import type { Run } from "../scripts/exec.ts";
import { gatesPassed, type HandOff } from "../scripts/hand-off.ts";
import type { Kind } from "../scripts/kind.ts";
import { type Library, loadLibrary, type Policy } from "../scripts/library.ts";
import { checkLockfileUrls } from "../scripts/lockfile.ts";
import { KIND_FOLDERS } from "../scripts/node-path.ts";
import { readList, readPairs } from "../scripts/policy-files.ts";
import {
  asSourceRegistration,
  readNodeFiles,
  tierOf,
} from "../scripts/registration.ts";
import {
  loadPolicy,
  previousFunction,
  registrationNames,
} from "../scripts/run-gates.ts";
import { describeLibrary, LIBRARY_DIR } from "./helpers/library-only.ts";
import { zipOf } from "./helpers/nupkg.ts";

const dirs: string[] = [];
afterAll(() =>
  Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))),
);

async function fakeLibrary(skip?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "library-"));
  dirs.push(dir);
  const dist = join(dir, "packages/gates/dist");
  await mkdir(dist, { recursive: true });
  const files: Record<string, string> = {
    "index.js": "export const GATES = [], DEFAULT_POLICY = {}, runGates = 1;",
    "manifest.js": "export const manifestProblem = 3, readPackageJson = 4;",
    "surface.js": "export const surfaceHashOf = () => 'hash';",
    "template.js": "export const loadTemplate = 5, manifestFromPackage = 6;",
  };
  for (const [name, body] of Object.entries(files)) {
    if (name !== skip) await writeFile(join(dist, name), body);
  }
  return dir;
}

const LIBRARY_NAMES = [
  "createFixtureRunner",
  "runGates",
  "GATES",
  "PYTHON_AGENT_GATES",
  "PYTHON_FUNCTION_GATES",
  "parseTomlText",
  "DEFAULT_POLICY",
  "GATE_LIMITS",
  "publisherProblems",
  "nameProblems",
  "manifestProblem",
  "readPackageJson",
  "surfaceHashOf",
  "templateProblems",
  "loadTemplate",
  "manifestFromPackage",
  "buildManifest",
  "runConnectorGates",
  "readLibraryVersion",
  "CONNECTOR_GATE_IDS",
  "loadConnectorTemplate",
  "readConnectorFiles",
  "connectorFacts",
  "buildConnectorManifest",
] as const satisfies readonly (keyof Library)[];

const POLICY_KEYS = [
  "allowedDependencies",
  "trustedUipathScopePublishers",
  "allowedNodeImports",
  "genericHosts",
  "multiTenantHosts",
  "signerWorkflow",
  "signerDigests",
  "reservedNames",
  "osiLicenses",
  "installScriptExempt",
  "pythonAllowedDependencies",
  "pythonAllowedStdlib",
  "pythonBannedApis",
  "pythonImportAliases",
] as const satisfies readonly (keyof Policy)[];

describe("loadLibrary", () => {
  it("merges the exports of the four built modules", async () => {
    const library = await loadLibrary(await fakeLibrary());
    expect(Object.keys(library)).toHaveLength(8);
    expect(library.surfaceHashOf({}, {})).toBe("hash");
  });

  it("lists every member of the Library and Policy types", () => {
    expectTypeOf<
      Exclude<keyof Library, (typeof LIBRARY_NAMES)[number]>
    >().toEqualTypeOf<never>();
    // acceptedAdvisories is optional, so the library defaults leave it out.
    expectTypeOf<
      Exclude<keyof Policy, (typeof POLICY_KEYS)[number] | "acceptedAdvisories">
    >().toEqualTypeOf<never>();
  });
});

const NODE_MANIFEST = {
  nodeType: "uipath-extensions.function.acme.node",
  version: "1.0.0",
  repository: "https://github.com/acme/node",
  license: "MIT",
  maestro: { min: "1" },
  display: {
    label: "Node",
    description: "A node.",
    icon: "assets/icon.png",
  },
  tags: [],
  operations: [],
  credential: { inputs: [] },
  egress: [],
};

const INDEX_GATES = [
  "identity-match",
  "release",
  "attestation",
  "package-id",
  "dependency-tree",
  "license-cve",
];
const ok = (value: unknown) => ({
  code: 0,
  stdout: JSON.stringify(value),
  stderr: "",
});

describeLibrary("the real gate library", () => {
  const load = () => loadLibrary(LIBRARY_DIR as string);

  it("exports the surface this repo relies on", async () => {
    const library = await load();
    expect(library.GATES.map((g) => g.id)).toEqual(
      expect.arrayContaining([...INDEX_GATES, "template-match"]),
    );
    expect(library.PYTHON_FUNCTION_GATES?.map((g) => g.id)).toEqual([
      "python-source-scan",
      "version-match",
      "uv-lockfile",
      "pack-options",
      "pypi-dependency-tree",
      "contract",
      "fixtures",
      "python-function-shape",
      "entry-points-match",
      "package-contents",
      "template-match",
      "package-id",
      "identity-match",
      "schema-diff",
      "release",
      "attestation",
      "license-cve",
      "license-file",
    ]);
    for (const name of [
      "runGates",
      "manifestProblem",
      "readPackageJson",
      "surfaceHashOf",
      "templateProblems",
      "loadTemplate",
      "manifestFromPackage",
    ] as const) {
      expect(typeof library[name]).toBe("function");
    }
    expect(Object.keys(library.DEFAULT_POLICY)).toEqual(
      expect.arrayContaining(["allowedDependencies", "reservedNames"]),
    );
  });

  it("exports every name of the Library type from the root of the built library", async () => {
    const root = await import(
      pathToFileURL(join(LIBRARY_DIR as string, "packages/gates/dist/index.js"))
        .href
    );
    expect(LIBRARY_NAMES.filter((name) => !(name in root))).toEqual([]);
  });

  it("holds the same keys in the default policy as the Policy type", async () => {
    const library = await load();
    expect(Object.keys(library.DEFAULT_POLICY).sort()).toEqual(
      [...POLICY_KEYS].sort(),
    );
  });

  async function indexRun(
    library: Awaited<ReturnType<typeof load>>,
    extra: Record<string, unknown>,
    gates: string[] = INDEX_GATES,
  ) {
    const rootDir = await mkdtemp(join(tmpdir(), "contract-"));
    dirs.push(rootDir);
    const nupkgPath = join(rootDir, "n.nupkg");
    const lockfile = {
      packages: {
        "": {},
        "node_modules/a": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
          integrity: "sha512-x",
        },
      },
    };
    await writeFile(nupkgPath, "bytes");
    await writeFile(
      join(rootDir, "package-lock.json"),
      JSON.stringify(lockfile),
    );
    const routes: Record<string, unknown> = {
      "repos/acme/node": { id: 1, owner: { id: 2, login: "acme" } },
      "repos/acme/node/immutable-releases": { enabled: true },
      "repos/acme/node/releases/tags/v1.0.0": {
        tag_name: "v1.0.0",
        immutable: true,
        assets: [],
      },
    };
    const calls: string[] = [];
    const run: Run = async (_command, argv) => {
      calls.push(argv.join(" "));
      const route = routes[argv.at(-1) ?? ""];
      if (route) return ok(route);
      if (argv[0] === "audit") return ok({ vulnerabilities: {} });
      return { code: 1, stdout: "", stderr: "denied" };
    };
    const getJson = async () => ({
      dist: { integrity: "sha512-x" },
      license: "MIT",
    });
    const report = await library.runGates(
      {
        rootDir,
        manifest: NODE_MANIFEST,
        lockfile,
        nupkgPath,
        packageJson: { name: "uipath-extensions.acme.node" },
        registry: createRegistryClient(run, getJson),
        scanner: {
          kind: "license-scan",
          scan: async () => ({
            licenses: [{ name: "a", version: "1.0.0", license: "MIT" }],
            vulnerabilities: [],
          }),
        },
        index: {
          kind: "index",
          registration: async () => undefined,
          existingNames: async () => [],
        },
        policy: library.DEFAULT_POLICY,
        ...extra,
      },
      library.GATES.filter((g) => gates.includes(g.id)),
    );
    const status = (id: string) =>
      report.results.find((r) => r.id === id)?.status;
    return { report, calls, status };
  }

  it("reports both a changed surface and a new npm package in source mode", async () => {
    const library = await load();
    const previous = {
      ...NODE_MANIFEST,
      operations: [{ name: "run", input: {}, output: {} }],
    };
    const { report } = await indexRun(
      library,
      {
        mode: "source",
        lastApproved: {
          version: "0.9.0",
          surfaceHash: library.surfaceHashOf(previous, {}),
          lockfile: { packages: {} },
        },
      },
      ["schema-diff", "dependency-tree"],
    );
    const messages = report.results.flatMap((r) =>
      r.findings.map((f) => f.message),
    );
    expect(messages).toContain("new package a since 0.9.0");
    expect(messages).toContainEqual(
      expect.stringContaining("surface changed since 0.9.0"),
    );
  });

  it("recovers an approved Python surface from the committed entry point and dependencies", async () => {
    const library = await load();
    const root = await mkdtemp(join(tmpdir(), "python-base-"));
    dirs.push(root);
    const dir = join(root, "nodes/acme/functions/python-echo");
    await cp("tests/fixtures/source/python-echo", dir, { recursive: true });
    const path = join(dir, "registration.yaml");
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace(
        "approved: []",
        "approved: [{ version: 0.1.0, status: listed }]",
      ),
    );
    const input = { root, node: "acme/python-echo", version: "0.2.0" };
    const files = await readNodeFiles(root);
    const entry = JSON.parse(
      await readFile(join(dir, "entry-points.json"), "utf8"),
    ).entryPoints[0];
    const manifest = library.buildManifest(
      await library.loadTemplate(dir),
      entry,
      "0.1.0",
    );
    expect(await previousFunction(library, input, files, true)).toEqual({
      version: "0.1.0",
      surfaceHash: library.surfaceHashOf(manifest, [["uipath", ""]]),
    });
    await rm(join(dir, "entry-points.json"));
    expect(await previousFunction(library, input, files, true)).toEqual({
      version: "0.1.0",
      problem: expect.stringContaining(
        "The surface hash of approved version 0.1.0 could not be recovered: entry-points.json",
      ),
    });
  });

  it("skips the release gates in source mode and lets the hand-off pass", async () => {
    const library = await load();
    const { report, calls } = await indexRun(library, {
      mode: "source",
      sourceFolder: "acme/node",
    });
    expect(
      Object.fromEntries(report.results.map((r) => [r.id, r.status])),
    ).toEqual({
      "package-id": "pass",
      "identity-match": "skipped",
      "dependency-tree": "review",
      release: "skipped",
      attestation: "skipped",
      "license-cve": "pass",
    });
    expect(
      report.results
        .flatMap((r) => r.findings)
        .filter((f) => f.message.startsWith("gate threw")),
    ).toEqual([]);
    expect(calls.some((c) => c.startsWith("attestation verify"))).toBe(false);
    const handOff: HandOff = {
      pr: 7,
      head_sha: "a".repeat(40),
      node: "acme/node",
      version: NODE_MANIFEST.version,
      asset_sha256: "b".repeat(64),
      source_digest: "c".repeat(40),
      results: report.results,
    };
    expect(gatesPassed(handOff)).toBe(true);
  });

  describe("the manifest built from source", () => {
    const TEMPLATE = {
      schema: 2,
      license: "MIT",
      maestro: { min: "2026.10" },
      display: {
        label: "Data Cleanup",
        description: "Trim and normalize one record.",
        icon: "assets/icon.png",
      },
      tags: ["text"],
      operations: [{ name: "run", description: "Trim one record." }],
      egress: [],
    };
    const ENTRY_POINTS = {
      entryPoints: [
        {
          input: { type: "object", properties: { text: { type: "string" } } },
          output: { type: "object", properties: {} },
        },
      ],
    };

    async function project(template: unknown, entries: Record<string, string>) {
      const dir = await mkdtemp(join(tmpdir(), "template-"));
      dirs.push(dir);
      const source = join(dir, "source");
      await mkdir(source);
      await writeFile(
        join(source, "uipath-extensions.json"),
        JSON.stringify(template),
      );
      const nupkgPath = join(dir, "node.nupkg");
      await writeFile(nupkgPath, zipOf(entries));
      return { dir, source, nupkgPath };
    }
    const packed = {
      "content/package.json": '{"name":"uipath-extensions.acme.data-cleanup"}',
      "content/entry-points.json": JSON.stringify(ENTRY_POINTS),
      "content/uipath-extensions.json": JSON.stringify(TEMPLATE),
    };

    it("loads the template, builds the manifest and passes the manifest check", async () => {
      const library = await load();
      const { source, nupkgPath } = await project(TEMPLATE, packed);
      const manifest = await library.manifestFromPackage(
        await library.loadTemplate(source),
        nupkgPath,
        "1.2.0",
      );
      expect(manifest).toMatchObject({
        version: "1.2.0",
        license: "MIT",
        operations: [{ name: "run", description: "Trim one record." }],
      });
      expect(library.manifestProblem(manifest)).toBeUndefined();
    });

    it("accepts a template whose display.icon names assets/coins.png and builds the manifest with that name", async () => {
      const library = await load();
      const named = {
        ...TEMPLATE,
        display: { ...TEMPLATE.display, icon: "assets/coins.png" },
      };
      const { source, nupkgPath } = await project(named, {
        ...packed,
        "content/uipath-extensions.json": JSON.stringify(named),
      });
      const manifest = await library.manifestFromPackage(
        await library.loadTemplate(source),
        nupkgPath,
        "1.2.0",
      );
      expect(manifest).toMatchObject({
        display: { icon: "assets/coins.png" },
      });
      expect(library.manifestProblem(manifest)).toBeUndefined();
    });

    it.each([
      "assets/nested/coins.png",
      "assets/coins.PNG",
      "assets/coins.jpg",
      "../assets/coins.png",
    ])("rejects a template whose display.icon is %s", async (icon) => {
      const library = await load();
      const { source } = await project(
        { ...TEMPLATE, display: { ...TEMPLATE.display, icon } },
        packed,
      );
      await expect(library.loadTemplate(source)).rejects.toThrow(
        "display.icon",
      );
    });

    it("rejects a template that fails the template check", async () => {
      const library = await load();
      const { source } = await project({ ...TEMPLATE, license: "" }, packed);
      await expect(library.loadTemplate(source)).rejects.toThrow(
        "license must not be empty",
      );
    });

    it("rejects a package that holds no entry points", async () => {
      const library = await load();
      const { source, nupkgPath } = await project(TEMPLATE, {
        "content/package.json": "{}",
      });
      await expect(
        library.manifestFromPackage(
          await library.loadTemplate(source),
          nupkgPath,
          "1.2.0",
        ),
      ).rejects.toThrow("entry-points.json");
    });
  });

  it("N2: lists every dependency that the library allows by default in the committed allow list", async () => {
    const library = await load();
    const allowedDependencies = await readList(
      ".",
      "allowed-dependencies.yaml",
    );

    expect(library.DEFAULT_POLICY.allowedDependencies.length).toBeGreaterThan(
      0,
    );
    expect(allowedDependencies).toEqual(
      expect.arrayContaining(library.DEFAULT_POLICY.allowedDependencies),
    );
  });

  it("rejects the old scope and the retired SDK under the committed allow list", async () => {
    const library = await load();
    const allowedDependencies = await readList(
      ".",
      "allowed-dependencies.yaml",
    );
    const trustedUipathScopePublishers = await readList(
      ".",
      "trusted-uipath-publishers.yaml",
    );
    const [gate] = library.GATES.filter((g) => g.id === "dependency-policy");
    const verdict = async (dependency: string) => {
      const rootDir = await mkdtemp(join(tmpdir(), "dependency-policy-"));
      dirs.push(rootDir);
      await writeFile(
        join(rootDir, "package.json"),
        JSON.stringify({
          name: "uipath-extensions.acme.node",
          dependencies: { [dependency]: "^1.0.0" },
        }),
      );
      return library.runGates(
        {
          rootDir,
          manifest: NODE_MANIFEST,
          policy: {
            ...library.DEFAULT_POLICY,
            allowedDependencies,
            trustedUipathScopePublishers,
          },
        },
        [gate as { id: string }],
      );
    };

    const retired = await verdict("@uipath/uipath-extensions-sdk");
    expect(retired.results[0]?.status).toBe("fail");
    expect(retired.results[0]?.findings.map((f) => f.message)).toContain(
      'dependency "@uipath/uipath-extensions-sdk" needs a trusted @uipath publisher, and "acme" is not one',
    );

    const old = await verdict("@uipath-extensions/sdk");
    expect(old.results[0]?.status).toBe("fail");
    expect(old.results[0]?.findings.map((f) => f.message)).toContain(
      'dependency "@uipath-extensions/sdk" is not on the allow list. ' +
        "The list is policy/allowed-dependencies.yaml in the UiPath/uipath-extensions index repo, " +
        "and DEFAULT_POLICY in the gates package holds the copy that local validate checks. " +
        "To request a package, open a pull request against the index repo that adds it to that file",
    );

    const other = await verdict("@uipath/other-package");
    expect(other.results[0]?.status).toBe("fail");
    expect(other.results[0]?.findings.map((f) => f.message)).toContain(
      'dependency "@uipath/other-package" needs a trusted @uipath publisher, and "acme" is not one',
    );
  });
});

interface PublisherCase {
  name: string;
  node: { id: string; kind: Kind; package?: string };
  facts: {
    reserved?: string[];
    existingIds?: string[];
    allowedLookalikes?: string[][];
    sharedConnector?: "present" | "absent" | "wrong-kind" | "unknown";
    sharedKind?: Kind;
    index?: string;
  };
  status: "pass" | "fail" | "skipped";
  messages: string[];
}

const casesOf = async <T>(file: string): Promise<T[]> =>
  JSON.parse(
    await readFile(
      join(LIBRARY_DIR as string, "packages/gates/fixtures/rules", file),
      "utf8",
    ),
  ).cases;

describeLibrary("the rules that the index shares with the SDK", () => {
  const load = () => loadLibrary(LIBRARY_DIR as string);
  const INDEX = "UiPath/uipath-extensions";

  const registrationOf = (id: string, name?: string) =>
    `id: ${id}\npackage: ${name ?? `uipath-extensions.${id.replace("/", ".")}`}\napproved: []\n`;

  async function writeFiles(dir: string, files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }
  }

  const SHARED_FILES = {
    function: "package.json",
    agent: "pyproject.toml",
    connector: "app/element/element.json",
  };

  async function indexVerdict({ node, facts }: PublisherCase) {
    const dir = await mkdtemp(join(tmpdir(), "publisher-rules-"));
    dirs.push(dir);
    const files: Record<string, string> = {
      "work/source/registration.yaml": registrationOf(node.id, node.package),
      "root/policy/allowed-lookalikes.yaml": JSON.stringify(
        facts.allowedLookalikes ?? [],
      ),
    };
    const folderOf = (id: string, kind: Kind) =>
      `root/nodes/${id.replace("/", `/${KIND_FOLDERS[kind]}/`)}`;
    const { sharedConnector, sharedKind } = facts;
    const shared =
      sharedConnector === "present" || sharedConnector === "wrong-kind"
        ? `uipath/${node.id.split("/")[1]}`
        : undefined;
    for (const id of facts.existingIds ?? []) {
      if (id === shared) continue;
      files[`${folderOf(id, "function")}/registration.yaml`] =
        registrationOf(id);
    }
    if (shared !== undefined) {
      const held = sharedConnector === "present" ? "connector" : sharedKind;
      const folder = folderOf(shared, held ?? "connector");
      files[`${folder}/registration.yaml`] = registrationOf(shared);
      if (held) files[`${folder}/${SHARED_FILES[held]}`] = "{}";
    }
    await writeFiles(dir, files);
    const library = await load();
    const root = join(dir, "root");
    const { result } = await registrationNames(
      library,
      { repo: INDEX, node: node.id, root, workDir: join(dir, "work") },
      node.kind,
      await readNodeFiles(root),
      { ...library.DEFAULT_POLICY, reservedNames: facts.reserved ?? [] },
    );
    return result;
  }

  it("gives the verdict of every row of the library's publisher table", async () => {
    const rows = (await casesOf<PublisherCase>("publisher-rules.json")).filter(
      // "skipped" is the SDK's answer when it cannot read the index. The gate always reads it.
      (row) => row.status !== "skipped",
    );
    expect(rows.length).toBeGreaterThan(20);
    for (const row of rows) {
      const result = await indexVerdict(row);
      expect(
        {
          status: result.status,
          messages: result.findings.map((f) => f.message),
        },
        row.name,
      ).toEqual({
        status: row.status,
        messages: row.messages.map((message) =>
          row.facts.index ? message : message.replace("the index", INDEX),
        ),
      });
    }
  });

  it("passes the name rules for every registered id", async () => {
    const library = await load();
    const registrations = [...(await readNodeFiles(".")).values()].map(
      asSourceRegistration,
    );
    expect(registrations.length).toBeGreaterThan(0);
    const reserved = await readList(".", "reserved-names.yaml");
    const allowedLookalikes = await readPairs(".", "allowed-lookalikes.yaml");
    const existingIds = registrations.map(({ id }) => id);
    const problems = registrations.flatMap((registration) => {
      const tier = tierOf(registration, "folder");
      if (!tier) return [`${registration.id} has no tier`];
      const { id, package: name } = registration;
      return library
        .nameProblems(
          { id, package: name, tier, layout: "folder" },
          { existingIds, reserved, allowedLookalikes },
        )
        .map((problem) => `${id}: ${problem}`);
    });
    expect(problems).toEqual([]);
  });

  it.each([
    ["acme/maestro-tools", false],
    ["orchestrator/jobs", false],
    ["acme/autopilot", false],
    ["acme/ui-path-helper", false],
    // Two edits from maestro: refused by choice, since the rule cannot tell a product name from a common word.
    ["acme/metro", false],
    ["acme/master-data", true],
    ["acme/autopay", true],
  ])(
    "applies the committed reserved names to the community id %s",
    async (id, allowed) => {
      const library = await load();
      const reserved = await readList(".", "reserved-names.yaml");
      const problems = library.nameProblems(
        {
          id,
          package: `uipath-extensions.${id.replace("/", ".")}`,
          tier: "community",
          layout: "folder",
        },
        { existingIds: [], reserved, allowedLookalikes: [] },
      );
      expect(problems.length === 0, problems.join("; ")).toBe(allowed);
    },
  );

  it("keeps the committed lockfile table equal to the library's, and agrees with its lockfile gate", async () => {
    type Row = { name: string; path: string; entry: object; ok: boolean };
    const rows = await casesOf<Row>("lockfile-resolved.json");
    expect(
      JSON.parse(
        await readFile("tests/fixtures/lockfile/resolved.json", "utf8"),
      ).cases,
    ).toEqual(rows);

    const library = await load();
    const gates = library.GATES.filter(({ id }) => id === "lockfile");
    for (const { name, path, entry, ok } of rows) {
      const rootDir = await mkdtemp(join(tmpdir(), "lockfile-"));
      dirs.push(rootDir);
      const lockfile = { packages: { "": {}, [path]: entry } };
      await writeFiles(rootDir, {
        "package.json": '{"name":"uipath-extensions.acme.node"}',
        "package-lock.json": JSON.stringify(lockfile),
      });
      const report = await library.runGates({ rootDir }, gates);
      expect(report.results[0]?.status, name).toBe(ok ? "pass" : "fail");
      expect(checkLockfileUrls(lockfile).length === 0, name).toBe(ok);
    }
  });

  async function importResult(allowedNodeImports: string[], source: string) {
    const library = await load();
    const rootDir = await mkdtemp(join(tmpdir(), "import-source-"));
    dirs.push(rootDir);
    await writeFiles(rootDir, {
      "package.json": '{"name":"uipath-extensions.acme.node"}',
      "functions/node.ts": source,
    });
    const report = await library.runGates(
      {
        rootDir,
        policy: {
          ...(await loadPolicy(".", library)),
          allowedNodeImports,
        },
      },
      library.GATES.filter(({ id }) => id === "import-source"),
    );
    return report.results[0];
  }

  it("allows every import of the committed node import list", async () => {
    const allowed = await readList(".", "allowed-node-imports.yaml");
    const source = allowed.map((name) => `import "${name}";`).join("\n");
    expect((await importResult(allowed, source))?.findings).toEqual([]);
  });

  it.each(["node:vm", "node:zlib"])(
    "refuses a node import list that holds %s",
    async (denied) => {
      const allowed = await readList(".", "allowed-node-imports.yaml");
      const result = await importResult([...allowed, denied], "export {};\n");
      expect(result?.status).toBe("fail");
      const [message] = result?.findings.map((f) => f.message) ?? [];
      expect(message).toContain(`"${denied}" cannot be allowed by policy`);
      expect(message).toContain(`Allowed node imports: ${allowed.join(", ")}`);
      expect(message).toContain("policy/allowed-node-imports.yaml");
    },
  );
});
