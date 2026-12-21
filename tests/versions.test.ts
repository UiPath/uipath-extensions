import { describe, expect, it } from "vitest";
import {
  compareVersions,
  isVersion,
  parseVersion,
  precedenceKey,
} from "../scripts/versions.ts";

const ascending = [
  "0.9.9",
  "1.0.0-0",
  "1.0.0-1",
  "1.0.0-2",
  "1.0.0-10",
  "1.0.0-a",
  "1.0.0-alpha",
  "1.0.0-alpha.1",
  "1.0.0-alpha.beta",
  "1.0.0-beta",
  "1.0.0-beta.2",
  "1.0.0-beta.11",
  "1.0.0-rc.1",
  "1.0.0-Z",
  "1.0.0",
  "1.0.1",
  "1.9.0",
  "1.10.0",
  "2.0.0",
  "2.1.0",
  "2.1.1",
];

const pairs = ascending.flatMap((low, i) =>
  ascending.slice(i + 1).map((high) => [low, high] as const),
);

describe("compareVersions", () => {
  it.each(pairs)("orders %s before %s", (low, high) => {
    expect(Math.sign(compareVersions(low, high))).toBe(-1);
    expect(Math.sign(compareVersions(high, low))).toBe(1);
  });

  it.each(ascending)("treats %s as equal to itself", (version) => {
    expect(compareVersions(version, version)).toBe(0);
  });

  it("compares numeric identifiers as numbers beyond the safe integer range", () => {
    const low = "1.0.0-99999999999999999999";
    const high = "1.0.0-100000000000000000000";
    expect(Math.sign(compareVersions(low, high))).toBe(-1);
    expect(Math.sign(compareVersions(high, low))).toBe(1);
  });

  it("orders prerelease identifiers without case", () => {
    expect(Math.sign(compareVersions("1.0.0-RC.1", "1.0.0-beta"))).toBe(1);
    expect(Math.sign(compareVersions("1.0.0-beta", "1.0.0-RC.1"))).toBe(-1);
    expect(compareVersions("1.0.0-RC.1", "1.0.0-rc.1")).toBe(0);
  });

  it("ignores build metadata", () => {
    expect(compareVersions("1.0.0+a", "1.0.0+b")).toBe(0);
    expect(compareVersions("1.0.0-rc.1+a", "1.0.0-rc.1")).toBe(0);
    expect(Math.sign(compareVersions("1.0.0-rc.1+z", "1.0.0+a"))).toBe(-1);
  });

  it.each([
    ["not-a-version", "1.0.0", "not-a-version"],
    ["1.0.0", "1.0", "1.0"],
    ["01.0.0", "1.0.0", "01.0.0"],
  ])("rejects %s against %s", (a, b, bad) => {
    expect(() => compareVersions(a, b)).toThrow(`not a version: ${bad}`);
  });
});

describe("parseVersion and isVersion", () => {
  it("splits the core numbers and the prerelease identifiers", () => {
    expect(parseVersion("1.2.3-alpha.1+build.5")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ["alpha", "1"],
    });
    expect(parseVersion("10.20.30")).toEqual({
      major: 10,
      minor: 20,
      patch: 30,
      prerelease: [],
    });
  });

  it.each([
    "1.2",
    "v1.2.3",
    "01.2.3",
    "1.2.3-01",
    "1.2.3-",
    "1.2.3+",
    "1.2.3-a..b",
    "9007199254740993.0.0",
    "",
  ])("rejects %j", (text) => {
    expect(parseVersion(text)).toBeUndefined();
    expect(isVersion(text)).toBe(false);
  });

  it("rejects a value that is not a string", () => {
    expect(isVersion(1)).toBe(false);
    expect(isVersion(undefined)).toBe(false);
  });
});

describe("precedenceKey", () => {
  it("drops the build metadata and nothing else", () => {
    expect(precedenceKey("1.2.3-rc.1+build.5")).toBe("1.2.3-rc.1");
    expect(precedenceKey("1.2.3")).toBe("1.2.3");
  });

  it("ignores case, as NuGet does", () => {
    expect(precedenceKey("1.0.0-RC.1")).toBe(precedenceKey("1.0.0-rc.1"));
  });
});
