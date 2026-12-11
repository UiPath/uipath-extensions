import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readNodeFiles } from "../scripts/registration.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "registration-layout-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

describe("readNodeFiles", () => {
  it("reads the registration of a node in each kind folder", async () => {
    await write({
      "nodes/acme/agents/data-cleanup/registration.yaml":
        "id: acme/data-cleanup\n",
      "nodes/acme/agents/data-cleanup/main.py": "",
      "nodes/acme/functions/slugify/registration.yaml": "id: acme/slugify\n",
      "nodes/acme/functions/slugify/functions/node.ts": "",
      "nodes/acme/connectors/crm/registration.yaml": "id: acme/crm\n",
      "nodes/acme/README.md": "",
    });
    expect([...(await readNodeFiles(root)).keys()].sort()).toEqual([
      "nodes/acme/agents/data-cleanup/registration.yaml",
      "nodes/acme/connectors/crm/registration.yaml",
      "nodes/acme/functions/slugify/registration.yaml",
    ]);
  });

  it.each([
    [
      "a node folder",
      {
        "nodes/acme/data-cleanup/registration.yaml": "id: acme/data-cleanup\n",
      },
    ],
    ["a folder with no registration", { "nodes/acme/docs/notes.md": "" }],
    [
      "a node folder next to the kind folder that holds the node",
      {
        "nodes/acme/functions/slugify/registration.yaml": "id: acme/slugify\n",
        "nodes/acme/slugify/registration.yaml": "id: acme/slugify\n",
      },
    ],
  ])("fails %s that sits under the publisher folder", async (_name, files) => {
    await write(files);
    await expect(readNodeFiles(root)).rejects.toThrow(
      /^nodes\/acme\/[a-z-]+\/ is not in a kind folder\. A node folder is nodes\/<publisher>\/<kind>\/<name>\/ with the kind folder functions, agents, connectors$/,
    );
  });

  it("fails a folder in a kind folder that has no registration", async () => {
    await write({ "nodes/acme/functions/slugify/package.json": "{}" });
    await expect(readNodeFiles(root)).rejects.toThrow(
      "nodes/acme/functions/slugify has no registration.yaml file",
    );
  });

  it("fails a registration file that sits loose in a kind folder", async () => {
    await write({ "nodes/acme/functions/slugify.yaml": "id: acme/slugify\n" });
    await expect(readNodeFiles(root)).rejects.toThrow(
      "nodes/acme/functions/slugify.yaml is not in a node folder",
    );
  });

  it("fails a symlink in a kind folder", async () => {
    await write({
      "nodes/acme/agents/data-cleanup/registration.yaml": "id: x\n",
    });
    await mkdir(join(root, "nodes/acme/functions"), { recursive: true });
    await symlink(
      join(root, "nodes/acme/agents/data-cleanup"),
      join(root, "nodes/acme/functions/slugify"),
    );
    await expect(readNodeFiles(root)).rejects.toThrow(
      "nodes/acme/functions/slugify must not be a symlink",
    );
  });

  it("fails a node that keeps a flat file next to its folder in a kind folder", async () => {
    await write({
      "nodes/acme/functions/slugify/registration.yaml": "id: acme/slugify\n",
      "nodes/acme/slugify.yaml": "id: acme/slugify\n",
    });
    await expect(readNodeFiles(root)).rejects.toThrow(
      "nodes/acme/slugify.yaml and nodes/acme/functions/slugify/ both exist",
    );
  });
});
