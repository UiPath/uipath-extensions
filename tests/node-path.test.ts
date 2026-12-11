import { describe, expect, it } from "vitest";
import { NODE_KINDS } from "../scripts/kind.ts";
import {
  findNodeFolder,
  isKindFolder,
  KIND_FOLDERS,
  kindFolderProblem,
  nodeFoldersOf,
  oldNodeFolderOf,
  parseNodeFolder,
  parseNodePath,
} from "../scripts/node-path.ts";

describe("KIND_FOLDERS", () => {
  it("names one folder for each node kind", () => {
    expect(Object.keys(KIND_FOLDERS).sort()).toEqual([...NODE_KINDS].sort());
    expect(new Set(Object.values(KIND_FOLDERS)).size).toBe(NODE_KINDS.length);
  });

  it.each(["functions", "agents", "connectors"])("knows %s", (name) => {
    expect(isKindFolder(name)).toBe(true);
  });

  it.each(["function", "Functions", "functions ", "triggers", ""])(
    "does not take %j for a kind folder",
    (name) => {
      expect(isKindFolder(name)).toBe(false);
    },
  );
});

describe("parseNodePath", () => {
  it("reads a file of a node in a kind folder", () => {
    expect(
      parseNodePath("nodes/acme/functions/data-cleanup/functions/node.ts"),
    ).toEqual({
      folder: "nodes/acme/functions/data-cleanup",
      publisher: "acme",
      name: "data-cleanup",
      kindFolder: "functions",
      file: "functions/node.ts",
    });
  });

  it("reads a kind folder name in the third place as the kind folder, never as a node", () => {
    expect(
      parseNodePath("nodes/acme/agents/registration.yaml"),
    ).toBeUndefined();
    expect(parseNodePath("nodes/acme/agents/x/registration.yaml")?.name).toBe(
      "x",
    );
  });

  it.each([
    "nodes/acme/data-cleanup",
    "nodes/acme/data-cleanup/",
    "nodes/acme/data-cleanup/package.json",
    "nodes/acme/data-cleanup/functions/node.ts",
    "nodes/acme/flat.yaml",
    "nodes/acme/README.md",
    "nodes/acme/functions/loose.json",
    "nodes/acme/functions/data-cleanup",
    "nodes/Acme/data-cleanup/package.json",
    "nodes/acme/Data_Cleanup/package.json",
    "nodes/acme/functions/Data_Cleanup/package.json",
    "nodes/../data-cleanup/package.json",
    "nodes/acme/../package.json",
    "nodes/acme/functions/../package.json",
    "other/acme/data-cleanup/package.json",
    "/nodes/acme/data-cleanup/package.json",
    "scripts/select.ts",
  ])("reads no node from %j", (path) => {
    expect(parseNodePath(path)).toBeUndefined();
  });
});

describe("oldNodeFolderOf", () => {
  it.each([
    ["nodes/acme/data-cleanup/package.json", "nodes/acme/data-cleanup"],
    ["nodes/acme/data-cleanup/functions/node.ts", "nodes/acme/data-cleanup"],
    ["nodes/acme/a/b", "nodes/acme/a"],
  ])("names the old folder of %s", (path, folder) => {
    expect(oldNodeFolderOf(path)).toBe(folder);
  });

  it.each([
    "nodes/acme/functions/data-cleanup/package.json",
    "nodes/acme/agents/x",
    "nodes/acme/connectors/notes.md",
    "nodes/acme/data-cleanup",
    "nodes/acme/data-cleanup.yaml",
    "nodes/acme/README.md",
    "nodes/Acme/data-cleanup/package.json",
    "nodes/acme/Data_Cleanup/package.json",
    "nodes/../data-cleanup/package.json",
    "nodes/acme/../package.json",
    "other/acme/data-cleanup/package.json",
    "/nodes/acme/data-cleanup/package.json",
    "scripts/select.ts",
  ])("names no old folder for %j", (path) => {
    expect(oldNodeFolderOf(path)).toBeUndefined();
  });
});

describe("parseNodeFolder", () => {
  it.each([
    ["nodes/acme/functions/data-cleanup", "functions"],
    ["nodes/acme/connectors/crm", "connectors"],
  ])("reads %s", (folder, kindFolder) => {
    expect(parseNodeFolder(folder)).toMatchObject({ folder, kindFolder });
  });

  it.each([
    "nodes/acme",
    "nodes/acme/data-cleanup",
    "nodes/acme/functions",
    "nodes/acme/data-cleanup/functions",
    "nodes/acme/functions/data-cleanup/functions",
    "nodes/acme/data-cleanup/",
  ])("refuses %j", (folder) => {
    expect(parseNodeFolder(folder)).toBeUndefined();
  });
});

describe("nodeFoldersOf", () => {
  it("lists the folder in each kind folder and none under the publisher", () => {
    expect(nodeFoldersOf("acme/data-cleanup")).toEqual([
      "nodes/acme/functions/data-cleanup",
      "nodes/acme/agents/data-cleanup",
      "nodes/acme/connectors/data-cleanup",
    ]);
  });

  it.each(["../etc", "acme", "acme/a/b", "Acme/x", "acme/x.yaml", ""])(
    "rejects the id %j",
    (id) => {
      expect(() => nodeFoldersOf(id)).toThrow("invalid node");
    },
  );
});

describe("findNodeFolder", () => {
  const holds =
    (...folders: string[]) =>
    (folder: string) =>
      folders.includes(folder);

  it.each([
    "nodes/acme/functions/data-cleanup",
    "nodes/acme/agents/data-cleanup",
  ])("finds the one folder %s", async (folder) => {
    expect(await findNodeFolder("acme/data-cleanup", holds(folder))).toBe(
      folder,
    );
  });

  it("finds none for a node that has no folder", async () => {
    expect(
      await findNodeFolder(
        "acme/data-cleanup",
        holds("nodes/acme/functions/other"),
      ),
    ).toBeUndefined();
  });

  it("does not find a folder outside a kind folder", async () => {
    expect(
      await findNodeFolder(
        "acme/data-cleanup",
        holds("nodes/acme/data-cleanup"),
      ),
    ).toBeUndefined();
  });

  it("fails a node that has a folder in two kind folders", async () => {
    await expect(
      findNodeFolder(
        "acme/data-cleanup",
        holds(
          "nodes/acme/agents/data-cleanup",
          "nodes/acme/functions/data-cleanup",
        ),
      ),
    ).rejects.toThrow(
      "acme/data-cleanup has more than one folder (nodes/acme/functions/data-cleanup, nodes/acme/agents/data-cleanup), and a node has one",
    );
  });

  it("waits for an answer that comes later", async () => {
    expect(
      await findNodeFolder("acme/crm", async (folder) =>
        folder.includes("/connectors/"),
      ),
    ).toBe("nodes/acme/connectors/crm");
  });
});

describe("kindFolderProblem", () => {
  const at = (folder: string) => {
    const node = parseNodeFolder(folder);
    if (!node) throw new Error(`${folder} is not a node folder`);
    return node;
  };

  it.each([
    ["nodes/acme/functions/x", "function"],
    ["nodes/acme/agents/x", "agent"],
    ["nodes/acme/connectors/x", "connector"],
  ] as const)("accepts %s for a %s", (folder, kind) => {
    expect(kindFolderProblem(at(folder), kind)).toBeUndefined();
  });

  it.each([
    ["nodes/acme/functions/x", "agent", "nodes/acme/agents/x/"],
    ["nodes/acme/agents/x", "connector", "nodes/acme/connectors/x/"],
    ["nodes/acme/connectors/x", "function", "nodes/acme/functions/x/"],
  ] as const)("refuses %s for a %s", (folder, kind, home) => {
    expect(kindFolderProblem(at(folder), kind)).toBe(
      `${folder}/ holds a node of kind ${kind}, which belongs in ${home}`,
    );
  });
});
