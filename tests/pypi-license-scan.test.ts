import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPypiLicenseScanner } from "../scripts/pypi-license-scan.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pypi-scan-"));
  await writeFile(join(dir, "uv.lock"), "");
  await writeFile(join(dir, "pyproject.toml"), "pyproject");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const parseWith = (packages: unknown[]) => (text: string) =>
  text === "pyproject" ? { project: { name: "me" } } : { package: packages };

const REG = { registry: "https://pypi.org/simple" };
const pkg = (name: string, version = "1.0") => ({
  name,
  version,
  source: REG,
});
const meta = (
  name: string,
  info: unknown,
  version = "1.0",
): [string, unknown] => [
  `https://pypi.org/pypi/${name}/${version}/json`,
  { info },
];
const none = async (_url: string, body: unknown) => ({
  results: (body as { queries: unknown[] }).queries.map(() => ({})),
});

function scanner(
  packages: unknown[],
  docs: [string, unknown][],
  post: (url: string, body: unknown) => Promise<unknown> = none,
  exempt: string[] = [],
) {
  const map = new Map(docs);
  return createPypiLicenseScanner(async (url) => map.get(url), post, {
    exempt,
    parseToml: parseWith(packages),
  });
}

describe("pypi license scan", () => {
  it("maps license_expression", async () => {
    const s = scanner([pkg("a")], [meta("a", { license_expression: "MIT" })]);
    expect((await s.scan(dir)).licenses).toEqual([
      { name: "a", version: "1.0", license: "MIT" },
    ]);
  });

  it("maps an OSI classifier", async () => {
    const s = scanner(
      [pkg("a")],
      [meta("a", { classifiers: ["License :: OSI Approved :: MIT License"] })],
    );
    expect((await s.scan(dir)).licenses[0]?.license).toBe("MIT");
  });

  it("reports UNKNOWN for the generic BSD classifier and keeps an exact expression", async () => {
    const s = scanner(
      [pkg("a"), pkg("b")],
      [
        meta("a", { classifiers: ["License :: OSI Approved :: BSD License"] }),
        meta("b", {
          license_expression: "BSD-2-Clause",
          classifiers: ["License :: OSI Approved :: BSD License"],
        }),
      ],
    );
    expect((await s.scan(dir)).licenses.map((l) => l.license)).toEqual([
      "UNKNOWN",
      "BSD-2-Clause",
    ]);
  });

  it("takes a license field that is one SPDX id, not free text", async () => {
    const s = scanner(
      [pkg("a"), pkg("b")],
      [
        meta("a", { license: "Apache-2.0" }),
        meta("b", { license: "MIT License" }),
      ],
    );
    expect((await s.scan(dir)).licenses.map((l) => l.license)).toEqual([
      "Apache-2.0",
      "UNKNOWN",
    ]);
  });

  it.each(["UNKNOWN", "unknown"])(
    "falls back to the classifier when the license field is %s",
    async (license) => {
      const s = scanner(
        [pkg("a")],
        [
          meta("a", {
            license,
            classifiers: ["License :: OSI Approved :: MIT License"],
          }),
        ],
      );
      expect((await s.scan(dir)).licenses[0]?.license).toBe("MIT");
    },
  );

  it("uses an override for any version and still checks it with OSV", async () => {
    const queried: unknown[] = [];
    const map = new Map([meta("b", { license_expression: "MIT" })]);
    const s = createPypiLicenseScanner(
      async (url) => map.get(url),
      async (_url, body) => {
        queried.push(...(body as { queries: unknown[] }).queries);
        return none(_url, body);
      },
      {
        exempt: [],
        overrides: { UiPath_Core: "MIT" },
        parseToml: parseWith([pkg("uipath-core", "9.9"), pkg("b")]),
      },
    );
    expect((await s.scan(dir)).licenses).toEqual([
      { name: "uipath-core", version: "9.9", license: "MIT" },
      { name: "b", version: "1.0", license: "MIT" },
    ]);
    expect(queried).toHaveLength(2);
  });

  it("reports UNKNOWN without metadata", async () => {
    const s = scanner([pkg("a"), pkg("b")], [meta("a", {})]);
    const { licenses } = await s.scan(dir);
    expect(licenses.map((l) => l.license)).toEqual(["UNKNOWN", "UNKNOWN"]);
  });

  it("fails closed when OSV errors", async () => {
    const s = scanner([pkg("a")], [], async () => {
      throw new Error("osv 500");
    });
    await expect(s.scan(dir)).rejects.toThrow("osv 500");
  });

  it("fails closed on PyPI 503", async () => {
    const s = createPypiLicenseScanner(
      async () => {
        throw new Error("answered 503");
      },
      none,
      { exempt: [], parseToml: parseWith([pkg("a")]) },
    );
    await expect(s.scan(dir)).rejects.toThrow("503");
  });

  it("treats missing severity as critical", async () => {
    const s = scanner(
      [pkg("a")],
      [
        meta("a", { license_expression: "MIT" }),
        ["https://api.osv.dev/v1/vulns/GHSA-1", { id: "GHSA-1" }],
        [
          "https://api.osv.dev/v1/vulns/GHSA-2",
          { database_specific: { severity: "MODERATE" } },
        ],
      ],
      async () => ({
        results: [{ vulns: [{ id: "GHSA-1" }, { id: "GHSA-2" }] }],
      }),
    );
    expect((await s.scan(dir)).vulnerabilities).toEqual([
      { id: "GHSA-1", package: "a", severity: "critical", aliases: [] },
      { id: "GHSA-2", package: "a", severity: "moderate", aliases: [] },
    ]);
  });

  it("returns the OSV aliases of each vulnerability", async () => {
    const s = scanner(
      [pkg("a")],
      [
        meta("a", { license_expression: "MIT" }),
        [
          "https://api.osv.dev/v1/vulns/GHSA-1",
          { aliases: ["CVE-1", "PYSEC-1"] },
        ],
        ["https://api.osv.dev/v1/vulns/GHSA-2", { aliases: "PYSEC-2" }],
        ["https://api.osv.dev/v1/vulns/GHSA-3", { aliases: [3, "PYSEC-3"] }],
      ],
      async () => ({
        results: [
          { vulns: [{ id: "GHSA-1" }, { id: "GHSA-2" }, { id: "GHSA-3" }] },
        ],
      }),
    );
    expect(
      (await s.scan(dir)).vulnerabilities.map((v) => [v.id, v.aliases]),
    ).toEqual([
      ["GHSA-1", ["CVE-1", "PYSEC-1"]],
      ["GHSA-2", []],
      ["GHSA-3", ["PYSEC-3"]],
    ]);
  });

  it("skips exempt entries", async () => {
    const s = scanner(
      [pkg("a"), pkg("b")],
      [meta("b", { license_expression: "MIT" })],
      none,
      ["a@1.0"],
    );
    expect((await s.scan(dir)).licenses.map((l) => l.name)).toEqual(["b"]);
  });

  it("still checks a license-exempt package for vulnerabilities", async () => {
    const s = scanner(
      [pkg("a")],
      [],
      async () => ({ results: [{ vulns: [{ id: "GHSA-x" }] }] }),
      ["a@1.0"],
    );
    const out = await s.scan(dir);
    expect(out.licenses).toEqual([]);
    expect(out.vulnerabilities).toEqual([
      { id: "GHSA-x", package: "a", severity: "critical", aliases: [] },
    ]);
  });

  it("queries OSV for a locked agent dependency without fetching license metadata", async () => {
    const s = createPypiLicenseScanner(
      async (url) => {
        expect(url).toBe("https://api.osv.dev/v1/vulns/PYSEC-2026-4403");
        return { database_specific: { severity: "CRITICAL" } };
      },
      async (url, body) => {
        expect(url).toBe("https://api.osv.dev/v1/querybatch");
        expect(body).toEqual({
          queries: [
            {
              package: { ecosystem: "PyPI", name: "orjson" },
              version: "3.13.0",
            },
          ],
        });
        return { results: [{ vulns: [{ id: "PYSEC-2026-4403" }] }] };
      },
      {
        exempt: [],
        vulnerabilitiesOnly: true,
        parseToml: parseWith([pkg("orjson", "3.13.0")]),
      },
    );
    expect(await s.scan(dir)).toEqual({
      licenses: [],
      vulnerabilities: [
        {
          id: "PYSEC-2026-4403",
          package: "orjson",
          severity: "critical",
          aliases: [],
        },
      ],
    });
  });

  it("fails closed when an OSV batch entry is missing", async () => {
    const s = scanner(
      [pkg("a")],
      [meta("a", { license_expression: "MIT" })],
      async () => ({ results: [null] }),
    );
    await expect(s.scan(dir)).rejects.toThrow("unexpected shape");
  });

  it("throws on git and url sources", async () => {
    for (const source of [
      { git: "https://x/y.git" },
      { url: "https://x/y.whl" },
    ]) {
      const s = scanner([{ name: "g", version: "1", source }], []);
      await expect(s.scan(dir)).rejects.toThrow("unscannable dependency g@1");
    }
  });

  it("skips the root project entry", async () => {
    const s = scanner(
      [{ name: "Me", version: "0.1", source: { editable: "." } }, pkg("a")],
      [meta("a", { license_expression: "MIT" })],
    );
    expect((await s.scan(dir)).licenses.map((l) => l.name)).toEqual(["a"]);
  });

  it("throws on a non-root virtual or editable entry", async () => {
    for (const source of [{ virtual: "." }, { editable: "." }]) {
      const s = scanner([{ name: "evil", version: "0.1", source }], []);
      await expect(s.scan(dir)).rejects.toThrow(
        "unscannable dependency evil@0.1",
      );
    }
  });

  it("skips an exempt non-PyPI entry", async () => {
    const s = scanner(
      [{ name: "g", version: "1", source: { git: "x" } }],
      [],
      none,
      ["g@1"],
    );
    expect((await s.scan(dir)).licenses).toEqual([]);
  });

  it("matches exempt entries by normalized name", async () => {
    const s = scanner([pkg("foo-bar")], [], none, ["Foo_Bar@1.0"]);
    expect((await s.scan(dir)).licenses).toEqual([]);
  });

  it("batches 501 packages into two OSV calls", async () => {
    const packages = Array.from({ length: 501 }, (_, i) => pkg(`p${i}`));
    const sizes: number[] = [];
    const s = scanner(packages, [], async (_url, body) => {
      const n = (body as { queries: unknown[] }).queries.length;
      sizes.push(n);
      return { results: Array.from({ length: n }, () => ({})) };
    });
    await s.scan(dir);
    expect(sizes).toEqual([500, 1]);
  });
});
