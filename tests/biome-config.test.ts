import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("..", import.meta.url));
const BAD = "export const x   =   1\n";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function lint(
  files: string[],
  extras: Record<string, string> = {},
): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "biome-config-"));
  dirs.push(dir);
  copyFileSync(join(repo, "biome.json"), join(dir, "biome.json"));
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), BAD);
  }
  for (const [file, content] of Object.entries(extras)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  const run = spawnSync(join(repo, "node_modules/.bin/biome"), ["check", "."], {
    cwd: dir,
    encoding: "utf8",
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

describe("biome.json", () => {
  it("does not read the node source folders that authors send", () => {
    const { status, out } = lint([
      "nodes/acme/functions/data-cleanup/src/node.ts",
      "nodes/acme/functions/data-cleanup/tsconfig.json",
    ]);
    expect(out).toContain("Checked");
    expect(out).not.toContain("nodes/acme/functions/data-cleanup");
    expect(status).toBe(0);
  });

  it("does not read the starter folder or its own biome.json", () => {
    const { status, out } = lint(["starter/functions/x.ts"], {
      "starter/biome.json": "{}",
    });
    expect(out).toContain("Checked");
    expect(out).not.toContain("nested root");
    expect(out).not.toContain("starter/functions");
    expect(status).toBe(0);
  });

  it("still reads the repository's own code", () => {
    const { status, out } = lint(["scripts/x.ts"]);
    expect(out).toContain("scripts/x.ts");
    expect(status).toBe(1);
  });
});
