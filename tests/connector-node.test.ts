import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import { kindFromFolder } from "../scripts/kind.ts";
import { PackRejected, packConnectorFolder } from "../scripts/pack-node.ts";
import { sourceFileProblem } from "../scripts/patterns.ts";
import { itLibrary } from "./helpers/library-only.ts";

const KEY = "custom-community-demo";
const dirs: string[] = [];
afterAll(() =>
  Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))),
);

async function folder(tree: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "connector-node-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(tree)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

const connector = (element = JSON.stringify({ key: KEY })) => ({
  "uipath-extensions.json": "{}",
  "registration.yaml": "id: acme/demo\n",
  "app/element/element.json": element,
  "app/element/element-metadata.json": JSON.stringify({ key: KEY }),
  "app/element/image.svg": "<svg/>",
  "app/element/v4/activities.json": "[]",
  "app/element/v4/scripts/Items.js": "x",
});

describe("connector source allow list", () => {
  it.each([
    "app/element/element.json",
    "app/element/element-metadata.json",
    "app/element/webhook.json",
    "app/element/image.svg",
    "app/element/v4/activities.json",
    "app/element/v4/objects/Items/metadata.json",
    "app/element/v4/scripts/Items.js",
  ])("allows %s", (path) => {
    expect(sourceFileProblem(path)).toBeUndefined();
  });

  it.each([
    "app/element/swagger.json",
    "app/element/objects.json",
    "app/element/activities.json",
    "app/element/hooks.svg",
    "app/element/icons/x.png",
    "app/element/v4/scripts/nested/Items.js",
    "app/element/v4/scripts/Items.ts",
    "app/element/v4/objects/Items/other.json",
  ])("refuses %s", (path) => {
    expect(sourceFileProblem(path)).toBeDefined();
  });
});

// TODO(connector-v3-cleanup): delete with the V3 format.
describe("V3 connector source allow list", () => {
  it.each([
    "app/element/standard-resources/items.json",
    "app/element/hooks/global-preRequest.js",
    "app/element/event-hooks/webhook-event.js",
  ])("allows %s", (path) => {
    expect(sourceFileProblem(path)).toBeUndefined();
  });

  it.each([
    "app/element/standard-resources/items.swagger.json",
    "app/element/standard-resources/items.swagger.unified.json",
    "app/element/hooks/.hidden.js",
  ])("refuses %s", (path) => {
    expect(sourceFileProblem(path)).toBeDefined();
  });
});

describe("kindFromFolder", () => {
  it("reads a folder with element.json as a connector", () => {
    expect(kindFromFolder(["app/element/element.json"])).toBe("connector");
  });

  it("refuses a connector that is also a function", () => {
    expect(() =>
      kindFromFolder(["app/element/element.json", "package.json"]),
    ).toThrow("a node is one kind");
  });
});

describe("packConnectorFolder", () => {
  it("zips app/element under periodic-<key>/ in code-unit order", async () => {
    const zip = await packConnectorFolder(await folder(connector()));
    expect(Object.keys(unzipSync(zip))).toEqual([
      `periodic-${KEY}/app/element/element-metadata.json`,
      `periodic-${KEY}/app/element/element.json`,
      `periodic-${KEY}/app/element/image.svg`,
      `periodic-${KEY}/app/element/v4/activities.json`,
      `periodic-${KEY}/app/element/v4/scripts/Items.js`,
    ]);
  });

  it("packs a key that carries a publisher suffix", async () => {
    const forkKey = "custom-community-demo_acme";
    const zip = await packConnectorFolder(
      await folder(connector(JSON.stringify({ key: forkKey }))),
    );
    expect(Object.keys(unzipSync(zip))).toContain(
      `periodic-${forkKey}/app/element/element.json`,
    );
  });

  it("refuses a key that is not a custom key", async () => {
    const dir = await folder(connector(JSON.stringify({ key: "design-x" })));
    await expect(packConnectorFolder(dir)).rejects.toThrow(PackRejected);
  });

  it("refuses element.json that is not JSON", async () => {
    await expect(
      packConnectorFolder(await folder(connector("{"))),
    ).rejects.toThrow(PackRejected);
  });

  it("packs the golden bytes the gate library packs", async () => {
    const dir = await folder({
      "uipath-extensions.json": "{}",
      "app/element/element.json": `{"key":"${KEY}"}`,
      "app/element/v4/activities.json": "[]",
    });
    const zip = await packConnectorFolder(dir);
    expect(createHash("sha256").update(zip).digest("hex")).toBe(
      "c9585e334392a2d6e998887e71045bc8e67cb14213d9a8c569f2584b5541d934",
    );
  });

  itLibrary(
    "fails connector-package in the real library for a zip with the same listing but other bytes",
    async () => {
      const library = await import(
        pathToFileURL(
          join(
            process.env.GATE_LIBRARY_DIR as string,
            "packages/gates/dist/index.js",
          ),
        ).href
      );
      const dir = await folder(connector());
      const good = await packConnectorFolder(dir);
      const entries = unzipSync(good);
      const reordered = zipSync(
        Object.fromEntries(Object.entries(entries).reverse()),
      );
      const packageStatus = async (archive: Uint8Array) =>
        (
          await library.runConnectorGates(
            { rootDir: dir, mode: "source", archive, expectedVersion: "1.0.0" },
            "test",
          )
        ).results.find((r: { id: string }) => r.id === "connector-package")
          ?.status;
      expect(await packageStatus(good)).toBe("pass");
      expect(await packageStatus(reordered)).toBe("fail");
    },
  );

  itLibrary("packs the same bytes as the gate library", async () => {
    const library = await import(
      pathToFileURL(
        join(
          process.env.GATE_LIBRARY_DIR as string,
          "packages/gates/dist/index.js",
        ),
      ).href
    );
    const dir = await folder(connector());
    const { files } = await library.readConnectorFiles(dir);
    expect(await packConnectorFolder(dir)).toEqual(
      library.packConnector(files, KEY),
    );
  });
});
