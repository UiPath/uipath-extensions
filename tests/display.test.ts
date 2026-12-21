import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type Display,
  displayFromManifest,
  displayShape,
  MAX_DESCRIPTION_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_MANIFEST_BYTES,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  readNupkgManifest,
} from "../scripts/display.ts";
import { type ExecResult, type Run, run } from "../scripts/exec.ts";
import { MAX_PNG_ICON_BYTES } from "../scripts/icon.ts";
import { loadLibrary } from "../scripts/library.ts";
import { LIBRARY_PIN_FILE, parseLibraryPin } from "../scripts/library-pin.ts";
import { describeLibrary, LIBRARY_DIR } from "./helpers/library-only.ts";
import {
  NODE_DISPLAY,
  NODE_MANIFEST,
  nupkgEntries,
  zipOf,
} from "./helpers/nupkg.ts";

const dirs: string[] = [];
afterAll(() =>
  Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))),
);

async function writeNupkg(entries: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "display-"));
  dirs.push(dir);
  const path = join(dir, "node.nupkg");
  await writeFile(path, zipOf(entries));
  return path;
}

const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });
const failed = (code: number): ExecResult => ({
  code,
  stdout: "",
  stderr: "boom",
});

function fakeUnzip(options: { listing: ExecResult; content?: ExecResult }): {
  run: Run;
  calls: string[][];
} {
  const calls: string[][] = [];
  const fake: Run = async (command, args) => {
    calls.push([command, ...args]);
    if (command !== "unzip") throw new Error(`unexpected command ${command}`);
    return args[0] === "-Z1" ? options.listing : (options.content ?? ok("{}"));
  };
  return { run: fake, calls };
}

const MANIFEST_TEXT = JSON.stringify(NODE_MANIFEST);

describe("readNupkgManifest with a real zip", () => {
  it("reads the manifest that a real nupkg stores under content/", async () => {
    const path = await writeNupkg(nupkgEntries(NODE_MANIFEST));
    expect(await readNupkgManifest(run, path)).toEqual(NODE_MANIFEST);
  });

  it("reads a manifest stored at the root of the package", async () => {
    const path = await writeNupkg(
      nupkgEntries(NODE_MANIFEST, "uipath-extensions.json"),
    );
    expect(await readNupkgManifest(run, path)).toEqual(NODE_MANIFEST);
  });

  it("refuses a root copy next to a content/ copy", async () => {
    const path = await writeNupkg({
      ...nupkgEntries(NODE_MANIFEST),
      "uipath-extensions.json": JSON.stringify({ display: { label: "x" } }),
    });
    await expect(readNupkgManifest(run, path)).rejects.toThrow(
      "exactly one uipath-extensions.json, found 2",
    );
  });

  it("refuses a package with no manifest", async () => {
    const path = await writeNupkg({ "package.json": "{}" });
    await expect(readNupkgManifest(run, path)).rejects.toThrow(
      "exactly one uipath-extensions.json, found 0",
    );
  });

  it("does not take a manifest from a nested folder", async () => {
    const path = await writeNupkg({
      "content/functions/uipath-extensions.json": MANIFEST_TEXT,
    });
    await expect(readNupkgManifest(run, path)).rejects.toThrow("found 0");
  });

  it("fails when the file is not a zip", async () => {
    const dir = await mkdtemp(join(tmpdir(), "display-"));
    dirs.push(dir);
    const path = join(dir, "node.nupkg");
    await writeFile(path, "nupkg bytes");
    await expect(readNupkgManifest(run, path)).rejects.toThrow(
      /unzip exited with code [1-9]/,
    );
  });
});

describe("readNupkgManifest with a fake unzip", () => {
  it("lists the entries and then reads the one manifest entry", async () => {
    const { run: fake, calls } = fakeUnzip({
      listing: ok("[Content_Types].xml\ncontent/uipath-extensions.json\n"),
      content: ok(MANIFEST_TEXT),
    });
    expect(await readNupkgManifest(fake, "/p/node.nupkg")).toEqual(
      NODE_MANIFEST,
    );
    expect(calls).toEqual([
      ["unzip", "-Z1", "/p/node.nupkg"],
      ["unzip", "-p", "/p/node.nupkg", "content/uipath-extensions.json"],
    ]);
  });

  it("refuses two entries that normalize to the manifest", async () => {
    const { run: fake, calls } = fakeUnzip({
      listing: ok("uipath-extensions.json\ncontent/uipath-extensions.json\n"),
    });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      "found 2",
    );
    expect(calls).toHaveLength(1);
  });

  it("refuses a listing with no manifest entry", async () => {
    const { run: fake } = fakeUnzip({
      listing: ok("content/other.json\ncontent/uipath-extensions.json.bak\n"),
    });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      "found 0",
    );
  });

  it("refuses output over 65536 bytes, counted in bytes and not characters", async () => {
    const wide = "é".repeat(MAX_MANIFEST_BYTES / 2 + 1);
    expect(wide.length).toBeLessThan(MAX_MANIFEST_BYTES);
    expect(Buffer.byteLength(wide)).toBeGreaterThan(MAX_MANIFEST_BYTES);
    const { run: fake } = fakeUnzip({
      listing: ok("content/uipath-extensions.json\n"),
      content: ok(wide),
    });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      "is larger than 65536 bytes",
    );
  });

  it("accepts output of exactly 65536 bytes", async () => {
    const padding = "a".repeat(MAX_MANIFEST_BYTES - '{"p":""}'.length);
    const text = `{"p":"${padding}"}`;
    expect(Buffer.byteLength(text)).toBe(MAX_MANIFEST_BYTES);
    const { run: fake } = fakeUnzip({
      listing: ok("content/uipath-extensions.json\n"),
      content: ok(text),
    });
    expect(await readNupkgManifest(fake, "/p/node.nupkg")).toEqual({
      p: padding,
    });
  });

  it("throws with the exit code when unzip fails to list", async () => {
    const { run: fake } = fakeUnzip({ listing: failed(9) });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      "unzip exited with code 9",
    );
  });

  it("throws with the exit code when unzip fails to read the entry", async () => {
    const { run: fake } = fakeUnzip({
      listing: ok("content/uipath-extensions.json\n"),
      content: failed(2),
    });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      "unzip exited with code 2",
    );
  });

  it.each([
    ["text that is not JSON", "not json", "is not valid JSON"],
    ["an array", "[]", "must be a JSON object"],
    ["null", "null", "must be a JSON object"],
  ])("refuses %s", async (_label, content, message) => {
    const { run: fake } = fakeUnzip({
      listing: ok("content/uipath-extensions.json\n"),
      content: ok(content),
    });
    await expect(readNupkgManifest(fake, "/p/node.nupkg")).rejects.toThrow(
      message,
    );
  });
});

describe("displayFromManifest", () => {
  it("builds the display and the tags from a packed manifest", () => {
    expect(displayFromManifest(NODE_MANIFEST)).toEqual(NODE_DISPLAY);
  });

  it("leaves out the icon path and keeps only the six display keys", () => {
    const found = displayFromManifest(NODE_MANIFEST) as Display;
    expect(Object.keys(found)).toEqual([
      "label",
      "description",
      "tags",
      "iconBackground",
      "iconBackgroundDark",
      "iconColor",
    ]);
    expect(Object.keys(NODE_MANIFEST.display)).toContain("icon");
  });

  it("leaves out a color the author did not set", () => {
    const manifest = {
      display: { label: "A", description: "B", icon: "assets/icon.png" },
      tags: [],
    };
    expect(displayFromManifest(manifest)).toEqual({
      label: "A",
      description: "B",
      tags: [],
    });
  });

  it("uses no tags when the manifest has none", () => {
    expect(
      displayFromManifest({ display: { label: "A", description: "B" } }),
    ).toEqual({ label: "A", description: "B", tags: [] });
  });

  it("returns nothing for an old-shape manifest with no display key", () => {
    expect(
      displayFromManifest({
        id: "acme/data-cleanup",
        displayName: "Data Cleanup",
        summary: "Trim one record.",
        category: "text",
        appearance: { color: "#fff" },
      }),
    ).toBeUndefined();
  });

  const label = (value: unknown) => ({
    display: { label: value, description: "B" },
    tags: [],
  });
  it.each([
    [
      "a label over 40 characters",
      label("x".repeat(41)),
      "display.label must be 1 to 40 characters",
    ],
    ["an empty label", label(""), "display.label must be 1 to 40 characters"],
    ["a blank label", label("   "), "display.label must be 1 to 40 characters"],
    [
      "a label that is not a string",
      label(7),
      "display.label must be 1 to 40 characters",
    ],
    [
      "markup in the label",
      label("<b>x</b>"),
      'display.label must not contain "<" or ">"',
    ],
    [
      "a description over 200 characters",
      { display: { label: "A", description: "x".repeat(201) }, tags: [] },
      "display.description must be 1 to 200 characters",
    ],
    [
      "markup in the description",
      { display: { label: "A", description: "a > b" }, tags: [] },
      'display.description must not contain "<" or ">"',
    ],
    [
      "a color that is not #RRGGBB",
      {
        display: { label: "A", description: "B", iconColor: "#FFF" },
        tags: [],
      },
      "display.iconColor must be a #RRGGBB color",
    ],
    [
      "a null color",
      {
        display: { label: "A", description: "B", iconBackground: null },
        tags: [],
      },
      "display.iconBackground must be a #RRGGBB color",
    ],
    [
      "more than 8 tags",
      {
        display: { label: "A", description: "B" },
        tags: Array.from({ length: 9 }, (_, i) => `t${i}`),
      },
      "display.tags must be an array of at most 8 items",
    ],
    [
      "tags that are not an array",
      { display: { label: "A", description: "B" }, tags: "text" },
      "display.tags must be an array",
    ],
    [
      "a tag with an uppercase letter",
      { display: { label: "A", description: "B" }, tags: ["Text"] },
      "display.tags[0] must be 1 to 24 characters",
    ],
    [
      "a tag over 24 characters",
      { display: { label: "A", description: "B" }, tags: ["a".repeat(25)] },
      "display.tags[0] must be 1 to 24 characters",
    ],
    [
      "a tag with a double hyphen",
      { display: { label: "A", description: "B" }, tags: ["a--b"] },
      "display.tags[0] must be 1 to 24 characters",
    ],
    [
      "a display that is not an object",
      { display: "Data Cleanup", tags: [] },
      "display must be an object",
    ],
    [
      "a null display",
      { display: null, tags: [] },
      "display must be an object",
    ],
  ])("throws for %s", (_label, manifest, problem) => {
    expect(() => displayFromManifest(manifest)).toThrow(
      `uipath-extensions.json display is invalid: ${problem}`,
    );
  });

  it("names only the first problem", () => {
    expect(() =>
      displayFromManifest({
        display: { label: "", description: "" },
        tags: [],
      }),
    ).toThrow(/^uipath-extensions\.json display is invalid: [^\n]*$/);
  });

  it("accepts values at the limits", () => {
    const manifest = {
      display: {
        label: "x".repeat(MAX_LABEL_LENGTH),
        description: "y".repeat(MAX_DESCRIPTION_LENGTH),
      },
      tags: Array.from({ length: MAX_TAGS }, () => "a".repeat(MAX_TAG_LENGTH)),
    };
    expect(displayFromManifest(manifest)?.tags).toHaveLength(MAX_TAGS);
  });
});

describe("displayShape", () => {
  const valid = { label: "A", description: "B", tags: [] };

  it("accepts a display that holds only the allowed keys", () => {
    expect(displayShape(valid)).toEqual([]);
    expect(displayShape(NODE_DISPLAY)).toEqual([]);
  });

  it("accepts an icon object with a path and a sha256", () => {
    const icon = {
      path: "icons/acme/data-cleanup/0.1.0.png",
      sha256: "a".repeat(64),
    };
    expect(displayShape({ ...valid, icon })).toEqual([]);
  });

  it("never copies the manifest's own icon string into the display", () => {
    const found = displayFromManifest(NODE_MANIFEST) as Display;
    expect(found).not.toHaveProperty("icon");
    expect(displayShape(found)).toEqual([]);
  });

  it.each([
    ["an unexpected key", { ...valid, extra: "x" }, "extra"],
    [
      "an icon that is the author's string",
      { ...valid, icon: "assets/icon.png" },
      "display.icon must be an object",
    ],
    ["a null icon", { ...valid, icon: null }, "display.icon must be an object"],
    [
      "an icon with no sha256",
      { ...valid, icon: { path: "icons/a/b/1.0.0.png" } },
      "display.icon must be an object",
    ],
    [
      "an icon with no path",
      { ...valid, icon: { sha256: "a".repeat(64) } },
      "display.icon must be an object",
    ],
    [
      "an icon with a third key",
      {
        ...valid,
        icon: { path: "icons/a/b/1.0.0.png", sha256: "a".repeat(64), x: 1 },
      },
      "display.icon must be an object",
    ],
    [
      "an icon with an uppercase sha256",
      {
        ...valid,
        icon: { path: "icons/a/b/1.0.0.png", sha256: "A".repeat(64) },
      },
      "display.icon must be an object",
    ],
    [
      "an icon with an empty path",
      { ...valid, icon: { path: "", sha256: "a".repeat(64) } },
      "display.icon must be an object",
    ],
    ["a nested object", { ...valid, extra: { a: 1 } }, "extra"],
    ["no tags", { label: "A", description: "B" }, "display.tags"],
    ["a non-string tag", { ...valid, tags: [1] }, "display.tags[0]"],
    ["no label", { description: "B", tags: [] }, "display.label"],
    ["an array", [valid], "display must be an object"],
    ["null", null, "display must be an object"],
    ["a string", "x", "display must be an object"],
  ])("rejects %s", (_label, value, problem) => {
    expect(displayShape(value).join("\n")).toContain(problem);
  });
});

describeLibrary("the display limits against the pinned gate library", () => {
  type Problems = (manifest: { display?: unknown; tags?: unknown }) => string[];
  const load = async () =>
    (await loadLibrary(LIBRARY_DIR as string)) as unknown as Record<
      string,
      unknown
    > & { displayProblems: Problems };

  it("pins the version that the built library reports", async () => {
    const pin = parseLibraryPin(await readFile(LIBRARY_PIN_FILE, "utf8"));
    const manifest = JSON.parse(
      await readFile(
        join(LIBRARY_DIR as string, "packages", "gates", "package.json"),
        "utf8",
      ),
    ) as { version?: unknown };
    expect(pin.version).toBe(manifest.version);
  });

  it("exports the same limit constants as this repo", async () => {
    const library = await load();
    expect({
      MAX_LABEL_LENGTH: library.MAX_LABEL_LENGTH,
      MAX_DESCRIPTION_LENGTH: library.MAX_DESCRIPTION_LENGTH,
      MAX_TAGS: library.MAX_TAGS,
      MAX_TAG_LENGTH: library.MAX_TAG_LENGTH,
      MAX_ICON_BYTES: library.MAX_ICON_BYTES,
    }).toEqual({
      MAX_LABEL_LENGTH,
      MAX_DESCRIPTION_LENGTH,
      MAX_TAGS,
      MAX_TAG_LENGTH,
      MAX_ICON_BYTES: MAX_PNG_ICON_BYTES,
    });
  });

  const pass = { label: "A", description: "B" };
  const tagsOf = (tag: string, count = 1) =>
    Array.from({ length: count }, () => tag);
  it.each([
    ["a plain display", pass, []],
    ["a label at the limit", { ...pass, label: "x".repeat(40) }, []],
    ["a label over the limit", { ...pass, label: "x".repeat(41) }, []],
    [
      "a description at the limit",
      { ...pass, description: "y".repeat(200) },
      [],
    ],
    [
      "a description over the limit",
      { ...pass, description: "y".repeat(201) },
      [],
    ],
    ["markup in the label", { ...pass, label: "a<b" }, []],
    ["markup in the description", { ...pass, description: "a>b" }, []],
    ["a blank label", { ...pass, label: "  " }, []],
    ["a good color", { ...pass, iconColor: "#0b5cAD" }, []],
    ["a short color", { ...pass, iconColor: "#FFF" }, []],
    ["a color without a hash", { ...pass, iconBackground: "E8F1FF" }, []],
    ["a bad dark color", { ...pass, iconBackgroundDark: "#12345G" }, []],
    ["8 tags", pass, tagsOf("a", 8)],
    ["9 tags", pass, tagsOf("a", 9)],
    ["a tag at the limit", pass, tagsOf("a".repeat(24))],
    ["a tag over the limit", pass, tagsOf("a".repeat(25))],
    ["an uppercase tag", pass, ["Text"]],
    ["a tag with a double hyphen", pass, ["a--b"]],
    ["a tag that starts with a hyphen", pass, ["-a"]],
    ["a tag with a digit", pass, ["v2-beta"]],
    ["an empty tag", pass, [""]],
  ])("agrees with the library on %s", async (_label, display, tags) => {
    const library = await load();
    const libraryOk =
      library.displayProblems({
        display: { ...display, icon: "assets/icon.png" },
        tags,
      }).length === 0;
    const idxOk = displayShape({ ...display, tags }).length === 0;
    expect(idxOk).toBe(libraryOk);
  });
});
