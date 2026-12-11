import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GhApi } from "../scripts/gh-api.ts";
import type { SourceFile } from "../scripts/pack-node.ts";
import { SOURCE_LIMITS } from "../scripts/patterns.ts";
import {
  compareHashes,
  compareListing,
  materializeSource,
  type SourceRef,
} from "../scripts/source-tree.ts";
import { fakeApi, HEAD, REPO } from "./fake-api.ts";

const NODE = "acme/data-cleanup";
const ref: SourceRef = { repo: REPO, headSha: HEAD, node: NODE };
const NODES_TREE = "1".repeat(40);
const PUBLISHER_TREE = "2".repeat(40);
const FOLDER_TREE = "3".repeat(40);
const KIND_TREE = "4".repeat(40);
const MIB = 1024 * 1024;

const gitSha1 = (bytes: Buffer): string =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);
const FILES: Record<string, Buffer> = {
  "registration.yaml": Buffer.from("id: acme/data-cleanup\n"),
  "package.json": Buffer.from('{"name":"data-cleanup","version":"0.1.0"}'),
  "functions/node.ts": Buffer.from("export {};\n"),
  "assets/icon.png": ICON,
};

interface Entry {
  path: string;
  mode: string;
  type: string;
  sha?: string;
  size?: number;
}

const blobEntry = (path: string, bytes: Buffer): Entry => ({
  path,
  mode: "100644",
  type: "blob",
  sha: gitSha1(bytes),
  size: bytes.length,
});
const treeEntry = (path: string, sha: string): Entry => ({
  path,
  mode: "040000",
  type: "tree",
  sha,
});

interface Setup {
  files?: Record<string, Buffer>;
  entries?: Entry[];
  served?: Record<string, Buffer>;
  truncated?: boolean;
  publisherEntries?: Entry[];
  nodesEntries?: Entry[];
}

function setup(options: Setup = {}) {
  const files = options.files ?? FILES;
  const entries =
    options.entries ??
    Object.entries(files).map(([path, bytes]) => blobEntry(path, bytes));
  const blobs: Record<string, unknown> = {};
  for (const [path, bytes] of Object.entries(options.served ?? files)) {
    const sha = entries.find((entry) => entry.path === path)?.sha;
    if (sha) {
      blobs[`repos/${REPO}/git/blobs/${sha}`] = {
        encoding: "base64",
        content: bytes.toString("base64"),
      };
    }
  }
  const walk = (sha: string, tree: Entry[]) => ({
    [`repos/${REPO}/git/trees/${sha}`]: { tree, truncated: false },
  });
  return fakeApi({
    get: {
      ...walk(HEAD, [
        treeEntry("nodes", NODES_TREE),
        treeEntry("README.md", "9".repeat(40)),
      ]),
      ...walk(NODES_TREE, [treeEntry("acme", PUBLISHER_TREE)]),
      ...walk(
        PUBLISHER_TREE,
        options.publisherEntries ?? [treeEntry("functions", KIND_TREE)],
      ),
      ...walk(
        KIND_TREE,
        options.nodesEntries ?? [treeEntry("data-cleanup", FOLDER_TREE)],
      ),
      [`repos/${REPO}/git/trees/${FOLDER_TREE}?recursive=1`]: {
        tree: entries,
        truncated: options.truncated ?? false,
      },
      ...blobs,
    },
  });
}

let work: string;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "source-tree-"));
});
afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

const dir = (): string => join(work, "source");
const failed = async (options: Setup, target = dir()): Promise<string[]> => {
  const result = await materializeSource(setup(options).api, ref, target);
  if (result.ok) throw new Error("the source was accepted");
  return result.problems;
};
const written = async (): Promise<string[]> =>
  (await readdir(dir(), { recursive: true })).sort();

describe("materializeSource", () => {
  it("writes every file byte for byte, binary included", async () => {
    const result = await materializeSource(setup().api, ref, dir());
    expect(result).toEqual({
      ok: true,
      files: Object.entries(FILES).map(([path, bytes]) => ({
        path,
        size: bytes.length,
        sha256: sha256(bytes),
      })),
    });
    for (const [path, bytes] of Object.entries(FILES)) {
      expect(await readFile(join(dir(), path))).toEqual(bytes);
    }
  });

  it("only reads through the API and sends nothing to it", async () => {
    const { api, calls } = setup();
    await materializeSource(api, ref, dir());
    expect(calls).toEqual([]);
  });

  it("rejects a symlink entry", async () => {
    const entries = [
      ...Object.entries(FILES).map(([p, b]) => blobEntry(p, b)),
      {
        ...blobEntry("functions/link.ts", Buffer.from("/etc/passwd")),
        mode: "120000",
      },
    ];
    expect(await failed({ entries })).toEqual([
      '"functions/link.ts" is a symlink',
    ]);
    expect(await readdir(work)).toEqual(["source"]);
    expect(await readdir(dir())).toEqual([]);
  });

  it("rejects a submodule entry", async () => {
    const entries = [
      ...Object.entries(FILES).map(([p, b]) => blobEntry(p, b)),
      {
        path: "functions/sub",
        mode: "160000",
        type: "commit",
        sha: "5".repeat(40),
      },
    ];
    expect((await failed({ entries }))[0]).toBe(
      '"functions/sub" is a submodule',
    );
  });

  it.each([
    ["a parent segment", "../evil.ts"],
    ["a nested parent segment", "functions/../../evil.ts"],
    ["an absolute path", "/etc/evil.ts"],
  ])(
    "rejects an entry with %s because it can leave the work folder",
    async (_r, path) => {
      const entries = [
        ...Object.entries(FILES).map(([p, b]) => blobEntry(p, b)),
        blobEntry(path, Buffer.from("x")),
      ];
      expect((await failed({ entries }))[0]).toContain(
        "is not on the source file allow list",
      );
      expect(await readdir(work)).toEqual(["source"]);
    },
  );

  it("rejects a file that is not on the allow list", async () => {
    const files = { ...FILES, "install.sh": Buffer.from("#!/bin/sh\n") };
    expect(await failed({ files })).toEqual([
      '"install.sh" is not on the source file allow list',
    ]);
  });

  it("rejects a file over the per-file cap in the tree entry", async () => {
    const entries = Object.entries(FILES).map(([p, b]) => ({
      ...blobEntry(p, b),
      size: p === "functions/node.ts" ? SOURCE_LIMITS.fileBytes + 1 : b.length,
    }));
    expect(await failed({ entries })).toEqual([
      `"functions/node.ts" is larger than ${SOURCE_LIMITS.fileBytes / MIB} MiB`,
    ]);
  });

  it("rejects more files than the cap", async () => {
    const extra = Object.fromEntries(
      Array.from({ length: SOURCE_LIMITS.files }, (_, i) => [
        `functions/f${i}.ts`,
        Buffer.from(`${i}`),
      ]),
    );
    expect(await failed({ files: { ...FILES, ...extra } })).toEqual([
      `the folder has more than ${SOURCE_LIMITS.files} files`,
    ]);
  });

  it("accepts an agent folder with pyproject.toml and no package.json", async () => {
    const { "package.json": _, ...files } = FILES;
    const result = await materializeSource(
      setup({
        files: { ...files, "pyproject.toml": Buffer.from("[project]\n") },
      }).api,
      ref,
      dir(),
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a folder with neither package.json nor pyproject.toml", async () => {
    const { "package.json": _, ...files } = FILES;
    expect(await failed({ files })).toEqual([
      "the folder has no package.json, pyproject.toml or app/element/element.json",
    ]);
  });

  it("rejects a folder without registration.yaml", async () => {
    const { "registration.yaml": _, ...files } = FILES;
    expect(await failed({ files })).toEqual([
      "the folder has no registration.yaml",
    ]);
  });

  it("rejects a blob whose bytes do not hash to the tree entry sha", async () => {
    const served = {
      ...FILES,
      "functions/node.ts": Buffer.from("export const x = 1;\n"),
    };
    expect(await failed({ served })).toEqual([
      '"functions/node.ts" does not match its git blob sha',
    ]);
    expect(await readdir(dir())).toEqual([]);
  });

  it("rejects a blob of the right length with other bytes", async () => {
    const served = {
      ...FILES,
      "package.json": Buffer.alloc(FILES["package.json"]?.length ?? 0, "x"),
    };
    expect(await failed({ served })).toEqual([
      '"package.json" does not match its git blob sha',
    ]);
  });

  it("rejects a blob that is not base64 encoded", async () => {
    const { api } = setup();
    const sha = gitSha1(ICON);
    const route = `repos/${REPO}/git/blobs/${sha}`;
    const real = api.get.bind(api);
    api.get = async (path) =>
      path === route ? { encoding: "utf-8", content: "x" } : real(path);
    const result = await materializeSource(api, ref, dir());
    expect(result).toEqual({
      ok: false,
      problems: ['"assets/icon.png" came back without base64 content'],
    });
  });

  it("rejects an entry that has no blob sha", async () => {
    const entries = Object.entries(FILES).map(([p, b]) => ({
      ...blobEntry(p, b),
      sha: p === "functions/node.ts" ? undefined : gitSha1(b),
    }));
    expect(await failed({ entries })).toEqual([
      '"functions/node.ts" has no blob sha',
    ]);
  });

  it("rejects a tree the API marks as truncated", async () => {
    expect(await failed({ truncated: true })).toEqual([
      "the tree of the folder of acme/data-cleanup could not be read in full",
    ]);
  });

  describe("the kind folder of a node", () => {
    const AGENTS_TREE = "5".repeat(40);
    const node = [treeEntry("data-cleanup", FOLDER_TREE)];

    it("rejects a node that has a folder in two kind folders", async () => {
      const { api } = setup({
        publisherEntries: [
          treeEntry("agents", AGENTS_TREE),
          treeEntry("functions", KIND_TREE),
        ],
      });
      const both: GhApi = {
        ...api,
        get: async (path) =>
          path === `repos/${REPO}/git/trees/${AGENTS_TREE}`
            ? { tree: node, truncated: false }
            : api.get(path),
      };
      expect(await materializeSource(both, ref, dir())).toEqual({
        ok: false,
        problems: [
          "acme/data-cleanup has more than one folder at the head commit",
        ],
      });
    });

    it("rejects a kind folder that cannot be read", async () => {
      const { api } = setup({
        publisherEntries: [treeEntry("functions", "6".repeat(40))],
      });
      await expect(materializeSource(api, ref, dir())).rejects.toThrow(
        "Not Found",
      );
    });

    it("rejects a node that is missing from the kind folder", async () => {
      expect(
        await failed({ nodesEntries: [treeEntry("other", FOLDER_TREE)] }),
      ).toEqual([
        "the folder of acme/data-cleanup is missing at the head commit or is not a folder",
      ]);
    });

    it("does not read a folder that sits outside a kind folder", async () => {
      expect(await failed({ publisherEntries: node })).toEqual([
        "the folder of acme/data-cleanup is missing at the head commit or is not a folder",
      ]);
    });
  });

  it("rejects a node folder that is missing at the head commit", async () => {
    expect(await failed({ nodesEntries: [] })).toEqual([
      "the folder of acme/data-cleanup is missing at the head commit or is not a folder",
    ]);
  });

  it("rejects a node path that is a file, not a folder", async () => {
    const nodesEntries = [
      {
        path: "data-cleanup",
        mode: "100644",
        type: "blob",
        sha: "7".repeat(40),
      },
    ];
    expect(await failed({ nodesEntries })).toEqual([
      "the folder of acme/data-cleanup is missing at the head commit or is not a folder",
    ]);
  });

  it("refuses a work folder that already holds a file", async () => {
    await mkdir(dir());
    await writeFile(join(dir(), "stale.ts"), "x");
    await expect(materializeSource(setup().api, ref, dir())).rejects.toThrow(
      "not empty",
    );
  });

  it.each([
    ["a repo", { ...ref, repo: "no spaces/allowed here" }],
    ["a head sha", { ...ref, headSha: "main" }],
    ["a node", { ...ref, node: "../x" }],
  ])("throws on %s that is malformed", async (_r, bad) => {
    await expect(materializeSource(setup().api, bad, dir())).rejects.toThrow(
      "invalid",
    );
  });

  it("writes only what the tree lists, in nested folders", async () => {
    await materializeSource(setup().api, ref, dir());
    expect(await written()).toEqual([
      "assets",
      "assets/icon.png",
      "functions",
      "functions/node.ts",
      "package.json",
      "registration.yaml",
    ]);
  });
});

const file = (path: string, size: number): SourceFile => ({
  path,
  size,
  sha256: "d".repeat(64),
});

describe("compareHashes", () => {
  it("accepts the same digests", () => {
    expect(compareHashes([file("a.ts", 1)], [file("a.ts", 1)])).toEqual([]);
  });

  it("reports a same-size file whose content differs", () => {
    const listed = { ...file("a.ts", 1), sha256: "e".repeat(64) };
    expect(compareHashes([file("a.ts", 1)], [listed])).toEqual([
      '"a.ts" has another sha-256 in the pack listing than in the source',
    ]);
  });

  it("leaves a size mismatch to compareListing", () => {
    const listed = { ...file("a.ts", 2), sha256: "e".repeat(64) };
    expect(compareHashes([file("a.ts", 1)], [listed])).toEqual([]);
  });

  it("leaves added and missing paths to compareListing", () => {
    expect(compareHashes([file("a.ts", 1)], [file("b.ts", 1)])).toEqual([]);
  });
});

describe("compareListing", () => {
  it("accepts the same paths and sizes, whatever the digests", () => {
    const listed = [file("a.ts", 1), file("b.ts", 2)].map((f) => ({
      ...f,
      sha256: "e".repeat(64),
    }));
    expect(compareListing([file("b.ts", 2), file("a.ts", 1)], listed)).toEqual(
      [],
    );
  });

  it("reports a path only the listing has as added", () => {
    expect(
      compareListing([file("a.ts", 1)], [file("a.ts", 1), file("x.ts", 1)]),
    ).toEqual(['the pack listing adds "x.ts", which the source does not have']);
  });

  it("reports a path only the source has as missing", () => {
    expect(
      compareListing([file("a.ts", 1), file("b.ts", 1)], [file("a.ts", 1)]),
    ).toEqual(['the pack listing misses "b.ts", which the source has']);
  });

  it("reports a different size as a size mismatch", () => {
    expect(compareListing([file("a.ts", 1)], [file("a.ts", 2)])).toEqual([
      '"a.ts" is 1 bytes in the source and 2 in the pack listing',
    ]);
  });

  it("reports added, missing and size mismatch separately in one pass", () => {
    const problems = compareListing(
      [file("a.ts", 1), file("b.ts", 1)],
      [file("a.ts", 9), file("c.ts", 1)],
    );
    expect(problems).toEqual([
      'the pack listing adds "c.ts", which the source does not have',
      'the pack listing misses "b.ts", which the source has',
      '"a.ts" is 1 bytes in the source and 9 in the pack listing',
    ]);
  });

  it("rejects an empty listing for a source that has files", () => {
    expect(compareListing([file("a.ts", 1)], [])).toHaveLength(1);
  });
});
