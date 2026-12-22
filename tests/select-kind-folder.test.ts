import { describe, expect, it } from "vitest";
import { nodeIdOf, parseNodePath } from "../scripts/node-path.ts";
import {
  type ChangedFile,
  classifyFiles,
  type SelectInput,
  selectPullRequest,
} from "../scripts/select.ts";
import {
  BASE,
  fakeApi,
  HEAD,
  noHistory,
  OPEN_PULLS,
  REPO,
} from "./fake-api.ts";

const OLD = "nodes/acme/data-cleanup";
const NEW = "nodes/acme/functions/data-cleanup";
const TREE_SHA = "e".repeat(40);
const OTHER_SHA = "f".repeat(40);
const AUTHOR = { login: "acme-dev", id: 501 };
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
const moveOf = (from: string, to: string): ChangedFile[] => [
  renamed(`${to}/registration.yaml`, `${from}/registration.yaml`),
  renamed(`${to}/functions/node.ts`, `${from}/functions/node.ts`),
];

describe("classifyFiles with kind folders", () => {
  it("takes a change inside a kind folder as a source pull request", () => {
    expect(
      classifyFiles([
        file(`${NEW}/registration.yaml`),
        file(`${NEW}/functions/node.ts`, "modified"),
      ]),
    ).toEqual({ kind: "source", node: "acme/data-cleanup", folder: NEW });
  });

  it.each([
    ["a second node in the kind folder", "nodes/acme/functions/other/a.ts"],
    [
      "the same name in another kind folder",
      "nodes/acme/agents/data-cleanup/a.py",
    ],
    ["a loose file in the kind folder", "nodes/acme/functions/notes.md"],
  ])("refuses %s next to it", (_name, path) => {
    expect(
      classifyFiles([file(`${NEW}/registration.yaml`), file(path)]).kind,
    ).toBe("invalid");
  });

  it("refuses a move between kind folders", () => {
    expect(
      classifyFiles(moveOf(NEW, "nodes/acme/agents/data-cleanup")),
    ).toMatchObject({
      kind: "invalid",
      reason: expect.stringContaining("must change exactly one folder"),
    });
  });
});

describe("a pull request that changes nodes/<publisher>/<name>/", () => {
  const reason = `${OLD}/ is the old place of a node folder. A node folder is nodes/<publisher>/<kind>/<name>/ with the kind folder functions, agents, connectors. Update uip and run uip extension submit again, which writes the node to its kind folder`;

  it.each([
    [
      "a new node",
      [file(`${OLD}/registration.yaml`), file(`${OLD}/package.json`)],
    ],
    [
      "a new version of a node",
      [
        file(`${OLD}/registration.yaml`, "modified"),
        file(`${OLD}/package.json`, "modified"),
      ],
    ],
    ["a deleted folder", [file(`${OLD}/registration.yaml`, "removed")]],
    ["a move into the kind folder", moveOf(OLD, NEW)],
    [
      "a move that GitHub lists as removed and added files",
      [
        file(`${OLD}/registration.yaml`, "removed"),
        file(`${NEW}/package.json`),
      ],
    ],
    ["a move back out of the kind folder", moveOf(NEW, OLD)],
    [
      "a file next to a change in the kind folder",
      [file(`${NEW}/package.json`), file(`${OLD}/package.json`, "modified")],
    ],
    [
      "a file next to a change outside nodes/",
      [file("docs/CONTRIBUTING.md", "modified"), file(`${OLD}/notes.md`)],
    ],
  ])("is invalid for %s and names the kind folder", (_name, files) => {
    expect(classifyFiles(files)).toEqual({ kind: "invalid", reason });
  });

  it("is refused before any listing or permission is read", async () => {
    const files = [
      file(`${OLD}/registration.yaml`),
      file(`${OLD}/package.json`),
    ];
    expect(
      await selectPullRequest(world({ files, role: "write" }), input),
    ).toEqual({ kind: "invalid", pr: 7, headSha: HEAD, reason });
  });
});

interface Entry {
  name: string;
  type: string;
  sha: string;
}
const dir = (name: string, sha = TREE_SHA): Entry => ({
  name,
  type: "dir",
  sha,
});
const blob = (path: string) => ({
  path,
  mode: "100644",
  type: "blob",
  size: 100,
});
const FUNCTION_TREE = [
  blob("registration.yaml"),
  blob("package.json"),
  { path: "functions", mode: "040000", type: "tree" },
  blob("functions/node.ts"),
];

const registration = (
  id: string,
  versions: string[],
  maintainers = [AUTHOR],
): string =>
  [
    `id: ${id}`,
    `package: uipath-extensions.${id.replace("/", ".")}`,
    "security_contact: security@acme.example",
    "deprecated: null",
    "maintainers:",
    ...maintainers.map(
      ({ login, id: user }) => `  - login: ${login}\n    id: ${user}`,
    ),
    "approved:",
    ...versions.map((version) =>
      [
        `  - version: ${version}`,
        "    status: listed",
        "    status_reason: null",
        "    status_date: 2026-12-02",
      ].join("\n"),
    ),
  ].join("\n");

interface World {
  files: ChangedFile[];
  head?: Record<string, Entry[]>;
  base?: Record<string, Entry[]>;
  raw?: Record<string, string>;
  role?: "write" | "read";
  tree?: unknown[];
  get?: Record<string, unknown>;
}

function world(options: World) {
  const get: Record<string, unknown> = {
    [`repos/${REPO}/pulls/7`]: {
      changed_files: options.files.length,
      head: { sha: HEAD },
      base: { ref: "main" },
    },
    [`repos/${REPO}/git/trees/${TREE_SHA}?recursive=1`]: {
      tree: options.tree ?? FUNCTION_TREE,
      truncated: false,
    },
    [`repos/${REPO}/collaborators/${AUTHOR.login}/permission`]: {
      permission: options.role ?? "read",
    },
    ...noHistory(
      ...options.files.flatMap((changed) => {
        const node = parseNodePath(changed.filename);
        return node ? [nodeIdOf(node)] : [];
      }),
    ),
    ...options.get,
  };
  for (const [ref, listings] of [
    [HEAD, options.head ?? {}],
    [BASE, options.base ?? {}],
  ] as const) {
    for (const [path, entries] of Object.entries(listings)) {
      get[`repos/${REPO}/contents/${path}?ref=${ref}`] = entries;
    }
  }
  const raw = Object.fromEntries(
    Object.entries(options.raw ?? {}).map(([at, text]) => [
      `repos/${REPO}/contents/${at}`,
      text,
    ]),
  );
  return fakeApi({
    getAll: {
      [OPEN_PULLS]: [
        {
          number: 7,
          state: "open",
          user: AUTHOR,
          head: { sha: HEAD },
          base: { ref: "main", repo: { full_name: REPO } },
        },
      ],
      [`repos/${REPO}/pulls/7/files?per_page=100`]: options.files,
    },
    get,
    raw,
  }).api;
}

const reasonOf = async (options: World): Promise<string> => {
  const selection = await selectPullRequest(world(options), input);
  if (selection.kind !== "invalid") {
    throw new Error(`expected invalid, got ${selection.kind}`);
  }
  return selection.reason;
};

describe("a source pull request in a kind folder", () => {
  const files = [
    file(`${NEW}/registration.yaml`),
    file(`${NEW}/package.json`),
    file(`${NEW}/functions/node.ts`),
  ];
  const headFiles = {
    [`${NEW}/registration.yaml?ref=${HEAD}`]: registration(
      "acme/data-cleanup",
      ["0.1.0"],
    ),
    [`${NEW}/package.json?ref=${HEAD}`]: JSON.stringify({ version: "0.1.0" }),
  };
  const first: World = {
    files,
    head: {
      "nodes/acme": [dir("functions"), dir("connectors")],
      "nodes/acme/functions": [dir("data-cleanup")],
      "nodes/acme/connectors": [dir("crm", OTHER_SHA)],
    },
    base: {
      "nodes/acme": [dir("connectors")],
      "nodes/acme/connectors": [dir("crm", OTHER_SHA)],
    },
    raw: {
      ...headFiles,
      [`nodes/acme/connectors/crm/registration.yaml?ref=${BASE}`]: registration(
        "acme/crm",
        ["1.0.0"],
      ),
    },
  };

  it("selects a first registration by a maintainer of a node in another kind folder", async () => {
    expect(await selectPullRequest(world(first), input)).toMatchObject({
      kind: "source",
      node: "acme/data-cleanup",
      version: "0.1.0",
    });
  });

  it("refuses a first registration by someone no node of the publisher lists", async () => {
    expect(
      await reasonOf({
        ...first,
        raw: {
          ...headFiles,
          [`nodes/acme/connectors/crm/registration.yaml?ref=${BASE}`]:
            registration("acme/crm", ["1.0.0"], [{ login: "owner", id: 7 }]),
        },
      }),
    ).toContain("is not in maintainers of an existing node under nodes/acme/");
  });

  it("selects a first registration of a new publisher", async () => {
    expect(
      await selectPullRequest(
        world({
          ...first,
          base: { nodes: [dir("uipath")] },
          raw: headFiles,
        }),
        input,
      ),
    ).toMatchObject({ kind: "source", node: "acme/data-cleanup" });
  });

  it("selects a new version of a node that is registered in the kind folder", async () => {
    expect(
      await selectPullRequest(
        world({
          ...first,
          base: {
            "nodes/acme": [dir("functions")],
            "nodes/acme/functions": [dir("data-cleanup", OTHER_SHA)],
          },
          raw: {
            [`${NEW}/registration.yaml?ref=${HEAD}`]: registration(
              "acme/data-cleanup",
              ["0.1.0", "0.2.0"],
            ),
            [`${NEW}/package.json?ref=${HEAD}`]: JSON.stringify({
              version: "0.2.0",
            }),
            [`${NEW}/registration.yaml?ref=${BASE}`]: registration(
              "acme/data-cleanup",
              ["0.1.0"],
            ),
          },
        }),
        input,
      ),
    ).toMatchObject({ kind: "source", version: "0.2.0" });
  });

  it("refuses a function in the folder of another kind", async () => {
    const wrong = "nodes/acme/connectors/data-cleanup";
    expect(
      await reasonOf({
        ...first,
        files: [file(`${wrong}/registration.yaml`)],
        head: {
          "nodes/acme": [dir("connectors")],
          "nodes/acme/connectors": [dir("data-cleanup")],
        },
        raw: {
          [`${wrong}/registration.yaml?ref=${HEAD}`]: registration(
            "acme/data-cleanup",
            ["0.1.0"],
          ),
        },
      }),
    ).toBe(
      `${wrong}/ holds a node of kind function, which belongs in nodes/acme/functions/data-cleanup/`,
    );
  });

  it("refuses a folder whose files are no single kind", async () => {
    expect(
      await reasonOf({
        ...first,
        tree: [...FUNCTION_TREE, blob("pyproject.toml")],
      }),
    ).toContain("and only one");
  });

  it("refuses a second folder for a node that main holds under the publisher folder", async () => {
    expect(
      await reasonOf({
        ...first,
        base: { "nodes/acme": [dir("data-cleanup", OTHER_SHA)] },
        raw: {
          ...headFiles,
          [`${OLD}/registration.yaml?ref=${BASE}`]: registration(
            "acme/data-cleanup",
            ["0.1.0"],
          ),
        },
      }),
    ).toContain(`acme/data-cleanup is at ${OLD} on main`);
  });

  it("refuses a node that has a folder in both layouts at the head commit", async () => {
    expect(
      await reasonOf({
        ...first,
        head: {
          "nodes/acme": [dir("functions"), dir("data-cleanup", OTHER_SHA)],
          "nodes/acme/functions": [dir("data-cleanup")],
        },
      }),
    ).toContain("a node has one folder");
  });

  describe("on a merge queue commit", () => {
    const QUEUE = "c".repeat(40);
    const queuedAt = (listing: Record<string, Entry[]>): World => ({
      ...first,
      get: Object.fromEntries(
        Object.entries(listing).map(([path, entries]) => [
          `repos/${REPO}/contents/${path}?ref=${QUEUE}`,
          entries,
        ]),
      ),
    });
    const select = (options: World) =>
      selectPullRequest(world(options), { ...input, queueSha: QUEUE });

    it("selects the node when the queue commit holds the same one folder", async () => {
      expect(
        await select(
          queuedAt({
            "nodes/acme": [dir("functions")],
            "nodes/acme/functions": [dir("data-cleanup")],
          }),
        ),
      ).toMatchObject({ kind: "source", node: "acme/data-cleanup" });
    });

    it.each([
      [
        "a second folder that another queued pull request added",
        {
          "nodes/acme": [dir("functions"), dir("data-cleanup", OTHER_SHA)],
          "nodes/acme/functions": [dir("data-cleanup")],
        },
      ],
      [
        "another tree in the folder",
        {
          "nodes/acme": [dir("functions")],
          "nodes/acme/functions": [dir("data-cleanup", OTHER_SHA)],
        },
      ],
      [
        "no folder",
        { "nodes/acme": [dir("connectors")], "nodes/acme/connectors": [] },
      ],
    ])("refuses a queue commit with %s", async (_name, listing) => {
      const selection = await select(queuedAt(listing));
      expect(selection).toMatchObject({
        kind: "invalid",
        reason: expect.stringContaining("on the merge queue commit"),
      });
    });
  });

  it("fails when a kind folder is listed but cannot be read", async () => {
    await expect(
      selectPullRequest(
        world({ ...first, head: { "nodes/acme": [dir("functions")] } }),
        input,
      ),
    ).rejects.toThrow("nodes/acme/functions is listed but cannot be read");
  });
});
