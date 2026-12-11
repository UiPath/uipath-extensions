import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  genDocs,
  LIMITS_DOC,
  renderLimits,
  replaceLimits,
} from "../scripts/gen-docs.ts";

const START = "<!-- gate-limits:start -->";
const END = "<!-- gate-limits:end -->";

const limits = {
  labelLength: { value: 40, unit: "characters", what: "display.label" },
  tags: { value: 8, unit: "items", what: "a | b" },
} as const;

const TABLE = [
  "| Limit         | Applies to    | Maximum | Unit       |",
  "| ------------- | ------------- | ------- | ---------- |",
  "| `labelLength` | display.label | 40      | characters |",
  "| `tags`        | a \\| b        | 8       | items      |",
].join("\n");

const fakeLibrary = (indexSource: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "gen-docs-"));
  const dist = join(dir, "packages/gates/dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dist, "index.js"), indexSource);
  for (const file of ["manifest.js", "surface.js", "template.js"]) {
    writeFileSync(join(dist, file), "export {};");
  }
  return dir;
};

const docWith = (block: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "gen-docs-")), "doc.md");
  writeFileSync(path, `before\n\n${START}\n${block}\n${END}\n\nafter\n`);
  return path;
};

describe("the generated gate limits table", () => {
  it("has one padded row for each limit", () => {
    expect(renderLimits(limits)).toBe(TABLE);
  });

  it("replaces only the text between the markers", () => {
    expect(replaceLimits(`a\n${START}\nold\n${END}\nz`, "new")).toBe(
      `a\n${START}\n\nnew\n\n${END}\nz`,
    );
  });

  it.each([
    ["no markers", "text"],
    ["no end marker", `${START}\n`],
    ["an end before the start", `${END}\n${START}`],
    ["two start markers", `${START}\n${START}\n${END}`],
    ["two end markers", `${START}\n${END}\n${END}`],
    ["an extra end before a valid pair", `${END}\n${START}\n${END}`],
  ])("rejects %s", (_name, doc) => {
    expect(() => replaceLimits(doc, "new")).toThrow("must hold one");
  });

  it("has its markers in the committed doc", () => {
    const doc = readFileSync(LIMITS_DOC, "utf8");
    expect(() => replaceLimits(doc, "")).not.toThrow();
  });
});

describe("gen-docs", () => {
  let library: string;
  beforeAll(() => {
    library = fakeLibrary(
      `export const GATE_LIMITS = ${JSON.stringify(limits)};`,
    );
  });

  it("fails the check on a stale table and leaves the doc alone", async () => {
    const doc = docWith(TABLE.replace("40", "41"));
    const before = readFileSync(doc, "utf8");
    await expect(genDocs(true, library, doc)).rejects.toThrow(
      "npm run docs:gen",
    );
    expect(readFileSync(doc, "utf8")).toBe(before);
  });

  it("writes the table, and the check then passes", async () => {
    const doc = docWith("stale");
    await genDocs(false, library, doc);
    expect(readFileSync(doc, "utf8")).toBe(
      `before\n\n${START}\n\n${TABLE}\n\n${END}\n\nafter\n`,
    );
    await expect(genDocs(true, library, doc)).resolves.toBeUndefined();
  });

  it.each([
    ["no GATE_LIMITS", "export {};"],
    ["an empty GATE_LIMITS", "export const GATE_LIMITS = {};"],
  ])("fails on a library with %s", async (_name, source) => {
    await expect(
      genDocs(false, fakeLibrary(source), docWith("")),
    ).rejects.toThrow("exports no GATE_LIMITS");
  });

  it("fails without a library folder", async () => {
    await expect(genDocs(true, undefined, docWith(""))).rejects.toThrow(
      "set GATE_LIBRARY_DIR",
    );
  });
});
