import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GIT_FIXTURE_TIMEOUT_MS, gitIn } from "./helpers/git-fixture.ts";

describe("gitIn", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "git-fixture-")));
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  it(
    "works on the repository of its folder, not the one an inherited GIT_DIR names",
    () => {
      const own = join(scratch, "own");
      const other = join(scratch, "other");
      gitIn(scratch, "init", "-q", own);
      gitIn(scratch, "init", "-q", other);
      vi.stubEnv("GIT_DIR", join(other, ".git"));

      expect(realpathSync(gitIn(own, "rev-parse", "--absolute-git-dir"))).toBe(
        join(own, ".git"),
      );
    },
    GIT_FIXTURE_TIMEOUT_MS,
  );
});
