import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEMPLATE = fileURLToPath(
  new URL("../.github/PULL_REQUEST_TEMPLATE.md", import.meta.url),
);

describe("the pull request template", () => {
  it("has the one Node id line and the one Version line that sdk publish fills", async () => {
    const lines = (await readFile(TEMPLATE, "utf8")).split("\n");
    expect(lines.filter((line) => /^Node id\b.*:\s*$/.test(line))).toHaveLength(
      1,
    );
    expect(lines.filter((line) => /^Version:\s*$/.test(line))).toHaveLength(1);
  });
});
