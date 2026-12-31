import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { run } from "../scripts/exec.ts";

describe("run", () => {
  it("returns stdout of a successful command", async () => {
    expect(await run("node", ["-e", "process.stdout.write('hi')"])).toEqual({
      code: 0,
      stdout: "hi",
      stderr: "",
    });
  });

  it("returns the exit code and stderr of a failing command", async () => {
    const result = await run("node", [
      "-e",
      "process.stderr.write('bad');process.exit(3)",
    ]);
    expect(result).toMatchObject({ code: 3, stderr: "bad" });
  });

  it("reports a command that cannot start as code 1 with the reason", async () => {
    const result = await run("definitely-not-a-command-xyz", []);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ENOENT");
  });

  it("fails a timed-out command even when it handles SIGTERM and exits 0", async () => {
    const result = await run(
      "node",
      [
        "-e",
        "process.on('SIGTERM',()=>process.exit(0));process.stdout.write('ready');setInterval(()=>{},1000)",
      ],
      { timeout: 3000 },
    );
    expect(result).toMatchObject({ code: 1, stdout: "ready" });
    expect(result.stderr).not.toBe("");
  }, 15_000);

  it("fails a timed-out command that ignores SIGTERM instead of hanging", async () => {
    const result = await run(
      "node",
      [
        "-e",
        "process.on('SIGTERM',()=>{});process.stdout.write('ready');setInterval(()=>{},1000)",
      ],
      { timeout: 3000 },
    );
    expect(result).toMatchObject({ code: 1, stdout: "ready" });
  }, 15_000);
});

describe("isEntryPoint", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "entry-point-")));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const execUrl = pathToFileURL(
    fileURLToPath(new URL("../scripts/exec.ts", import.meta.url)),
  ).href;
  mkdirSync(join(scratch, "real"));
  writeFileSync(
    join(scratch, "real", "entry.mjs"),
    `import { isEntryPoint } from ${JSON.stringify(execUrl)};\nprocess.stdout.write(String(isEntryPoint(import.meta.url)));\n`,
  );
  symlinkSync(join(scratch, "real"), join(scratch, "linked"));

  const entry = (dir: string, ...flags: string[]) =>
    run(process.execPath, [
      "--experimental-strip-types",
      ...flags,
      join(scratch, dir, "entry.mjs"),
    ]);

  it("is true when the script is run by its real path", async () => {
    expect(await entry("real")).toMatchObject({ code: 0, stdout: "true" });
  });

  it("is true when the script is run through a symlinked path", async () => {
    expect(await entry("linked")).toMatchObject({ code: 0, stdout: "true" });
  });

  it("is true through a symlinked path when Node keeps the symlink", async () => {
    expect(await entry("linked", "--preserve-symlinks-main")).toMatchObject({
      code: 0,
      stdout: "true",
    });
  });
});
