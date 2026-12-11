import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkNodePaths,
  type NodeFolder,
} from "../scripts/check-node-paths.ts";
import { type Kind, resolveNodeKind } from "../scripts/kind.ts";
import { parseNodePath } from "../scripts/node-path.ts";
import { asSourceRegistration } from "../scripts/registration.ts";
import { gitIn } from "./helpers/git-fixture.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FOLDER = "nodes/acme/functions/data-cleanup";
const kinded: NodeFolder = {
  folder: FOLDER,
  id: "acme/data-cleanup",
  kind: "function",
};
const ok: NodeFolder[] = [kinded];
const files = [`${FOLDER}/registration.yaml`];
const check = (paths: string[], folders = ok) => checkNodePaths(paths, folders);
const NOT_IN_KIND =
  "is not in a kind folder, use nodes/<publisher>/<kind>/<name>/ with the kind folder functions, agents, connectors";

describe("checkNodePaths", () => {
  it("passes a node at publisher/kind/node", () => {
    expect(check([...files, `${FOLDER}/functions/a/b.ts`])).toEqual([]);
  });

  it("allows the placeholder nodes/.gitkeep", () => {
    expect(check([...files, "nodes/.gitkeep"])).toEqual([]);
  });

  it("allows a README in a publisher folder, and no other loose file", () => {
    expect(check([...files, "nodes/acme/README.md"])).toEqual([]);
    expect(check([...files, "nodes/acme/notes.md"])).toEqual([
      `nodes/acme/notes.md ${NOT_IN_KIND}`,
    ]);
  });

  it("fails a node with no publisher folder", () => {
    expect(check([...files, "nodes/data-cleanup/registration.yaml"])).toEqual([
      `nodes/data-cleanup/registration.yaml ${NOT_IN_KIND}`,
    ]);
    expect(check([...files, "nodes/loose.yaml"])).toEqual([
      expect.stringContaining("has no publisher folder"),
    ]);
  });

  it("fails a flat registration file", () => {
    expect(check([...files, "nodes/acme/flat.yaml"])).toEqual([
      `nodes/acme/flat.yaml ${NOT_IN_KIND}`,
    ]);
  });

  it.each([
    ["a file of a node folder", "nodes/acme/other/registration.yaml"],
    ["a nested file of a node folder", "nodes/acme/other/functions/a.ts"],
    ["a folder named like the node", "nodes/acme/data-cleanup/package.json"],
  ])("fails %s that sits under the publisher folder", (_name, path) => {
    expect(check([...files, path])).toEqual([`${path} ${NOT_IN_KIND}`]);
  });

  it("fails a registered folder that sits under the publisher folder", () => {
    expect(
      check(files, [
        kinded,
        { folder: "nodes/acme/other", id: "acme/other", kind: "function" },
      ]),
    ).toEqual([
      "nodes/acme/other/ is not a node folder, use nodes/<publisher>/<kind>/<name>/ with the kind folder functions, agents, connectors",
    ]);
  });

  it.each([
    "Acme",
    "acme_corp",
    "acme corp",
    "-acme",
    "acme-",
    "ac--me",
    "acme.corp",
    "acmé",
    "..",
  ])("fails the bad characters in publisher %j", (publisher) => {
    const folder = `nodes/${publisher}/functions/n`;
    const problems = check(
      [`${folder}/registration.yaml`],
      [{ folder, id: `${publisher}/n`, kind: "function" }],
    );
    expect(problems).toContainEqual(
      expect.stringContaining(`publisher "${publisher}" must be lowercase`),
    );
  });

  it.each(["Acme", "acme_corp", ".."])(
    "fails the bad characters in publisher %j of a publisher README",
    (publisher) => {
      expect(check([`nodes/${publisher}/README.md`], [])).toEqual([
        expect.stringContaining(`publisher "${publisher}"`),
      ]);
    },
  );

  it("fails bad characters in the node name", () => {
    const folder = "nodes/acme/functions/Data_Cleanup";
    const problems = check(
      [`${folder}/registration.yaml`],
      [{ folder, id: "acme/Data_Cleanup", kind: "function" }],
    );
    expect(problems.some((p) => p.includes('node "Data_Cleanup"'))).toBe(true);
  });

  it("fails a loose file in a kind folder", () => {
    expect(check([...files, "nodes/acme/functions/notes.md"])).toEqual([
      expect.stringContaining("use nodes/<publisher>/functions/<name>/"),
    ]);
  });

  it("fails a node whose kind belongs in another kind folder", () => {
    expect(check(files, [{ ...kinded, kind: "agent" }])).toEqual([
      "nodes/acme/functions/data-cleanup/ holds a node of kind agent, which belongs in nodes/acme/agents/data-cleanup/",
    ]);
  });

  it("fails a node whose kind is not known", () => {
    expect(check(files, [{ ...kinded, kind: undefined }])).toEqual([
      expect.stringContaining("has no kind"),
    ]);
  });

  it("fails a node that also has a folder in a second kind folder", () => {
    const folder = "nodes/acme/agents/data-cleanup";
    expect(
      check(
        [...files, `${folder}/registration.yaml`],
        [kinded, { folder, id: "acme/data-cleanup", kind: "agent" }],
      ),
    ).toEqual([expect.stringContaining("and a node has one")]);
  });

  it("fails a path outside nodes/", () => {
    expect(check([...files, "other/acme/n/registration.yaml"])).toEqual([
      expect.stringContaining("not under nodes/"),
    ]);
  });

  it("fails a node folder with no registration.yaml", () => {
    expect(check([...files, "nodes/acme/functions/other/index.ts"])).toEqual([
      "nodes/acme/functions/other/ has no registration.yaml",
    ]);
  });

  it("fails an id that differs from the folder", () => {
    expect(check(files, [{ ...kinded, id: "acme/x" }])).toEqual([
      expect.stringContaining('has id "acme/x"'),
    ]);
    expect(check(files, [{ ...kinded, id: "acme/functions" }])).toEqual([
      expect.stringContaining('expected "acme/data-cleanup"'),
    ]);
    expect(check(files, [{ ...kinded, id: undefined }])).toEqual([
      expect.stringContaining("has id undefined"),
    ]);
  });

  it("fails a package id over 100 characters", () => {
    const name = "a".repeat(90);
    const folder = `nodes/acme/functions/${name}`;
    expect(
      check(
        [`${folder}/registration.yaml`],
        [{ folder, id: `acme/${name}`, kind: "function" }],
      ),
    ).toEqual([expect.stringContaining("over 100")]);
  });
});

describe("the nodes/ tree of this repo", () => {
  it("follows the publisher/node naming rule", () => {
    const paths = gitIn(ROOT, "ls-files", "-z", "nodes")
      .split("\0")
      .filter(Boolean);
    expect(paths.length).toBeGreaterThan(0);
    const folders = paths.flatMap((p) => {
      const node = parseNodePath(p);
      if (node?.file !== "registration.yaml") return [];
      const registration = asSourceRegistration(
        readFileSync(join(ROOT, p), "utf8"),
      );
      const files = paths
        .filter((other) => other.startsWith(`${node.folder}/`))
        .map((other) => other.slice(node.folder.length + 1));
      let kind: Kind | undefined;
      try {
        kind = resolveNodeKind(files, registration?.kind).kind;
      } catch {
        kind = undefined;
      }
      return [{ folder: node.folder, id: registration?.id, kind }];
    });
    expect(folders.length).toBeGreaterThan(0);
    expect(checkNodePaths(paths, folders)).toEqual([]);
  });

  it("keeps image and badge links out of each publisher README but nodes/uipath/", () => {
    const readmes = gitIn(ROOT, "ls-files", "-z", "nodes")
      .split("\0")
      .filter(
        (p) =>
          /^nodes\/[^/]+\/README\.md$/.test(p) &&
          p !== "nodes/uipath/README.md",
      );
    for (const path of readmes) {
      expect(readFileSync(join(ROOT, path), "utf8"), path).not.toMatch(
        /!\[|<img|shields\.io/i,
      );
    }
  });
});
