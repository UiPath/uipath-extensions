import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { KIND_FOLDER_NAMES, KIND_FOLDERS } from "../scripts/node-path.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const folders = KIND_FOLDER_NAMES.flatMap((kind) => {
  const dir = join("nodes", "uipath", kind);
  if (!existsSync(join(ROOT, dir))) return [];
  return readdirSync(join(ROOT, dir), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name));
});

describe("the nodes UiPath owns", () => {
  it("are found", () => {
    expect(folders.length).toBeGreaterThan(0);
  });

  describe.each(folders)("%s", (folder) => {
    it("carries the Apache 2.0 text of the repository LICENSE", () => {
      expect(read(join(folder, "LICENSE"))).toBe(read("LICENSE"));
    });

    it("names Apache-2.0 in its manifest", () => {
      const manifest = JSON.parse(read(join(folder, "uipath-extensions.json")));
      expect(manifest.license).toBe("Apache-2.0");
    });

    if (folder.startsWith(join("nodes", "uipath", KIND_FOLDERS.connector))) {
      return;
    }

    it("names Apache-2.0 in its package manifest", () => {
      const manifests = ["package.json", "pyproject.toml"]
        .map((name) => join(folder, name))
        .filter((path) => existsSync(join(ROOT, path)));
      expect(manifests).not.toEqual([]);
      for (const path of manifests) {
        if (path.endsWith("package.json")) {
          expect(JSON.parse(read(path)).license).toBe("Apache-2.0");
        } else {
          expect(read(path)).toMatch(/^license = "Apache-2\.0"$/m);
        }
      }
    });
  });
});
