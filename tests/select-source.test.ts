import { describe, expect, it } from "vitest";
import type { GhApi } from "../scripts/gh-api.ts";
import { SOURCE_LIMITS } from "../scripts/patterns.ts";
import { asSourceRegistration } from "../scripts/registration.ts";
import {
  type ChangedFile,
  classifyFiles,
  connectorIdProblem,
  connectorVersionProblem,
  outputsOf,
  type SelectInput,
  selectPullRequest,
} from "../scripts/select.ts";
import {
  BASE,
  fakeApi,
  HEAD,
  historyOf,
  noHistory,
  OPEN_PULLS,
  REPO,
} from "./fake-api.ts";
import { PUBLISHER_FILE } from "./helpers/publisher.ts";

const FOLDER = "nodes/acme/functions/data-cleanup";
const AGENT_FOLDER = "nodes/acme/agents/data-cleanup";
const FLAT = "nodes/acme/data-cleanup.yaml";
const TREE_SHA = "e".repeat(40);
const KIND_SHA = "d".repeat(40);
const MIB = 1024 * 1024;
const input: SelectInput = {
  repo: REPO,
  defaultBranch: "main",
  baseSha: BASE,
  headSha: HEAD,
};

const file = (filename: string, status = "added"): ChangedFile => ({
  filename,
  status,
});
const renamed = (filename: string, previous: string): ChangedFile => ({
  filename,
  status: "renamed",
  previous_filename: previous,
});

interface Blob {
  path: string;
  mode: string;
  type: string;
  size?: number;
}
const blob = (path: string, size = 100, mode = "100644"): Blob => ({
  path,
  mode,
  type: "blob",
  size,
});
const tree = (path: string): Blob => ({ path, mode: "040000", type: "tree" });
const GOOD_TREE: Blob[] = [
  blob("registration.yaml"),
  blob("package.json"),
  blob("README.md"),
  tree("functions"),
  blob("functions/node.ts"),
  blob("functions/_maestro/connection.ts"),
  tree("fixtures"),
  blob("fixtures/ok.json"),
];

const CONNECTOR_TREE: Blob[] = [
  blob("registration.yaml"),
  blob("uipath-extensions.json"),
  tree("app"),
  tree("app/element"),
  blob("app/element/element.json"),
  blob("app/element/element-metadata.json"),
  tree("app/element/v4"),
  blob("app/element/v4/activities.json"),
];
const CONNECTOR_FOLDER = "nodes/uipath/connectors/datacleanup";
const FORK_FOLDER = "nodes/acme/connectors/datacleanup";
const connectorFiles = (folder = CONNECTOR_FOLDER) => [
  file(`${folder}/registration.yaml`),
  file(`${folder}/app/element/element.json`),
];
const idOf = (folder: string): string => {
  const [, publisher = "", , name = ""] = folder.split("/");
  return `${publisher}/${name}`;
};
const metadataJson = (latestVersion: unknown = "0.1.0"): string =>
  JSON.stringify({ key: "custom-community-datacleanup", latestVersion });
const asNode = (text: string, id: string): string =>
  text
    .replace("id: acme/data-cleanup", `id: ${id}`)
    .replace(
      "package: uipath-extensions.acme.data-cleanup",
      `package: uipath-extensions.${id.replace("/", ".")}`,
    );

const entry = (version: string, status = "listed"): string =>
  [
    `  - version: ${version}`,
    `    status: ${status}`,
    `    status_reason: ${status === "listed" ? "null" : "Replaced."}`,
    "    status_date: 2026-12-02",
  ].join("\n");
const bareRegistration = (...versions: string[]): string =>
  [
    "id: acme/data-cleanup",
    "package: uipath-extensions.acme.data-cleanup",
    "security_contact: security@acme.example",
    "deprecated: null",
    versions.length === 0 ? "approved: []" : "approved:",
    ...versions.map((version) => entry(version)),
  ].join("\n");
const folderRegistration = (...versions: string[]): string =>
  withMaintainers(bareRegistration(...versions), AUTHOR);
const HEADER = [
  "id: acme/data-cleanup",
  "package: uipath-extensions.acme.data-cleanup",
  "security_contact: security@acme.example",
  "deprecated: null",
];
const legacyEntry = (version: string): string =>
  [
    entry(version),
    `    sha256: ${"a".repeat(64)}`,
    `    source_digest: ${"b".repeat(40)}`,
    "    review: https://github.com/UiPath/uipath-extensions/pull/42",
  ].join("\n");
const flatRegistration = (tier = "uipath"): string =>
  [
    ...HEADER,
    "repo: acme/maestro-extensions-data-cleanup",
    `tier: ${tier}`,
    "approved:",
    legacyEntry("0.1.0"),
  ].join("\n");
const migrated = (...added: string[]): string =>
  [
    ...HEADER,
    "approved:",
    legacyEntry("0.1.0"),
    ...added.map((version) => entry(version)),
  ].join("\n");
const packageJson = (version: unknown = "0.1.0"): string =>
  JSON.stringify({ name: "data-cleanup", version });

const AUTHOR = { login: "acme-dev", id: 501 };
const withMaintainers = (
  text: string,
  ...maintainers: { login: string; id: number }[]
): string =>
  text
    .replace(/maintainers:\n(?: {2}- login: .*\n {4}id: \d+\n)+/, "")
    .replace(
      "deprecated: null\n",
      [
        "deprecated: null",
        "maintainers:",
        ...maintainers.map(
          ({ login, id }) => `  - login: ${login}\n    id: ${id}`,
        ),
        "",
      ].join("\n"),
    );

interface Setup {
  files?: ChangedFile[];
  tree?: Blob[];
  truncated?: boolean;
  listing?: { name: string; type: string; sha: string }[] | null;
  headTop?: { name: string; type: string; sha: string }[];
  head?: string | undefined;
  pkg?: string | undefined;
  metadata?: string;
  py?: string;
  base?: string | undefined;
  flatBase?: string | undefined;
  body?: string;
  user?: { login: string; id: number };
  role?: keyof typeof BASE_PERMISSION;
  folder?: string;
  get?: Record<string, unknown>;
  absent?: string[];
  raw?: Record<string, string>;
}

const BASE_PERMISSION = {
  admin: "admin",
  maintain: "write",
  write: "write",
  triage: "read",
  read: "read",
} as const;

function setup(options: Setup = {}) {
  const pr = {
    number: 7,
    state: "open",
    body: options.body ?? "",
    user: options.user ?? AUTHOR,
    head: { sha: HEAD },
    base: { ref: "main", repo: { full_name: REPO } },
  };
  const folder = options.folder ?? FOLDER;
  const [, publisher = "", kind = "", name = ""] = folder.split("/");
  const at = (path: string, ref: string) =>
    `repos/${REPO}/contents/${folder}/${path}?ref=${ref}`;
  const kindFolder = { name: kind, type: "dir", sha: KIND_SHA };
  const raw: Record<string, string> = {
    [`repos/${REPO}/contents/nodes/${publisher}/${kind}/other/registration.yaml?ref=${BASE}`]:
      withMaintainers(
        asNode(bareRegistration("0.1.0"), `${publisher}/other`),
        options.user ?? AUTHOR,
      ),
    ...options.raw,
  };
  const head = "head" in options ? options.head : folderRegistration("0.1.0");
  if (head !== undefined) raw[at("registration.yaml", HEAD)] = head;
  const pkg = "pkg" in options ? options.pkg : packageJson();
  if (pkg !== undefined) raw[at("package.json", HEAD)] = pkg;
  if (options.metadata !== undefined) {
    raw[at("app/element/element-metadata.json", HEAD)] = options.metadata;
  }
  if (options.py !== undefined) raw[at("pyproject.toml", HEAD)] = options.py;
  if (options.base !== undefined) {
    raw[at("registration.yaml", BASE)] = options.base;
  }
  if (options.flatBase !== undefined) {
    raw[`repos/${REPO}/contents/${FLAT}?ref=${BASE}`] = options.flatBase;
  }
  const get: Record<string, unknown> = {
    [`repos/${REPO}/contents/nodes/${publisher}?ref=${BASE}`]: [kindFolder],
    [`repos/${REPO}/contents/nodes/${publisher}/${kind}?ref=${BASE}`]: [
      { name: "other", type: "dir", sha: TREE_SHA },
    ],
    ...noHistory(`${publisher}/${name}`),
    ...options.get,
    [`repos/${REPO}/git/trees/${TREE_SHA}?recursive=1`]: {
      tree: options.tree ?? GOOD_TREE,
      truncated: options.truncated ?? false,
    },
  };
  if (options.role !== undefined) {
    get[
      `repos/${REPO}/collaborators/${(options.user ?? AUTHOR).login}/permission`
    ] = { permission: BASE_PERMISSION[options.role], role_name: options.role };
  }
  if (options.listing !== null) {
    get[`repos/${REPO}/contents/nodes/${publisher}?ref=${HEAD}`] = [
      kindFolder,
      ...(options.headTop ?? []),
    ];
    get[`repos/${REPO}/contents/nodes/${publisher}/${kind}?ref=${HEAD}`] =
      options.listing ?? [{ name, type: "dir", sha: TREE_SHA }];
  }
  for (const path of options.absent ?? []) delete get[path];
  const files = options.files ?? [
    file(`${folder}/registration.yaml`),
    file(`${folder}/package.json`),
    file(`${folder}/functions/node.ts`),
  ];
  get[`repos/${REPO}/pulls/7`] = {
    changed_files: files.length,
    head: { sha: HEAD },
    base: { ref: "main" },
  };
  return fakeApi({
    getAll: {
      [OPEN_PULLS]: [pr],
      [`repos/${REPO}/pulls/7/files?per_page=100`]: files,
    },
    get,
    raw,
  }).api;
}

const reasonOf = async (options: Setup): Promise<string> => {
  const selection = await selectPullRequest(setup(options), input);
  if (selection.kind !== "invalid") {
    throw new Error(`expected invalid, got ${selection.kind}`);
  }
  return selection.reason;
};

describe("selecting an agent folder", () => {
  const agent = (version: string, extra = ""): Setup => ({
    folder: AGENT_FOLDER,
    tree: [
      ...GOOD_TREE.filter((e) => e.path !== "package.json"),
      blob("pyproject.toml"),
    ],
    pkg: undefined,
    py: `[project]\nname = "x"\n${version}\n${extra}`,
  });

  it("rejects a surface hash that the function gate cannot verify", async () => {
    expect(
      await reasonOf({
        ...agent('version = "0.1.0"'),
        head: `${bareRegistration("0.1.0")}\n    surface_hash: ${"a".repeat(64)}`,
      }),
    ).toContain("Only a function can record surface_hash");
  });

  it("reads the version from pyproject.toml", async () => {
    const selection = await selectPullRequest(
      setup(agent('version = "0.1.0"')),
      input,
    );
    expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
  });

  it.each([
    ["a two-part version", 'version = "1.0"'],
    ["a pre-release suffix", 'version = "1.0.0rc1"'],
    ["a semver pre-release", 'version = "1.0.0-rc.1"'],
    ["a semver build suffix", 'version = "1.0.0+b1"'],
  ])("rejects %s", async (_name, line) => {
    expect(await reasonOf(agent(line))).toBe(
      "pyproject.toml needs a semver version",
    );
  });

  it.each([
    ["a single-quoted version", "version = '0.1.0'", ""],
    ["a multi-line string elsewhere", 'version = "0.1.0"', 'note = """a"""\n'],
  ])("reads the version from %s", async (_name, line, extra) => {
    expect(
      await selectPullRequest(setup(agent(line, extra)), input),
    ).toMatchObject({ kind: "source", version: "0.1.0" });
  });

  it.each([
    ["a dynamic version", 'dynamic = ["version"]', ""],
    ["a repeated version key", 'version = "1.2.3"\nversion = "1.2.3"', ""],
    ["a repeated project table", 'version = "1.2.3"', "[tool.a]\n[project]\n"],
    ["a version that is not a string", "version = 123", ""],
    ["text that is not TOML", 'version = "1.2.3', ""],
  ])("says what the version needs for %s", async (_name, line, extra) => {
    expect(await reasonOf(agent(line, extra))).toBe(
      'pyproject.toml needs valid TOML with a [project] table that holds a version = "x.y.z" string',
    );
  });

  it("names pyproject.toml in the change-the-version hint", async () => {
    const base = folderRegistration("0.1.0");
    const reason = await reasonOf({
      ...agent('version = "0.1.0"'),
      files: [
        file(`${AGENT_FOLDER}/registration.yaml`),
        file(`${AGENT_FOLDER}/functions/node.ts`),
      ],
      base,
      head: base,
    });
    expect(reason).toContain("Change the version in pyproject.toml");
  });

  it("names pyproject.toml when the version has no approved entry", async () => {
    expect(await reasonOf(agent('version = "0.3.0"'))).toContain(
      "the version in pyproject.toml",
    );
  });

  it("names pyproject.toml when the file is too large", async () => {
    const big = agent('version = "0.1.0"');
    big.tree = big.tree?.map((e) =>
      e.path === "pyproject.toml" ? blob(e.path, 64 * 1024 + 1) : e,
    );
    expect(await reasonOf(big)).toBe(
      "pyproject.toml is missing or larger than 64 KiB",
    );
  });
});

describe("classifyFiles for a source folder", () => {
  const source = { kind: "source", node: "acme/data-cleanup", folder: FOLDER };

  it("accepts a pull request that touches only the folder", () => {
    expect(
      classifyFiles([
        file(`${FOLDER}/registration.yaml`),
        file(`${FOLDER}/functions/node.ts`, "modified"),
        file(`${FOLDER}/tests/node.test.ts`, "removed"),
        file(`${FOLDER}/assets/icon.png`),
        file(`${FOLDER}/fixtures/ok.json`),
      ]),
    ).toEqual(source);
  });

  it("accepts an icon with any allowed name", () => {
    expect(
      classifyFiles([
        file(`${FOLDER}/registration.yaml`),
        file(`${FOLDER}/assets/coins.png`),
      ]),
    ).toEqual(source);
  });

  it.each([
    `${FOLDER}/assets/nested/coins.png`,
    `${FOLDER}/assets/coins.PNG`,
    `${FOLDER}/assets/coins.jpg`,
  ])("rejects the icon path %s", (path) => {
    expect(
      classifyFiles([file(`${FOLDER}/registration.yaml`), file(path)]),
    ).toMatchObject({
      kind: "invalid",
      reason: expect.stringContaining("is not on the source file allow list"),
    });
  });

  it("accepts the flat file removed in the same pull request", () => {
    expect(
      classifyFiles([
        file(`${FOLDER}/registration.yaml`),
        file(FLAT, "removed"),
      ]),
    ).toEqual(source);
  });

  it("accepts the flat file renamed into the folder", () => {
    expect(
      classifyFiles([renamed(`${FOLDER}/registration.yaml`, FLAT)]),
    ).toEqual(source);
  });

  it.each([
    [
      "a file outside the folder",
      [file(`${FOLDER}/registration.yaml`), file("README.md")],
      `touches only ${FOLDER}/, found README.md`,
    ],
    [
      "a workflow",
      [file(`${FOLDER}/registration.yaml`), file(".github/workflows/ci.yml")],
      `touches only ${FOLDER}/, found .github/workflows/ci.yml`,
    ],
    [
      "a second node folder",
      [
        file(`${FOLDER}/registration.yaml`),
        file("nodes/acme/functions/other/registration.yaml"),
      ],
      "must change exactly one folder",
    ],
    [
      "a sibling flat file of another node",
      [file(`${FOLDER}/registration.yaml`), file("nodes/acme/other.yaml")],
      `touches only ${FOLDER}/, found nodes/acme/other.yaml`,
    ],
    [
      "the flat file edited next to the folder",
      [file(`${FOLDER}/registration.yaml`), file(FLAT, "modified")],
      "never both",
    ],
    [
      "the flat file added next to the folder",
      [file(`${FOLDER}/registration.yaml`), file(FLAT)],
      "never both",
    ],
    [
      "a rename out of the folder",
      [renamed("docs/x.md", `${FOLDER}/functions/node.ts`)],
      `touches only ${FOLDER}/, found docs/x.md`,
    ],
    [
      "a rename from another node folder",
      [
        renamed(
          `${FOLDER}/functions/node.ts`,
          "nodes/acme/functions/other/functions/node.ts",
        ),
      ],
      "must change exactly one folder",
    ],
    [
      "a status the model does not use",
      [file(`${FOLDER}/functions/node.ts`, "changed")],
      'has the change status "changed"',
    ],
    [
      "a traversal out of the folder",
      [file(`${FOLDER}/../../.github/workflows/gate.yml`)],
      "is not on the source file allow list",
    ],
    [
      "an extra workflow",
      [file(`${FOLDER}/.github/workflows/ci.yml`)],
      "a node folder cannot carry workflows",
    ],
    ["an .npmrc", [file(`${FOLDER}/.npmrc`)], "a node may not ship an .npmrc"],
    [
      "a .gitignore",
      [file(`${FOLDER}/.gitignore`)],
      "a node folder cannot carry ignore rules",
    ],
    [
      "a file outside the allow list",
      [file(`${FOLDER}/scripts/run.sh`)],
      "is not on the source file allow list",
    ],
    [
      "too many files",
      Array.from({ length: SOURCE_LIMITS.files * 2 + 1 }, (_, i) =>
        file(`${FOLDER}/functions/f${i}.ts`),
      ),
      `changes ${SOURCE_LIMITS.files * 2} files at most`,
    ],
  ])("rejects %s", (_name, files, reason) => {
    expect(classifyFiles(files)).toMatchObject({
      kind: "invalid",
      reason: expect.stringContaining(reason),
    });
  });

  it("names the reason for the flat file next to the folder", () => {
    expect(
      classifyFiles([
        file(`${FOLDER}/registration.yaml`),
        file(FLAT, "modified"),
      ]),
    ).toEqual({
      kind: "invalid",
      reason: `A node uses ${FLAT} or ${FOLDER}/, never both. Remove or move ${FLAT} in the same pull request`,
    });
  });
});

describe("selectPullRequest for a source folder", () => {
  it("selects a first registration and takes the version from the folder", async () => {
    expect(await selectPullRequest(setup(), input)).toEqual({
      kind: "source",
      pr: 7,
      headSha: HEAD,
      node: "acme/data-cleanup",
      version: "0.1.0",
    });
  });

  it("kind may be set on a first registration", async () => {
    const head = `${folderRegistration("0.1.0")}\nkind: function`;
    expect(await selectPullRequest(setup({ head }), input)).toMatchObject({
      kind: "source",
    });
  });

  it("ignores a version in the pull request body", async () => {
    const selection = await selectPullRequest(
      setup({ body: "Version: 9.9.9\nRelease link: https://example.com" }),
      input,
    );
    expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
  });

  it("selects a later version of a listed node", async () => {
    const selection = await selectPullRequest(
      setup({
        base: folderRegistration("0.1.0"),
        head: folderRegistration("0.1.0", "0.2.0"),
        pkg: packageJson("0.2.0"),
      }),
      input,
    );
    expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
  });

  it("skips the gate for an edit that only yanks the version in the folder", async () => {
    const yanked = folderRegistration("0.1.0").replace(
      "status: listed\n    status_reason: null",
      "status: yanked\n    status_reason: Replaced.",
    );
    const selection = await selectPullRequest(
      setup({
        files: [file(`${FOLDER}/registration.yaml`, "modified")],
        base: folderRegistration("0.1.0"),
        head: yanked,
      }),
      input,
    );
    expect(selection).toEqual({ kind: "none", pr: 7, headSha: HEAD });
  });

  const MOVE_FILES = [
    renamed(`${FOLDER}/registration.yaml`, FLAT),
    file(`${FOLDER}/package.json`),
    file(`${FOLDER}/functions/node.ts`),
  ];

  it("selects a listed flat node that moves into the folder with a version bump", async () => {
    const selection = await selectPullRequest(
      setup({
        files: MOVE_FILES,
        flatBase: flatRegistration("community"),
        head: migrated("0.2.0"),
        pkg: packageJson("0.2.0"),
      }),
      input,
    );
    expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
  });

  it("rejects a flat node that moves into the folder at an approved version", async () => {
    expect(
      await reasonOf({
        files: MOVE_FILES,
        flatBase: flatRegistration(),
        head: migrated(),
      }),
    ).toContain("Version 0.1.0 is already approved");
  });

  it("rejects a uipath flat node that moves into a folder outside nodes/uipath", async () => {
    expect(
      await reasonOf({
        files: MOVE_FILES,
        flatBase: flatRegistration(),
        head: migrated("0.2.0"),
        pkg: packageJson("0.2.0"),
      }),
    ).toContain("tier cannot change");
  });

  it("rejects a move that drops the digests of an approved version", async () => {
    expect(
      await reasonOf({
        files: MOVE_FILES,
        flatBase: flatRegistration(),
        head: folderRegistration("0.1.0", "0.2.0"),
        pkg: packageJson("0.2.0"),
      }),
    ).toContain("0.1.0: sha256 cannot change");
  });

  describe("against the registration at the base commit", () => {
    const EDIT = [file(`${FOLDER}/registration.yaml`, "modified")];
    it("locks the surface hash of an approved version", async () => {
      const base = `${bareRegistration("0.1.0")}\n    surface_hash: ${"a".repeat(64)}`;
      expect(
        await reasonOf({
          files: EDIT,
          base,
          head: bareRegistration("0.1.0"),
          pkg: packageJson(),
        }),
      ).toContain("0.1.0: surface_hash cannot change");
    });
    const yankFirst = (status: string): string =>
      [...HEADER, "approved:", entry("0.1.0", status)].join("\n");
    const reasonForEdit = (base: string, head: string, pkg = "0.1.0") =>
      reasonOf({ files: EDIT, base, head, pkg: packageJson(pkg) });

    it.each([
      ["yanked", "listed"],
      ["blocked", "listed"],
      ["blocked", "yanked"],
    ])("rejects an entry that goes from %s back to %s", async (was, now) => {
      expect(await reasonForEdit(yankFirst(was), yankFirst(now))).toContain(
        `0.1.0: status cannot go from ${was} back to ${now}`,
      );
    });

    it.each([
      ["listed", "yanked"],
      ["listed", "blocked"],
      ["yanked", "blocked"],
    ])(
      "skips the gate for an entry that goes from %s to %s",
      async (was, now) => {
        const selection = await selectPullRequest(
          setup({
            files: EDIT,
            base: yankFirst(was),
            head: yankFirst(now),
          }),
          input,
        );
        expect(selection).toEqual({ kind: "none", pr: 7, headSha: HEAD });
      },
    );

    describe("a status-only edit", () => {
      const twoEntries = (first: string, second: string): string =>
        [
          ...HEADER,
          "approved:",
          entry("0.1.0", first),
          entry("0.2.0", second),
        ].join("\n");
      const selectEdit = (options: Setup) =>
        selectPullRequest(setup({ files: EDIT, ...options }), input);

      it("skips the gate when it moves one of two entries forward", async () => {
        expect(
          await selectEdit({
            base: twoEntries("listed", "listed"),
            head: twoEntries("blocked", "listed"),
          }),
        ).toMatchObject({ kind: "none" });
      });

      it.each([
        ["listed", "yanked", "blocked", "listed"],
        ["yanked", "blocked", "listed", "listed"],
      ])(
        "never skips a move back to listed that sits next to a forward move (%s %s to %s %s)",
        async (a, b, c, d) => {
          expect(
            await reasonOf({
              files: EDIT,
              base: twoEntries(a, b),
              head: twoEntries(c, d),
              pkg: packageJson("0.2.0"),
            }),
          ).toContain("status cannot go from");
        },
      );

      it.each([
        [
          "a changed security contact",
          (text: string) => text.replace("security@acme", "other@acme"),
        ],
        [
          "an added maintainer",
          (text: string) =>
            text.replace(
              "deprecated: null\n",
              "deprecated: null\nmaintainers:\n  - login: acme-dev\n    id: 501\n",
            ),
        ],
      ])("still runs the gate with %s", async (_name, change) => {
        const base = yankFirst("listed");
        expect(
          await selectEdit({ base, head: change(yankFirst("yanked")) }),
        ).toMatchObject({ kind: "source", version: "0.1.0" });
      });

      it("still runs the gate when it also adds a version", async () => {
        expect(
          await selectEdit({
            base: yankFirst("listed"),
            head: [...yankFirst("yanked").split("\n"), entry("0.2.0")].join(
              "\n",
            ),
            pkg: packageJson("0.2.0"),
          }),
        ).toMatchObject({ kind: "source", version: "0.2.0" });
      });

      it("rejects a rewritten reason of an unmoved entry", async () => {
        const base = twoEntries("listed", "yanked");
        expect(
          await reasonOf({
            files: EDIT,
            base,
            head: twoEntries("blocked", "yanked").replace(
              /Replaced\.(?![\s\S]*Replaced\.)/,
              "Another reason.",
            ),
          }),
        ).toBe(
          "0.2.0: status_reason cannot change while the status stays yanked",
        );
      });

      it("still runs the gate when the source changes with the yank", async () => {
        expect(
          await selectEdit({
            files: [...EDIT, file(`${FOLDER}/package.json`, "modified")],
            base: yankFirst("listed"),
            head: [...yankFirst("yanked").split("\n"), entry("0.2.0")].join(
              "\n",
            ),
            pkg: packageJson("0.2.0"),
          }),
        ).toMatchObject({ kind: "source", version: "0.2.0" });
      });

      it("still runs the gate for a flat node that moves into the folder as yanked", async () => {
        const flat = flatRegistration("community");
        expect(
          await selectEdit({
            files: [renamed(`${FOLDER}/registration.yaml`, FLAT)],
            flatBase: flat,
            head: migrated().replace(
              "status: listed\n    status_reason: null",
              "status: yanked\n    status_reason: Replaced.",
            ),
          }),
        ).toMatchObject({ kind: "source" });
      });

      it("still refuses an author who is not a maintainer", async () => {
        const maintained = (text: string) =>
          text.replace(
            "deprecated: null\n",
            "deprecated: null\nmaintainers:\n  - login: acme-lead\n    id: 502\n",
          );
        expect(
          await reasonOf({
            files: EDIT,
            role: "read",
            base: maintained(yankFirst("listed")),
            head: maintained(yankFirst("yanked")),
          }),
        ).toContain("is not in maintainers");
      });
    });

    it("rejects dropping an earlier entry", async () => {
      expect(
        await reasonForEdit(
          folderRegistration("0.1.0", "0.2.0"),
          folderRegistration("0.2.0"),
          "0.2.0",
        ),
      ).toContain("the approved list must keep 0.1.0 at position 1");
    });

    it("rejects reordering the earlier entries", async () => {
      expect(
        await reasonForEdit(
          folderRegistration("0.1.0", "0.2.0"),
          folderRegistration("0.2.0", "0.1.0"),
          "0.2.0",
        ),
      ).toContain("the approved list must keep 0.1.0 at position 1");
    });

    it("rejects a changed digest on an earlier entry", async () => {
      expect(
        await reasonForEdit(
          migrated(),
          migrated().replace("a".repeat(64), "c".repeat(64)),
        ),
      ).toContain("0.1.0: sha256 cannot change");
    });

    it.each([
      [
        "tier",
        "tier: community",
        "tier: uipath",
        "tier must be community for id acme/data-cleanup",
      ],
      ["owner_id", "owner_id: 22", "owner_id: 23", "owner_id cannot change"],
      ["repo_id", "repo_id: 11", "repo_id: 12", "repo_id cannot change"],
      ["repo", "repo: acme/one", "repo: acme/two", "repo cannot change"],
    ])("rejects a changed %s", async (_name, was, now, message) => {
      const plain = folderRegistration("0.1.0");
      expect(
        await reasonForEdit(`${plain}\n${was}`, `${plain}\n${now}`),
      ).toContain(message);
    });

    it.each([
      ["added", "", "kind: function"],
      ["changed", "kind: agent", "kind: function"],
      ["removed", "kind: agent", ""],
    ])("kind is locked once approved: %s", async (_name, was, now) => {
      const plain = folderRegistration("0.1.0");
      expect(
        await reasonForEdit(`${plain}\n${was}`, `${plain}\n${now}`),
      ).toContain("kind cannot change in this pull request");
    });

    it("selects an edit that leaves the identity and the approved list alone", async () => {
      const plain = folderRegistration("0.1.0");
      const selection = await selectPullRequest(
        setup({
          files: EDIT,
          base: plain,
          head: plain.replace("security@acme.example", "new@acme.example"),
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it("rejects a new version added as yanked", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head: [
            ...folderRegistration("0.1.0").split("\n"),
            entry("0.2.0", "yanked"),
          ].join("\n"),
          pkg: packageJson("0.2.0"),
        }),
      ).toContain("0.2.0 is a new entry and must be listed");
    });

    it("rejects a pull request that drops the maintainers list", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head: bareRegistration("0.1.0", "0.2.0"),
          pkg: packageJson("0.2.0"),
        }),
      ).toBe("maintainers cannot be removed in this pull request");
    });

    it.each([
      [
        "a second new version",
        folderRegistration("0.1.0", "0.2.0", "0.3.0"),
        "0.3.0",
        "0.2.0, 0.3.0",
      ],
      [
        "a version the manifest does not name",
        folderRegistration("0.1.0", "0.2.0"),
        "0.1.0",
        "0.2.0",
      ],
    ])("rejects %s", async (_name, head, version, added) => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head,
          pkg: packageJson(version),
          files: [file(`${FOLDER}/registration.yaml`, "modified")],
        }),
      ).toBe(
        `A pull request adds one approved entry, for version ${version} in package.json, and this one adds ${added}`,
      );
    });

    it("rejects a first registration with two versions", async () => {
      expect(
        await reasonOf({
          head: folderRegistration("0.1.0", "0.2.0"),
          pkg: packageJson("0.2.0"),
        }),
      ).toBe(
        "A pull request adds one approved entry, for version 0.2.0 in package.json, and this one adds 0.1.0, 0.2.0",
      );
    });

    it.each([
      ["status_reason", "status_reason: Replaced.", "status_reason: Fixed."],
      ["status_date", "status_date: 2026-12-02", "status_date: 2026-12-03"],
    ])("rejects a changed %s of a blocked entry", async (key, was, now) => {
      const blocked = withMaintainers(yankFirst("blocked"), AUTHOR);
      expect(await reasonForEdit(blocked, blocked.replace(was, now))).toBe(
        `0.1.0: ${key} cannot change while the status stays blocked`,
      );
    });

    it("rejects a first registration added as blocked", async () => {
      expect(
        await reasonOf({
          head: withMaintainers(yankFirst("blocked"), AUTHOR),
        }),
      ).toContain("0.1.0 is a new entry and must be listed");
    });

    it("rejects a build metadata twin of an approved version with a source change", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", "0.1.0+r1"),
          pkg: packageJson("0.1.0+r1"),
        }),
      ).toContain(
        "Version 0.1.0+r1 is already approved as 0.1.0, which differs only in case or build metadata",
      );
    });

    it("rejects a build metadata twin added by a registration-only edit", async () => {
      expect(
        await reasonForEdit(
          folderRegistration("0.1.0"),
          folderRegistration("0.1.0", "0.1.0+r1"),
        ),
      ).toContain("versions differing only in case or build metadata (0.1.0)");
    });

    it("rejects a case twin of an approved version with a source change", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("1.0.0-rc.1"),
          head: folderRegistration("1.0.0-rc.1", "1.0.0-RC.1"),
          pkg: packageJson("1.0.0-RC.1"),
        }),
      ).toContain(
        "Version 1.0.0-RC.1 is already approved as 1.0.0-rc.1, which differs only in case or build metadata",
      );
    });

    it("rejects a case twin added by a registration-only edit", async () => {
      expect(
        await reasonForEdit(
          folderRegistration("0.1.0", "0.1.1-rc.1"),
          folderRegistration("0.1.0", "0.1.1-rc.1", "0.1.1-RC.1"),
        ),
      ).toContain(
        "versions differing only in case or build metadata (0.1.1-rc.1)",
      );
    });

    it("selects a different prerelease of an approved version", async () => {
      const selection = await selectPullRequest(
        setup({
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", "0.1.1-rc.1"),
          pkg: packageJson("0.1.1-rc.1"),
        }),
        input,
      );
      expect(selection).toMatchObject({
        kind: "source",
        version: "0.1.1-rc.1",
      });
    });
  });

  describe("version out of range", () => {
    const HUGE = "9007199254740993.0.0";
    const message = `version "${HUGE}" is out of range`;

    it("rejects a first registration", async () => {
      expect(
        await reasonOf({
          head: folderRegistration(HUGE),
          pkg: packageJson(HUGE),
        }),
      ).toContain(message);
    });

    it("rejects a later version of a listed node", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", HUGE),
          pkg: packageJson(HUGE),
        }),
      ).toContain(message);
    });

    it("rejects an approved entry the manifest does not name", async () => {
      expect(
        await reasonOf({
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", HUGE),
          pkg: packageJson("0.1.0"),
          files: [file(`${FOLDER}/registration.yaml`, "modified")],
        }),
      ).toContain(message);
    });

    it("rejects a manifest version with no approved entry", async () => {
      expect(await reasonOf({ pkg: packageJson(HUGE) })).toBe(message);
    });

    it("rejects the version of a connector", async () => {
      const id = idOf(CONNECTOR_FOLDER);
      expect(
        await reasonOf({
          folder: CONNECTOR_FOLDER,
          tree: CONNECTOR_TREE,
          files: connectorFiles(),
          pkg: undefined,
          head: asNode(folderRegistration(HUGE), id),
          metadata: metadataJson(HUGE),
        }),
      ).toContain(message);
    });

    it("still takes the largest version a number can hold", async () => {
      const largest = "9007199254740991.0.0";
      expect(
        await selectPullRequest(
          setup({
            head: folderRegistration(largest),
            pkg: packageJson(largest),
          }),
          input,
        ),
      ).toMatchObject({ kind: "source", version: largest });
    });
  });

  describe("a registration missing at the base commit", () => {
    const BASE_ROOT = `repos/${REPO}/contents/nodes?ref=${BASE}`;
    const BASE_PUBLISHER = `repos/${REPO}/contents/nodes/acme?ref=${BASE}`;
    const BASE_KIND = `repos/${REPO}/contents/nodes/acme/functions?ref=${BASE}`;
    const entryNamed = (name: string, type = "dir") => ({
      name,
      type,
      sha: TREE_SHA,
    });

    it("selects a node that the parent listing at the base does not hold", async () => {
      const selection = await selectPullRequest(
        setup({ get: { [BASE_KIND]: [entryNamed("other")] } }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it("refuses a node that the base holds outside a kind folder", async () => {
      expect(
        await reasonOf({
          get: {
            [BASE_PUBLISHER]: [
              entryNamed("functions"),
              entryNamed("data-cleanup"),
            ],
          },
        }),
      ).toBe(
        "acme/data-cleanup is at nodes/acme/data-cleanup on main. Change it there, because a pull request cannot give a node a second folder",
      );
    });

    it("selects the first node of a publisher that is new at the base", async () => {
      const api = setup({
        absent: [BASE_PUBLISHER],
        get: { [BASE_ROOT]: [entryNamed("uipath")] },
      });
      const selection = await selectPullRequest(api, input);
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it.each([
      ["a folder", BASE_KIND, entryNamed("data-cleanup")],
      ["a flat file", BASE_PUBLISHER, entryNamed("data-cleanup.yaml", "file")],
    ])(
      "fails the job when the base lists %s that cannot be read",
      async (_name, listing, listed) => {
        await expect(
          selectPullRequest(setup({ get: { [listing]: [listed] } }), input),
        ).rejects.toThrow("cannot be called new");
      },
    );

    it.each([
      ["a folder", entryNamed("acme")],
      ["a file", entryNamed("acme", "file")],
    ])(
      "fails the job when the root lists the publisher as %s but its own listing cannot be read",
      async (_name, listed) => {
        const api = setup({
          absent: [BASE_PUBLISHER],
          get: { [BASE_ROOT]: [entryNamed("uipath"), listed] },
        });
        await expect(selectPullRequest(api, input)).rejects.toThrow(
          "cannot be called new",
        );
      },
    );

    it("fails the job when neither listing at the base can be read", async () => {
      await expect(
        selectPullRequest(setup({ absent: [BASE_PUBLISHER] }), input),
      ).rejects.toThrow("cannot be called new");
    });

    describe("an id whose folder was deleted", () => {
      const PARENT = "c".repeat(40);
      const deleted = (role: Setup["role"], user = AUTHOR): Setup => ({
        user,
        role,
        absent: [BASE_PUBLISHER],
        head: withMaintainers(folderRegistration("0.2.0"), user),
        pkg: packageJson("0.2.0"),
        get: {
          [BASE_ROOT]: [entryNamed("uipath")],
          [historyOf(FOLDER)]: [
            {
              sha: "f".repeat(40),
              parents: [{ sha: PARENT }],
              commit: { committer: { date: "2026-01-01T00:00:00Z" } },
            },
          ],
        },
        raw: {
          [`repos/${REPO}/contents/${FOLDER}/registration.yaml?ref=${PARENT}`]:
            folderRegistration("0.1.0"),
        },
      });
      const STRANGER = { login: "someone-else", id: 999 };

      it("rejects an author who is not in its last maintainers", async () => {
        expect(await reasonOf(deleted("read", STRANGER))).toBe(
          "someone-else is not in maintainers of the last registration.yaml of acme/data-cleanup, which was deleted from main, so only one of them or a repository writer can register it again",
        );
      });

      it.each([
        ["a listed maintainer", deleted("read")],
        ["a repository writer", deleted("write", STRANGER)],
      ])("selects %s", async (_name, options) => {
        expect(await selectPullRequest(setup(options), input)).toMatchObject({
          kind: "source",
          version: "0.2.0",
        });
      });

      it("still applies the publisher rule to its last maintainer while the publisher has other nodes", async () => {
        const options = deleted("read");
        const other = FOLDER.replace(/[^/]+$/, "other");
        expect(
          await reasonOf({
            ...options,
            absent: [],
            raw: {
              ...options.raw,
              [`repos/${REPO}/contents/${other}/registration.yaml?ref=${BASE}`]:
                withMaintainers(
                  asNode(bareRegistration("0.1.0"), "acme/other"),
                  STRANGER,
                ),
            },
          }),
        ).toContain(
          "is not in maintainers of an existing node under nodes/acme/",
        );
      });

      describe("deleted from two kind folders", () => {
        const OLDER_MAINTAINER = { login: "first-owner", id: 601 };
        const NEWER_MAINTAINER = { login: "latest-owner", id: 602 };
        const OLD_PARENT = "1".repeat(40);
        const NEW_PARENT = "2".repeat(40);
        const twice = (user: typeof AUTHOR, role: Setup["role"]): Setup => {
          const options = deleted(role, user);
          return {
            ...options,
            get: {
              ...options.get,
              [historyOf(AGENT_FOLDER)]: [
                {
                  sha: "9".repeat(40),
                  parents: [{ sha: OLD_PARENT }],
                  commit: { committer: { date: "2025-01-01T00:00:00Z" } },
                },
              ],
              [historyOf(FOLDER)]: [
                {
                  sha: "8".repeat(40),
                  parents: [{ sha: NEW_PARENT }],
                  commit: { committer: { date: "2026-01-01T00:00:00Z" } },
                },
              ],
            },
            raw: {
              [`repos/${REPO}/contents/${AGENT_FOLDER}/registration.yaml?ref=${OLD_PARENT}`]:
                withMaintainers(folderRegistration("0.1.0"), OLDER_MAINTAINER),
              [`repos/${REPO}/contents/${FOLDER}/registration.yaml?ref=${NEW_PARENT}`]:
                withMaintainers(folderRegistration("0.1.0"), NEWER_MAINTAINER),
            },
          };
        };

        it("selects a maintainer of the most recently deleted registration", async () => {
          expect(
            await selectPullRequest(
              setup(twice(NEWER_MAINTAINER, "read")),
              input,
            ),
          ).toMatchObject({ kind: "source", version: "0.2.0" });
        });

        it("rejects a maintainer of only the older deleted registration", async () => {
          expect(await reasonOf(twice(OLDER_MAINTAINER, "read"))).toContain(
            "first-owner is not in maintainers of the last registration.yaml",
          );
        });
      });
    });
  });

  describe("maintainers", () => {
    const OTHER = { login: "acme-lead", id: 502 };
    const later = (base: string, extra: Setup = {}) =>
      setup({
        base,
        head: folderRegistration("0.1.0", "0.2.0"),
        pkg: packageJson("0.2.0"),
        ...extra,
      });

    it("selects a version from a maintainer listed on the base", async () => {
      const selection = await selectPullRequest(
        later(withMaintainers(folderRegistration("0.1.0"), OTHER, AUTHOR)),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
    });

    it("matches a maintainer by id after a login rename", async () => {
      const selection = await selectPullRequest(
        later(
          withMaintainers(folderRegistration("0.1.0"), {
            login: "old-name",
            id: AUTHOR.id,
          }),
        ),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
    });

    it.each(["read", "triage"] as const)(
      "rejects a non-maintainer with %s access",
      async (role) => {
        const selection = await selectPullRequest(
          later(withMaintainers(folderRegistration("0.1.0"), OTHER), {
            role,
          }),
          input,
        );
        expect(selection).toMatchObject({
          kind: "invalid",
          reason:
            "acme-dev is not in maintainers of registration.yaml on main, so only a listed maintainer or a repository writer can change this node",
        });
      },
    );

    it("rejects a non-maintainer who is not a collaborator", async () => {
      const selection = await selectPullRequest(
        later(withMaintainers(folderRegistration("0.1.0"), OTHER)),
        input,
      );
      expect(selection).toMatchObject({
        kind: "invalid",
        reason: expect.stringContaining("acme-dev is not in maintainers"),
      });
    });

    it.each(["write", "maintain", "admin"] as const)(
      "selects a non-maintainer with %s access",
      async (role) => {
        const selection = await selectPullRequest(
          later(withMaintainers(folderRegistration("0.1.0"), OTHER), {
            role,
          }),
          input,
        );
        expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
      },
    );

    it("reads the list on the base, so a pull request cannot add its author", async () => {
      const selection = await selectPullRequest(
        later(withMaintainers(folderRegistration("0.1.0"), OTHER), {
          head: withMaintainers(
            folderRegistration("0.1.0", "0.2.0"),
            OTHER,
            AUTHOR,
          ),
          role: "read",
        }),
        input,
      );
      expect(selection).toMatchObject({
        kind: "invalid",
        reason: expect.stringContaining("acme-dev is not in maintainers"),
      });
    });

    it("selects a first registration that lists maintainers", async () => {
      const selection = await selectPullRequest(
        setup({ head: withMaintainers(folderRegistration("0.1.0"), OTHER) }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });
  });

  describe("uipath folder needs a writer", () => {
    const UIPATH_FOLDER = "nodes/uipath/functions/data-cleanup";
    const registered = (...maintainers: { login: string; id: number }[]) =>
      withMaintainers(
        asNode(folderRegistration("0.1.0"), "uipath/data-cleanup"),
        ...maintainers,
      );
    const uipath = (extra: Setup = {}): Setup => ({
      folder: UIPATH_FOLDER,
      head: registered(AUTHOR),
      ...extra,
    });
    const REJECTED =
      "acme-dev needs write access to this repository to add or change a node under nodes/uipath/";

    it.each([undefined, "read", "triage"] as const)(
      "rejects a new node from an author with %s access",
      async (role) => {
        expect(await reasonOf(uipath({ role }))).toBe(REJECTED);
      },
    );

    it.each(["write", "maintain", "admin"] as const)(
      "selects a new node from an author with %s access",
      async (role) => {
        expect(
          await selectPullRequest(setup(uipath({ role })), input),
        ).toMatchObject({
          kind: "source",
          node: "uipath/data-cleanup",
          version: "0.1.0",
        });
      },
    );

    it("rejects a new version from a listed maintainer who cannot write", async () => {
      const base = registered(AUTHOR);
      const reason = await reasonOf(
        uipath({
          base,
          head: withMaintainers(
            asNode(folderRegistration("0.1.0", "0.2.0"), "uipath/data-cleanup"),
            AUTHOR,
          ),
          pkg: packageJson("0.2.0"),
        }),
      );
      expect(reason).toBe(REJECTED);
    });

    it("selects a new version from a maintainer who can write", async () => {
      const selection = await selectPullRequest(
        setup(
          uipath({
            base: registered(AUTHOR),
            head: withMaintainers(
              asNode(
                folderRegistration("0.1.0", "0.2.0"),
                "uipath/data-cleanup",
              ),
              AUTHOR,
            ),
            pkg: packageJson("0.2.0"),
            role: "write",
          }),
        ),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
    });
  });

  describe("new node under an existing publisher", () => {
    const OTHER = { login: "acme-lead", id: 502 };
    const SIBLING = `repos/${REPO}/contents/nodes/acme/functions/other/registration.yaml?ref=${BASE}`;
    const BASE_KIND = `repos/${REPO}/contents/nodes/acme/functions?ref=${BASE}`;
    const FLAT_SIBLING = `repos/${REPO}/contents/nodes/acme/legacy.yaml?ref=${BASE}`;
    const BASE_DIR = `repos/${REPO}/contents/nodes/acme?ref=${BASE}`;
    const NEW_NODE = folderRegistration("0.1.0");
    const listed = (...names: [string, string][]) =>
      names.map(([name, type]) => ({ name, type, sha: TREE_SHA }));
    const sibling = (...maintainers: { login: string; id: number }[]) =>
      withMaintainers(
        asNode(folderRegistration("0.1.0"), "acme/other"),
        ...maintainers,
      );
    const REJECTED =
      "acme-dev is not in maintainers of an existing node under nodes/acme/, so only a listed maintainer of that publisher or a repository writer can add a node there";

    it("rejects an author who maintains none of the publisher's nodes", async () => {
      expect(
        await reasonOf({
          head: NEW_NODE,
          raw: { [SIBLING]: sibling(OTHER) },
        }),
      ).toBe(REJECTED);
    });

    it("rejects an author when the publisher's nodes list no maintainers", async () => {
      expect(
        await reasonOf({
          head: NEW_NODE,
          raw: { [SIBLING]: asNode(bareRegistration("0.1.0"), "acme/other") },
        }),
      ).toBe(REJECTED);
    });

    it("rejects an author who only reads the repository", async () => {
      expect(
        await reasonOf({
          head: NEW_NODE,
          raw: { [SIBLING]: sibling(OTHER) },
          role: "read",
        }),
      ).toBe(REJECTED);
    });

    it("selects an author listed on one of several sibling nodes", async () => {
      const selection = await selectPullRequest(
        setup({
          head: NEW_NODE,
          get: {
            [BASE_KIND]: listed(["other", "dir"], ["third", "dir"]),
          },
          raw: {
            [SIBLING]: sibling(OTHER),
            [`repos/${REPO}/contents/nodes/acme/functions/third/registration.yaml?ref=${BASE}`]:
              sibling(OTHER, AUTHOR),
          },
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it("does not take a maintainer from a registration outside a kind folder", async () => {
      expect(
        await reasonOf({
          head: NEW_NODE,
          get: {
            [BASE_DIR]: listed(["functions", "dir"], ["legacy", "dir"]),
          },
          raw: {
            [SIBLING]: sibling(OTHER),
            [`repos/${REPO}/contents/nodes/acme/legacy/registration.yaml?ref=${BASE}`]:
              sibling(AUTHOR),
          },
        }),
      ).toBe(REJECTED);
    });

    it("selects an author listed on a flat sibling registration", async () => {
      const selection = await selectPullRequest(
        setup({
          head: NEW_NODE,
          get: { [BASE_DIR]: listed(["legacy.yaml", "file"]) },
          raw: { [FLAT_SIBLING]: sibling(AUTHOR) },
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it.each(["write", "maintain", "admin"] as const)(
      "selects a repository writer with %s access",
      async (role) => {
        const selection = await selectPullRequest(
          setup({
            head: NEW_NODE,
            raw: { [SIBLING]: sibling(OTHER) },
            role,
          }),
          input,
        );
        expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
      },
    );

    it("selects the first node of a publisher that is new at the base", async () => {
      const selection = await selectPullRequest(
        setup({
          head: NEW_NODE,
          absent: [BASE_DIR],
          get: { [`repos/${REPO}/contents/nodes?ref=${BASE}`]: [] },
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    const countingApi = (api: GhApi, path: string) => {
      const state = { listings: 0 };
      const wrapped: GhApi = {
        ...api,
        async get(requested) {
          if (requested === path) {
            state.listings += 1;
            if (state.listings > 1) {
              throw new Error(
                `gh api ${requested} failed: gh: Not Found (HTTP 404)`,
              );
            }
          }
          return api.get(requested);
        },
      };
      return { wrapped, state };
    };

    it("lists the publisher once, so a second listing cannot disagree with the first", async () => {
      const { wrapped, state } = countingApi(
        setup({ head: NEW_NODE, raw: { [SIBLING]: sibling(AUTHOR) } }),
        BASE_DIR,
      );
      const selection = await selectPullRequest(wrapped, input);
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
      expect(state.listings).toBe(1);
    });

    it("rejects an author who maintains none of the publisher's nodes when a second listing would 404", async () => {
      const { wrapped } = countingApi(
        setup({ head: NEW_NODE, raw: { [SIBLING]: sibling(OTHER) } }),
        BASE_DIR,
      );
      const selection = await selectPullRequest(wrapped, input);
      expect(selection).toMatchObject({ kind: "invalid", reason: REJECTED });
    });
  });

  describe("a first registration without maintainers", () => {
    it("is rejected, even from a repository writer", async () => {
      expect(
        await reasonOf({ head: bareRegistration("0.1.0"), role: "write" }),
      ).toBe(
        "A first registration needs a maintainers list in registration.yaml. List the people who may submit versions, each with a lowercase GitHub login and the numeric user id",
      );
    });

    it("does not stop a new version of a node that has no list yet", async () => {
      const selection = await selectPullRequest(
        setup({
          base: bareRegistration("0.1.0"),
          head: bareRegistration("0.1.0", "0.2.0"),
          pkg: packageJson("0.2.0"),
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.2.0" });
    });
  });

  it("selects a first-time folder node with no flat or folder base", async () => {
    const selection = await selectPullRequest(setup(), input);
    expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
  });

  it("accepts a legacy repo, tier and digests in the folder registration", async () => {
    const legacy = `${folderRegistration("0.1.0")}\nrepo: acme/maestro-extensions-data-cleanup\ntier: community\nrepo_id: 11\nowner_id: 22\n`;
    expect((await selectPullRequest(setup({ head: legacy }), input)).kind).toBe(
      "source",
    );
  });

  it.each([
    [
      "a registration file edited without a version bump",
      {
        base: folderRegistration("0.1.0"),
        files: [
          file(`${FOLDER}/registration.yaml`, "modified"),
          file(`${FOLDER}/functions/node.ts`, "modified"),
        ],
      },
      "Version 0.1.0 is already approved",
    ],
    [
      "a file outside the folder",
      { files: [file(`${FOLDER}/registration.yaml`), file("README.md")] },
      `touches only ${FOLDER}/`,
    ],
    [
      "the flat file left in place at the head commit",
      {
        files: [file(`${FOLDER}/registration.yaml`)],
        headTop: [
          { name: "data-cleanup.yaml", type: "file", sha: "f".repeat(40) },
        ],
      },
      "never both at the head commit",
    ],
    [
      "a folder that is gone at the head commit",
      { listing: [] },
      "is missing at the head commit",
    ],
    [
      "a publisher folder that is gone at the head commit",
      { listing: null },
      "is missing at the head commit",
    ],
    [
      "a folder that is a symlink in the listing",
      {
        listing: [{ name: "data-cleanup", type: "symlink", sha: TREE_SHA }],
      },
      "not a folder",
    ],
    [
      "a tree that was cut short",
      { truncated: true },
      "could not be read in full",
    ],
    [
      "a file outside the allow list",
      { tree: [...GOOD_TREE, blob("scripts/run.sh")] },
      "is not on the source file allow list",
    ],
    [
      "a second png under assets/",
      {
        tree: [
          ...GOOD_TREE,
          tree("assets"),
          blob("assets/coins.png"),
          blob("assets/other.png"),
        ],
      },
      "only one file may sit under assets/, found 2",
    ],
    [
      "an assets/ file that is not a png",
      { tree: [...GOOD_TREE, tree("assets"), blob("assets/notes.txt")] },
      "is not on the source file allow list",
    ],
    [
      "a workflow in the folder",
      {
        tree: [...GOOD_TREE, tree(".github"), blob(".github/workflows/ci.yml")],
      },
      "cannot carry workflows",
    ],
    [
      "an .npmrc",
      { tree: [...GOOD_TREE, blob(".npmrc")] },
      "may not ship an .npmrc",
    ],
    [
      "a nested .npmrc",
      { tree: [...GOOD_TREE, blob("functions/.npmrc")] },
      "may not ship an .npmrc",
    ],
    [
      "node_modules",
      { tree: [...GOOD_TREE, blob("functions/node_modules/x/index.ts")] },
      "cannot carry node_modules",
    ],
    [
      "an AGENTS.md",
      { tree: [...GOOD_TREE, blob("AGENTS.md")] },
      "agent instruction files",
    ],
    [
      "a symlink",
      { tree: [...GOOD_TREE, blob("functions/link.ts", 10, "120000")] },
      "is a symlink",
    ],
    [
      "a submodule",
      {
        tree: [
          ...GOOD_TREE,
          { path: "functions/sub", mode: "160000", type: "commit" },
        ],
      },
      "is a submodule",
    ],
    [
      "a file with an odd mode",
      { tree: [...GOOD_TREE, blob("functions/odd.ts", 10, "100664")] },
      "is not a regular file",
    ],
    [
      "a file over 5 MiB",
      { tree: [...GOOD_TREE, blob("fixtures/big.json", 5 * MIB + 1)] },
      "is larger than 5 MiB",
    ],
    [
      "a folder over 20 MiB",
      {
        tree: [
          ...GOOD_TREE,
          ...[1, 2, 3, 4, 5].map((i) => blob(`fixtures/b${i}.json`, 5 * MIB)),
        ],
      },
      "is larger than 20 MiB",
    ],
    [
      "more than 500 files",
      {
        tree: [
          ...GOOD_TREE,
          ...Array.from({ length: SOURCE_LIMITS.files }, (_, i) =>
            blob(`functions/f${i}.ts`),
          ),
        ],
      },
      "more than 500 files",
    ],
    [
      "a blob with no size",
      {
        tree: [
          ...GOOD_TREE,
          { path: "functions/x.ts", mode: "100644", type: "blob" },
        ],
      },
      "is larger than 5 MiB",
    ],
    [
      "a folder without package.json",
      { tree: GOOD_TREE.filter((e) => e.path !== "package.json") },
      "the folder has no package.json",
    ],
    [
      "a folder without registration.yaml",
      { tree: GOOD_TREE.filter((e) => e.path !== "registration.yaml") },
      "the folder has no registration.yaml",
    ],
    [
      "a registration file over 64 KiB",
      {
        tree: GOOD_TREE.map((e) =>
          e.path === "registration.yaml" ? blob(e.path, 64 * 1024 + 1) : e,
        ),
      },
      "missing or larger than 64 KiB",
    ],
    [
      "a registration file that fails the schema",
      { head: `${folderRegistration("0.1.0")}\nmirror: true` },
      "is invalid",
    ],
    [
      "a folder registration with no security contact",
      {
        head: folderRegistration("0.1.0").replace(
          "security_contact: security@acme.example\n",
          "",
        ),
      },
      "is invalid",
    ],
    [
      "an id that differs from the folder",
      {
        head: folderRegistration("0.1.0")
          .replace("id: acme/data-cleanup", "id: acme/other")
          .replace(
            "uipath-extensions.acme.data-cleanup",
            "uipath-extensions.acme.other",
          ),
      },
      'The registration id "acme/other" differs from its folder',
    ],
    ["a package.json that is not JSON", { pkg: "{" }, "not valid JSON"],
    ["a package.json with no version", { pkg: "{}" }, "needs a semver version"],
    [
      "a package.json with a numeric version",
      { pkg: packageJson(1.2) },
      "needs a semver version",
    ],
    [
      "a package.json with a loose version",
      { pkg: packageJson("v1.2") },
      "needs a semver version",
    ],
    [
      "a package.json with a pre-release version it keeps accepting as a version",
      { pkg: packageJson("1.0.0-rc.1") },
      "has no approved entry for version 1.0.0-rc.1",
    ],
    [
      "a folder version with no approved entry",
      { pkg: packageJson("0.3.0") },
      "has no approved entry for version 0.3.0",
    ],
  ] as [string, Setup, string][])(
    "rejects %s",
    async (_name, options, reason) => {
      expect(await reasonOf(options)).toContain(reason);
    },
  );

  it.each(["assets/icon.png", "assets/coins.png"])(
    "accepts the one icon %s in the folder tree",
    async (icon) => {
      const selection = await selectPullRequest(
        setup({ tree: [...GOOD_TREE, tree("assets"), blob(icon)] }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    },
  );

  describe("a connector folder", () => {
    const connector = (
      metadata?: string,
      folder = CONNECTOR_FOLDER,
      versions: string[] = ["0.1.0"],
    ): Setup => {
      const id = idOf(folder);
      return {
        folder,
        tree: CONNECTOR_TREE,
        files: connectorFiles(folder),
        pkg: undefined,
        head: asNode(folderRegistration(...versions), id),
        ...(folder.startsWith("nodes/uipath/") && { role: "write" as const }),
        ...(metadata !== undefined && { metadata }),
      };
    };

    it("tells a connector update to change latestVersion", async () => {
      expect(
        await reasonOf({
          ...connector(metadataJson()),
          base: asNode(folderRegistration("0.1.0"), "uipath/datacleanup"),
          files: [
            file(`${CONNECTOR_FOLDER}/app/element/element.json`, "modified"),
          ],
        }),
      ).toContain(
        "Change the latestVersion in app/element/element-metadata.json to change the source",
      );
    });

    it("takes the version from latestVersion in element-metadata.json", async () => {
      const selection = await selectPullRequest(
        setup(connector(metadataJson())),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.1.0" });
    });

    it("accepts a connector version above every approved one", async () => {
      const selection = await selectPullRequest(
        setup({
          ...connector(metadataJson("0.3.0"), CONNECTOR_FOLDER, [
            "0.1.0",
            "0.2.0",
            "0.3.0",
          ]),
          base: asNode(
            folderRegistration("0.1.0", "0.2.0"),
            "uipath/datacleanup",
          ),
        }),
        input,
      );
      expect(selection).toMatchObject({ kind: "source", version: "0.3.0" });
    });

    it("rejects a lower version added to the registration while the metadata stays on an approved one", async () => {
      expect(
        await reasonOf({
          ...connector(metadataJson("0.2.0"), CONNECTOR_FOLDER, [
            "0.1.0",
            "0.2.0",
            "0.1.5",
          ]),
          base: asNode(
            folderRegistration("0.1.0", "0.2.0"),
            "uipath/datacleanup",
          ),
        }),
      ).toBe(
        "Version 0.1.5 must be higher than every approved version of a connector, and 0.2.0 is not lower",
      );
    });

    it("rejects a lower version added beside a valid higher one", async () => {
      expect(
        await reasonOf({
          ...connector(metadataJson("0.3.0"), CONNECTOR_FOLDER, [
            "0.1.0",
            "0.2.0",
            "0.3.0",
            "0.1.5",
          ]),
          base: asNode(
            folderRegistration("0.1.0", "0.2.0"),
            "uipath/datacleanup",
          ),
        }),
      ).toBe(
        "Version 0.1.5 must be higher than every approved version of a connector, and 0.2.0 is not lower",
      );
    });

    it("gives a reason, and does not throw, for an approved version too large to compare", () => {
      const current = asSourceRegistration(
        asNode(
          folderRegistration("0.1.0", "9007199254740993.0.0"),
          "uipath/datacleanup",
        ),
      );
      expect(connectorVersionProblem("0.2.0", current)).toBe(
        "Version 9007199254740993.0.0 holds a number too large to compare, so the connector version 0.2.0 cannot be checked against the approved ones",
      );
    });

    it("accepts an upgrade from an approved beta to a release candidate in another case", () => {
      const current = asSourceRegistration(
        asNode(folderRegistration("1.0.0-beta"), "uipath/datacleanup"),
      );
      expect(connectorVersionProblem("1.0.0-RC.1", current)).toBeUndefined();
    });

    it("rejects a connector version below an approved one", async () => {
      expect(
        await reasonOf({
          ...connector(metadataJson("0.1.5"), CONNECTOR_FOLDER, [
            "0.1.0",
            "0.2.0",
            "0.1.5",
          ]),
          base: asNode(
            folderRegistration("0.1.0", "0.2.0"),
            "uipath/datacleanup",
          ),
        }),
      ).toBe(
        "Version 0.1.5 must be higher than every approved version of a connector, and 0.2.0 is not lower",
      );
    });

    it("rejects a connector id with a hyphen", async () => {
      expect(
        await reasonOf({
          ...connector(metadataJson(), "nodes/acme/connectors/data-cleanup"),
          head: folderRegistration("0.1.0"),
        }),
      ).toBe(
        "A connector node id holds lowercase letters and digits only, so acme/data-cleanup cannot be a connector",
      );
    });

    it("holds a connector id to 70 characters without its slash", async () => {
      const name = (length: number) => "a".repeat(length - "uipath".length);
      expect(connectorIdProblem("uipath", name(70))).toBeUndefined();
      expect(connectorIdProblem("uipath", name(71))).toBe(
        "A connector node id holds at most 70 characters without its slash",
      );
      expect(
        connectorIdProblem("a".repeat(35), "b".repeat(35)),
      ).toBeUndefined();
      expect(connectorIdProblem("a".repeat(35), "b".repeat(36))).toBe(
        "A connector node id holds at most 70 characters without its slash",
      );

      expect(
        await reasonOf(
          connector(metadataJson(), `nodes/uipath/connectors/${name(71)}`),
        ),
      ).toBe(
        "A connector node id holds at most 70 characters without its slash",
      );
    });

    it("selects a fork with no shared connector, because the gate holds the fork rule", async () => {
      const selection = await selectPullRequest(
        setup(connector(metadataJson(), FORK_FOLDER)),
        input,
      );
      expect(selection).toMatchObject({
        kind: "source",
        node: "acme/datacleanup",
      });
    });

    it.each([
      [
        "no element-metadata.json",
        undefined,
        "element-metadata.json is missing",
      ],
      ["metadata that is not JSON", "{", "is not valid JSON"],
      ["no latestVersion", "{}", "needs a semver latestVersion"],
      [
        "a loose latestVersion",
        metadataJson("v1"),
        "needs a semver latestVersion",
      ],
      [
        "a latestVersion with no approved entry",
        metadataJson("0.3.0"),
        "has no approved entry for version 0.3.0, the version in app/element/element-metadata.json",
      ],
    ])("rejects %s", async (_name, metadata, reason) => {
      expect(await reasonOf(connector(metadata))).toContain(reason);
    });
  });

  it("counts the other problems after the first", async () => {
    expect(
      await reasonOf({
        tree: [...GOOD_TREE, blob("a.sh"), blob("b.sh")],
      }),
    ).toMatch(/\(and 1 more\)$/);
  });

  it("reports the source selection as outputs", async () => {
    const selection = await selectPullRequest(setup(), input);
    expect(outputsOf(selection)).toEqual({
      kind: "source",
      pr: "7",
      head_sha: HEAD,
      node: "acme/data-cleanup",
      version: "0.1.0",
    });
  });
});

describe("a source pull request in the merge queue", () => {
  const QUEUE = "9".repeat(40);
  const queued: SelectInput = { ...input, queueSha: QUEUE };
  const onQueue = (...listing: { name: string; type: string; sha: string }[]) =>
    setup({
      get: {
        [`repos/${REPO}/contents/nodes/acme?ref=${QUEUE}`]: [
          { name: "functions", type: "dir", sha: KIND_SHA },
        ],
        [`repos/${REPO}/contents/nodes/acme/functions?ref=${QUEUE}`]: listing,
      },
    });

  it("is selected when the folder on the queue commit is the folder at the head commit", async () => {
    const api = onQueue(
      { name: "other", type: "dir", sha: "f".repeat(40) },
      { name: "data-cleanup", type: "dir", sha: TREE_SHA },
    );
    expect(await selectPullRequest(api, queued)).toMatchObject({
      kind: "source",
      headSha: HEAD,
      version: "0.1.0",
    });
  });

  it.each([
    [
      "holds another tree, as after an earlier entry changed the node",
      onQueue({ name: "data-cleanup", type: "dir", sha: "f".repeat(40) }),
    ],
    [
      "holds a file in its place",
      onQueue({ name: "data-cleanup", type: "file", sha: TREE_SHA }),
    ],
    [
      "does not hold the folder",
      onQueue({ name: "other", type: "dir", sha: TREE_SHA }),
    ],
    ["does not hold the publisher folder", setup()],
  ])("is invalid when the queue commit %s", async (_name, api) => {
    const selection = await selectPullRequest(api, queued);
    expect(selection).toMatchObject({ kind: "invalid", headSha: HEAD });
    expect("reason" in selection && selection.reason).toBe(
      `${FOLDER}/ on the merge queue commit differs from the head commit of the pull request. Update the branch and queue the pull request again`,
    );
  });

  it("is not compared with a queue commit outside the merge queue", async () => {
    expect(await selectPullRequest(setup(), input)).toMatchObject({
      kind: "source",
    });
  });
});

describe("selectPullRequest for a pull request that deletes nodes", () => {
  const OTHER_FOLDER = "nodes/acme/functions/other";
  const deleted = (folder = FOLDER) => [
    file(`${folder}/registration.yaml`, "removed"),
    file(`${folder}/functions/node.ts`, "removed"),
  ];
  const yanked = (text: string): string =>
    text.replaceAll(
      "status: listed\n    status_reason: null",
      "status: yanked\n    status_reason: Replaced.",
    );
  const baseOf = (folder: string) =>
    `repos/${REPO}/contents/${folder}/registration.yaml?ref=${BASE}`;
  const headOf = (folder: string) =>
    `repos/${REPO}/contents/${folder}?ref=${HEAD}`;
  const still = [{ name: "registration.yaml", type: "file", sha: TREE_SHA }];

  it("skips the gate when every version of the node is yanked", async () => {
    const api = setup({
      files: deleted(),
      base: yanked(folderRegistration("0.1.0", "0.2.0")),
    });
    expect(await selectPullRequest(api, input)).toEqual({
      kind: "none",
      pr: 7,
      headSha: HEAD,
    });
  });

  it("takes several folders and files outside nodes/ in one pull request", async () => {
    const api = setup({
      files: [
        ...deleted(),
        ...deleted(OTHER_FOLDER),
        file("docs/CONTRIBUTING.md", "modified"),
      ],
      base: yanked(folderRegistration("0.1.0")),
      raw: {
        [baseOf(OTHER_FOLDER)]: yanked(
          asNode(folderRegistration("0.1.0"), "acme/other"),
        ),
      },
    });
    expect((await selectPullRequest(api, input)).kind).toBe("none");
  });

  it("refuses a node that still lists a version", async () => {
    expect(
      await reasonOf({
        files: deleted(),
        base: folderRegistration("0.1.0", "0.2.0").replace(
          "status: listed\n    status_reason: null",
          "status: yanked\n    status_reason: Replaced.",
        ),
      }),
    ).toBe(
      `${FOLDER}/ still lists version 0.2.0. Yank every version in an earlier pull request, then delete the node`,
    );
  });

  it("refuses a node that holds a blocked version", async () => {
    expect(
      await reasonOf({
        files: deleted(),
        base: yanked(folderRegistration("0.1.0", "0.2.0")).replace(
          "status: yanked\n    status_reason: Replaced.",
          "status: blocked\n    status_reason: Malware.",
        ),
      }),
    ).toBe(
      `${FOLDER}/ holds the block of version 0.1.0 in its registration.yaml, so the folder stays`,
    );
  });

  it("refuses an author who may not change the node", async () => {
    expect(
      await reasonOf({
        files: deleted(),
        role: "read",
        base: yanked(
          withMaintainers(bareRegistration("0.1.0"), {
            login: "acme-lead",
            id: 502,
          }),
        ),
      }),
    ).toContain("is not in maintainers");
  });

  it("refuses a folder with no registration on the base commit", async () => {
    expect(await reasonOf({ files: deleted() })).toBe(
      `${FOLDER}/ has no registration.yaml on main, so its versions cannot be checked`,
    );
  });

  it("refuses when one of several folders is left in place", async () => {
    expect(
      await reasonOf({
        files: [...deleted(), ...deleted(OTHER_FOLDER)],
        base: yanked(folderRegistration("0.1.0")),
        get: { [headOf(OTHER_FOLDER)]: still },
      }),
    ).toBe(
      `A pull request that deletes nodes deletes each whole folder, and ${OTHER_FOLDER} still exists`,
    );
  });

  it("treats deleted files in a folder that stays as a change to that node", async () => {
    expect(
      await reasonOf({
        files: [file(`${FOLDER}/functions/old.ts`, "removed")],
        base: folderRegistration("0.1.0"),
        get: { [headOf(FOLDER)]: still },
      }),
    ).toContain("Version 0.1.0 is already approved");
  });
});

describe("a publisher with a file on the base", () => {
  const LEAD = { login: "acme-lead", id: 502 };
  const at = (ref: string) =>
    `repos/${REPO}/contents/publishers/acme.yaml?ref=${ref}`;
  const fileFor = (...members: { login: string; id: number }[]): string =>
    PUBLISHER_FILE.replace(
      "  - { login: jane, id: 678 }",
      members
        .map(({ login, id }) => `  - { login: ${login}, id: ${id} }`)
        .join("\n"),
    );
  const revoked = (text: string): string =>
    text.replace("status: verified", "status: revoked");
  const BROKEN = "id: acme\n";
  const onBase = (text: string) => ({ raw: { [at(BASE)]: text } });

  const ledBy = (person: { login: string; id: number }, text: string) =>
    withMaintainers(text, person);
  const version = (extra: Setup = {}): Setup => ({
    base: ledBy(LEAD, folderRegistration("0.1.0")),
    head: ledBy(LEAD, folderRegistration("0.1.0", "0.2.0")),
    pkg: packageJson("0.2.0"),
    ...extra,
  });
  const yankOf = (text: string): string =>
    text.replace(
      "status: listed\n    status_reason: null",
      "status: yanked\n    status_reason: Replaced.",
    );
  const yank = (extra: Setup = {}): Setup => ({
    files: [file(`${FOLDER}/registration.yaml`, "modified")],
    base: ledBy(LEAD, folderRegistration("0.1.0")),
    head: yankOf(ledBy(LEAD, folderRegistration("0.1.0"))),
    ...extra,
  });
  const removal = (extra: Setup = {}): Setup => ({
    files: [
      file(`${FOLDER}/registration.yaml`, "removed"),
      file(`${FOLDER}/functions/node.ts`, "removed"),
    ],
    base: yankOf(ledBy(LEAD, folderRegistration("0.1.0"))),
    ...extra,
  });
  const select = (options: Setup) => selectPullRequest(setup(options), input);

  const NOT_A_MEMBER =
    "acme-dev is not in members of publishers/acme.yaml on main. acme is a verified publisher, so ask one of its members to submit, or ask UiPath to add you";
  const REVOKED =
    "UiPath revoked the publisher acme (publishers/acme.yaml on main), so only a repository writer can change its nodes";

  it("selects a version from a member who is no maintainer", async () => {
    expect(await select(version(onBase(fileFor(AUTHOR))))).toMatchObject({
      kind: "source",
      version: "0.2.0",
    });
  });

  it("matches a member by id after a login rename", async () => {
    const renamedMember = { login: "old-name", id: AUTHOR.id };
    expect(await select(version(onBase(fileFor(renamedMember))))).toMatchObject(
      { kind: "source" },
    );
  });

  it("refuses the login of a member with another id", async () => {
    const recycled = { login: AUTHOR.login, id: 999 };
    expect(await reasonOf(version(onBase(fileFor(recycled))))).toBe(
      NOT_A_MEMBER,
    );
  });

  it("refuses a maintainer who is no member", async () => {
    expect(
      await reasonOf(
        version({
          ...onBase(fileFor(LEAD)),
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", "0.2.0"),
        }),
      ),
    ).toBe(NOT_A_MEMBER);
  });

  it.each(["admin", "write"] as const)(
    "refuses a version from someone with %s access who is no member",
    async (role) => {
      expect(await reasonOf(version({ ...onBase(fileFor(LEAD)), role }))).toBe(
        NOT_A_MEMBER,
      );
    },
  );

  const OTHER_NODE = `repos/${REPO}/contents/nodes/acme/functions/other/registration.yaml?ref=${BASE}`;
  const first = (text: string, extra: Setup = {}): Setup => ({
    raw: {
      [at(BASE)]: text,
      [OTHER_NODE]: ledBy(
        LEAD,
        asNode(bareRegistration("0.1.0"), "acme/other"),
      ),
    },
    ...extra,
  });

  it("selects a first registration from a member", async () => {
    expect(await select(first(fileFor(AUTHOR)))).toMatchObject({
      kind: "source",
      version: "0.1.0",
    });
  });

  it("refuses a first registration from anyone else", async () => {
    expect(await reasonOf(first(fileFor(LEAD)))).toBe(NOT_A_MEMBER);
  });

  it("refuses the first node of a verified publisher that has no nodes yet", async () => {
    expect(
      await reasonOf({
        ...onBase(fileFor(LEAD)),
        get: {
          [`repos/${REPO}/contents/nodes?ref=${BASE}`]: [
            { name: "uipath", type: "dir", sha: TREE_SHA },
          ],
        },
        absent: [
          `repos/${REPO}/contents/nodes/acme?ref=${BASE}`,
          `repos/${REPO}/contents/nodes/acme/functions?ref=${BASE}`,
        ],
      }),
    ).toBe(NOT_A_MEMBER);
  });

  it("lets a member register an id again that someone else deleted", async () => {
    const PARENT = "9".repeat(40);
    const options = first(fileFor(AUTHOR), {
      get: {
        [historyOf(FOLDER)]: [
          {
            sha: "f".repeat(40),
            parents: [{ sha: PARENT }],
            commit: { committer: { date: "2026-01-01T00:00:00Z" } },
          },
        ],
      },
    });
    expect(
      await select({
        ...options,
        raw: {
          ...options.raw,
          [`repos/${REPO}/contents/${FOLDER}/registration.yaml?ref=${PARENT}`]:
            ledBy(LEAD, folderRegistration("0.0.1")),
        },
      }),
    ).toMatchObject({ kind: "source" });
  });

  it.each([
    ["verified", fileFor(LEAD)],
    ["revoked", revoked(fileFor(LEAD))],
    ["broken", BROKEN],
  ])("lets a writer yank under a %s file", async (_name, text) => {
    expect(await select(yank({ ...onBase(text), role: "write" }))).toEqual({
      kind: "none",
      pr: 7,
      headSha: HEAD,
    });
  });

  it.each([
    ["verified", fileFor(LEAD)],
    ["revoked", revoked(fileFor(LEAD))],
    ["broken", BROKEN],
  ])(
    "lets a writer delete a yanked node under a %s file",
    async (_name, text) => {
      expect(await select(removal({ ...onBase(text), role: "write" }))).toEqual(
        {
          kind: "none",
          pr: 7,
          headSha: HEAD,
        },
      );
    },
  );

  it("refuses a yank and a removal by someone who is neither", async () => {
    const text = fileFor(LEAD);
    expect(await reasonOf(yank(onBase(text)))).toBe(NOT_A_MEMBER);
    expect(await reasonOf(removal(onBase(text)))).toBe(NOT_A_MEMBER);
  });

  it("refuses a writer who yanks and changes the source", async () => {
    expect(
      await reasonOf(
        yank({
          ...onBase(fileFor(LEAD)),
          role: "write",
          files: [
            file(`${FOLDER}/registration.yaml`, "modified"),
            file(`${FOLDER}/functions/node.ts`, "modified"),
          ],
        }),
      ),
    ).toBe(NOT_A_MEMBER);
  });

  it("refuses a former member of a revoked publisher", async () => {
    const text = revoked(fileFor(AUTHOR));
    expect(await reasonOf(version(onBase(text)))).toBe(REVOKED);
    expect(await reasonOf(yank(onBase(text)))).toBe(REVOKED);
  });

  it("lets a writer change a node of a revoked publisher", async () => {
    expect(
      await select(
        version({ ...onBase(revoked(fileFor(LEAD))), role: "write" }),
      ),
    ).toMatchObject({ kind: "source" });
  });

  it("refuses a version from everyone while the file is broken", async () => {
    const reason = await reasonOf(
      version({ ...onBase(BROKEN), role: "admin" }),
    );
    expect(reason).toMatch(
      /^publishers\/acme\.yaml on main is invalid \(\/ must have required property 'display_name'\), so nobody can submit a node under nodes\/acme\/ until it is fixed$/,
    );
  });

  it("selects a version from the second member of the publisher", async () => {
    expect(await select(version(onBase(fileFor(LEAD, AUTHOR))))).toMatchObject({
      kind: "source",
    });
  });

  it("lets a member who is no maintainer delete a yanked node", async () => {
    expect(await select(removal(onBase(fileFor(AUTHOR))))).toMatchObject({
      kind: "none",
    });
  });

  const twoVersions = (first: string, second: string): string =>
    ledBy(
      LEAD,
      folderRegistration("0.1.0", "0.2.0")
        .split("status: listed\n    status_reason: null")
        .map((part, index) =>
          index === 0 ? part : `${index === 1 ? first : second}${part}`,
        )
        .join(""),
    );
  const LISTED = "status: listed\n    status_reason: null";
  const YANKED = "status: yanked\n    status_reason: Replaced.";

  it.each([
    [
      "rewrites the reason of an entry it does not move",
      twoVersions(LISTED, YANKED),
      twoVersions(YANKED, "status: yanked\n    status_reason: Rewritten."),
    ],
    [
      "adds a digest to the entry it moves",
      twoVersions(LISTED, LISTED),
      twoVersions(`${YANKED}\n    sha256: ${"d".repeat(64)}`, LISTED),
    ],
  ])(
    "does not treat a yank as status-only when it %s",
    async (_name, base, head) => {
      expect(
        await reasonOf(yank({ ...onBase(BROKEN), role: "write", base, head })),
      ).toContain("publishers/acme.yaml on main is invalid");
    },
  );

  it.each([
    ["lists a folder", `repos/${REPO}/contents/nodes/acme?ref=${BASE}`],
    [
      "reads the permission of the author",
      `repos/${REPO}/collaborators/${AUTHOR.login}/permission`,
    ],
  ])("fails when GitHub answers 500 as it %s", async (_name, path) => {
    const api = setup(yank({ ...onBase(fileFor(LEAD)), role: "write" }));
    const failing: GhApi = {
      ...api,
      get: async (asked) => {
        if (asked === path) throw new Error(`gh api ${asked}: HTTP 500`);
        return api.get(asked);
      },
    };
    await expect(selectPullRequest(failing, input)).rejects.toThrow("HTTP 500");
  });

  it("ignores a file that only the pull request holds", async () => {
    expect(
      await select(
        version({
          raw: { [at(HEAD)]: fileFor(LEAD) },
          base: folderRegistration("0.1.0"),
          head: folderRegistration("0.1.0", "0.2.0"),
        }),
      ),
    ).toMatchObject({ kind: "source" });
  });

  it("fails when the file cannot be read, and does not call the publisher unlisted", async () => {
    const api = setup(
      version({
        base: folderRegistration("0.1.0"),
        head: folderRegistration("0.1.0", "0.2.0"),
      }),
    );
    const failing: GhApi = {
      ...api,
      raw: async (path) => {
        if (path === at(BASE)) throw new Error(`gh api ${path}: HTTP 500`);
        return api.raw(path);
      },
    };
    await expect(selectPullRequest(failing, input)).rejects.toThrow("HTTP 500");
  });
});

describe("classifyFiles for a publisher file", () => {
  it("takes a change to publisher files alone as no node change", () => {
    expect(classifyFiles([file("publishers/acme.yaml")])).toEqual({
      kind: "none",
    });
  });

  it("refuses a publisher file next to a node", () => {
    expect(
      classifyFiles([
        file("publishers/acme.yaml", "modified"),
        file(`${FOLDER}/package.json`, "modified"),
      ]).kind,
    ).toBe("invalid");
  });
});
