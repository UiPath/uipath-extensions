import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Run } from "../scripts/exec.ts";
import { createLicenseScanner } from "../scripts/license-scan.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "license-scan-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const lockfile = (packages: Record<string, unknown>) =>
  writeFile(join(dir, "package-lock.json"), JSON.stringify({ packages }));
const registry = (docs: Record<string, unknown>) => {
  const urls: string[] = [];
  return {
    urls,
    getJson: async (url: string) => {
      urls.push(url);
      return docs[url];
    },
  };
};
const audit =
  (stdout: string, code = 0): Run =>
  async () => ({ code, stdout, stderr: "boom" });
const clean = audit(JSON.stringify({ vulnerabilities: {} }));

describe("licenses", () => {
  it("reads every license shape and dedupes name@version", async () => {
    await lockfile({
      "": { name: "root", version: "1.0.0" },
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b": { version: "2.0.0" },
      "node_modules/c": { version: "3.0.0" },
      "node_modules/d": { version: "4.0.0" },
      "node_modules/x/node_modules/a": { version: "1.0.0" },
      "node_modules/@s/e": { version: "5.0.0" },
    });
    const { getJson, urls } = registry({
      "https://registry.npmjs.org/a/1.0.0": { license: "MIT" },
      "https://registry.npmjs.org/b/2.0.0": { license: { type: "ISC" } },
      "https://registry.npmjs.org/c/3.0.0": {
        licenses: [{ type: "MIT" }, { type: "Apache-2.0" }],
      },
      "https://registry.npmjs.org/d/4.0.0": {},
      "https://registry.npmjs.org/@s%2fe/5.0.0": { license: "0BSD" },
    });
    const scan = await createLicenseScanner(clean, getJson).scan(dir);
    expect(scan.licenses).toEqual([
      { name: "a", version: "1.0.0", license: "MIT" },
      { name: "b", version: "2.0.0", license: "ISC" },
      { name: "c", version: "3.0.0", license: "MIT OR Apache-2.0" },
      { name: "d", version: "4.0.0", license: "UNKNOWN" },
      { name: "@s/e", version: "5.0.0", license: "0BSD" },
    ]);
    expect(urls).toHaveLength(5);
  });

  const manyPackages = async (count: number) => {
    const names = Array.from({ length: count }, (_, i) => `p${i}`);
    await lockfile(
      Object.fromEntries(
        names.map((name) => [`node_modules/${name}`, { version: "1.0.0" }]),
      ),
    );
    return names;
  };

  it("limits concurrent registry lookups and keeps lockfile order", async () => {
    const names = await manyPackages(40);
    let inFlight = 0;
    let peak = 0;
    const getJson = async (url: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return { license: url };
    };
    const scan = await createLicenseScanner(clean, getJson).scan(dir);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(scan.licenses.map((l) => l.name)).toEqual(names);
  });

  it("stops starting lookups once one fails", async () => {
    await manyPackages(40);
    let calls = 0;
    const getJson = async () => {
      calls++;
      throw new Error("429");
    };
    await expect(
      createLicenseScanner(clean, getJson).scan(dir),
    ).rejects.toThrow("429");
    expect(calls).toBeLessThanOrEqual(8);
  });
});

describe("exempt packages", () => {
  const scanWith = async (
    packages: Record<string, unknown>,
    options: Parameters<typeof createLicenseScanner>[2],
  ) => {
    await lockfile(packages);
    const { getJson, urls } = registry({
      "https://registry.npmjs.org/a/1.0.0": { license: "MIT" },
    });
    const scan = await createLicenseScanner(clean, getJson, options).scan(dir);
    return { scan, urls };
  };

  it("skips an exempt name@version and looks up the same name at another version", async () => {
    const { scan, urls } = await scanWith(
      {
        "node_modules/a": { version: "1.0.0" },
        "node_modules/@uipath/coded-functions-js-sdk": { version: "0.6.11" },
        "node_modules/x/node_modules/@uipath/coded-functions-js-sdk": {
          version: "0.6.12",
        },
      },
      { exempt: ["@uipath/coded-functions-js-sdk@0.6.11"] },
    );
    expect(scan.licenses.map((l) => `${l.name}@${l.version}`)).toEqual([
      "a@1.0.0",
      "@uipath/coded-functions-js-sdk@0.6.12",
    ]);
    expect(urls).toContain(
      "https://registry.npmjs.org/@uipath%2fcoded-functions-js-sdk/0.6.12",
    );
    expect(urls).not.toContain(
      "https://registry.npmjs.org/@uipath%2fcoded-functions-js-sdk/0.6.11",
    );
  });
});

describe("vulnerabilities", () => {
  const scanWith = async (stdout: string, code = 1) => {
    await lockfile({});
    return createLicenseScanner(audit(stdout, code), registry({}).getJson).scan(
      dir,
    );
  };

  it("maps npm audit severities and advisory ids", async () => {
    const { vulnerabilities } = await scanWith(
      JSON.stringify({
        vulnerabilities: {
          a: {
            severity: "high",
            via: ["b", { url: "https://ghsa/1", source: 1 }],
          },
          b: { severity: "moderate", via: [{ source: 42 }] },
          c: { severity: "info", via: ["a"] },
          d: { severity: "surprise", via: [] },
        },
      }),
    );
    expect(vulnerabilities).toEqual([
      { id: "https://ghsa/1", package: "a", severity: "high" },
      { id: "42", package: "b", severity: "moderate" },
      { id: "c", package: "c", severity: "low" },
      { id: "d", package: "d", severity: "critical" },
    ]);
  });

  it("throws when npm audit prints no JSON", async () => {
    await expect(scanWith("not json")).rejects.toThrow(
      "npm audit gave no JSON: boom",
    );
  });

  it.each([
    [
      "a JSON error object",
      '{"error":{"code":"ENOTFOUND"}}',
      "npm audit failed",
    ],
    [
      "an error beside vulnerabilities",
      '{"error":{},"vulnerabilities":{}}',
      "npm audit failed",
    ],
    ["an empty object", "{}", "no vulnerabilities object"],
    ["null", "null", "npm audit failed"],
    ["an array", "[]", "no vulnerabilities object"],
    [
      "an array of vulnerabilities",
      '{"vulnerabilities":[]}',
      "no vulnerabilities object",
    ],
  ])("rejects %s from a failed audit", async (_label, stdout, message) => {
    await expect(scanWith(stdout, 1)).rejects.toThrow(message);
  });
});
