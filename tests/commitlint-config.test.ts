import { describe, expect, it } from "vitest";

const { default: config } = (await import(
  new URL("../commitlint.config.mjs", import.meta.url).href
)) as { default: { ignores: ((message: string) => boolean)[] } };

const ignored = (message: string) =>
  config.ignores.some((ignores) => ignores(message));

describe("commitlint ignores", () => {
  it.each([
    "Register acme/data-cleanup",
    "Register acme/data-cleanup 1.2.0",
    "Register acme/data-cleanup 1.2.0-rc.1+build.5",
    "feat(index): list acme/data-cleanup 1.2.0",
    "feat(index): list acme/data-cleanup 1.2.0-rc.1+build.5",
    "chore(deps-dev): Bump @biomejs/biome",
  ])("skips the machine title %s", (title) => {
    expect(ignored(title)).toBe(true);
  });

  it.each([
    "Approve foo/bar 1.2.0",
    "Register foo/bar now",
    "Register foo/bar 1.2",
    "Register foo/bar 1.2.0 now",
    "feat(index): list foo/bar now",
    "feat(index): list foo/bar 1.2",
    "feat(index): list foo/bar 1.2.0 now",
    "fix: subject",
  ])("does not skip %s", (title) => {
    expect(ignored(title)).toBe(false);
  });
});
