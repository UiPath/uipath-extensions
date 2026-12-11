import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkSkips,
  parseAllowlist,
  run,
  type VitestJsonReport,
} from "../scripts/check-skips.ts";
import { run as execute } from "../scripts/exec.ts";

const FIXTURE = "tests/fixtures/skips/report.json";
const LISTED = "tests/alpha.test.ts::alpha needs the library";
const UNLISTED = "tests/beta.test.ts::beta was skipped by mistake";
const ALLOWLIST = "scripts/skips.allowlist.txt";

const fixture = (): VitestJsonReport =>
  JSON.parse(readFileSync(FIXTURE, "utf8")) as VitestJsonReport;

const absolute = (report: VitestJsonReport): VitestJsonReport => ({
  testResults: report.testResults.map((file) => ({
    ...file,
    name: path.resolve(file.name),
  })),
});

const scratch = mkdtempSync(path.join(tmpdir(), "check-skips-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const write = (name: string, text: string): string => {
  const file = path.join(scratch, name);
  writeFileSync(file, text);
  return file;
};

describe("checkSkips", () => {
  it("accepts a report whose skipped tests are all listed", () => {
    expect(checkSkips(absolute(fixture()), [LISTED, UNLISTED])).toEqual({
      total: 3,
      unlisted: [],
      stale: [],
      ambiguous: [],
    });
  });

  it("reports a skipped test that is not listed by file and name", () => {
    expect(checkSkips(absolute(fixture()), [LISTED]).unlisted).toEqual([
      UNLISTED,
    ]);
  });

  it("reports a listed entry whose test is gone, renamed or ran as stale", () => {
    const allowlist = [
      LISTED,
      UNLISTED,
      "tests/alpha.test.ts::alpha runs",
      "tests/gone.test.ts::gone",
    ];
    expect(checkSkips(absolute(fixture()), allowlist).stale).toEqual([
      "tests/alpha.test.ts::alpha runs",
      "tests/gone.test.ts::gone",
    ]);
  });

  it("counts any status other than passed or failed as not run", () => {
    const report = absolute(fixture());
    const [file] = report.testResults;
    file?.assertionResults.push({ fullName: "alpha later", status: "todo" });
    expect(checkSkips(report, [LISTED, UNLISTED]).unlisted).toEqual([
      "tests/alpha.test.ts::alpha later",
    ]);
  });

  it("keys a test by its path relative to the working directory", () => {
    const report: VitestJsonReport = {
      testResults: [
        {
          name: path.join(process.cwd(), "tests", "deep", "x.test.ts"),
          assertionResults: [{ fullName: "a b", status: "skipped" }],
        },
      ],
    };
    expect(checkSkips(report, []).unlisted).toEqual([
      "tests/deep/x.test.ts::a b",
    ]);
  });

  it("reports a listed skip whose key a second skipped test shares", () => {
    const report = absolute(fixture());
    report.testResults[0]?.assertionResults.push({
      fullName: "alpha needs the library",
      status: "skipped",
    });
    expect(checkSkips(report, [LISTED, UNLISTED])).toMatchObject({
      unlisted: [],
      stale: [],
      ambiguous: [LISTED],
    });
  });

  it("reports a listed skip whose key a test that ran shares", () => {
    const report = absolute(fixture());
    report.testResults[0]?.assertionResults.push({
      fullName: "alpha needs the library",
      status: "passed",
    });
    expect(checkSkips(report, [LISTED, UNLISTED]).ambiguous).toEqual([LISTED]);
  });

  it("does not call a key ambiguous when only tests that ran share it", () => {
    const report = absolute(fixture());
    report.testResults[0]?.assertionResults.push({
      fullName: "alpha runs",
      status: "passed",
    });
    expect(checkSkips(report, [LISTED, UNLISTED]).ambiguous).toEqual([]);
  });
});

describe("parseAllowlist", () => {
  it("ignores comments and blank lines", () => {
    expect(
      parseAllowlist(`# reason\n\n  ${LISTED}  \n# more\n${UNLISTED}\n`),
    ).toEqual([LISTED, UNLISTED]);
  });
});

describe("run", () => {
  it("exits 0 when every skip is listed", () => {
    const allowlist = write("ok.txt", `# why\n${LISTED}\n\n${UNLISTED}\n`);
    expect(run([FIXTURE, allowlist])).toEqual({ code: 0, stderr: "" });
  });

  it("exits 1 and names an unlisted skip with the way out", () => {
    const allowlist = write("short.txt", `${LISTED}\n`);
    const result = run([FIXTURE, allowlist]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `check-skips: ${UNLISTED} was skipped and is not on the allowlist, add it to ${allowlist} or remove the skip\n`,
    );
  });

  it("exits 1 and names a stale entry with the way out", () => {
    const allowlist = write(
      "stale.txt",
      `${LISTED}\n${UNLISTED}\ntests/gone.test.ts::gone\n`,
    );
    const result = run([FIXTURE, allowlist]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `check-skips: tests/gone.test.ts::gone is on the allowlist but did not skip, remove it from ${allowlist}\n`,
    );
  });

  it("exits 1 when the report holds no tests", () => {
    const report = write("empty.json", JSON.stringify({ testResults: [] }));
    const allowlist = write("none.txt", "# nothing\n");
    const result = run([report, allowlist]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("the report holds no tests");
  });

  it("exits 1 when the report is missing", () => {
    const allowlist = write("any.txt", "");
    const missing = path.join(scratch, "missing.json");
    const result = run([missing, allowlist]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`cannot read report ${missing}`);
  });

  it("exits 1 when the report is not valid JSON or has the wrong shape", () => {
    const allowlist = write("any2.txt", "");
    for (const text of ["{", "[]", '{"testResults": 3}']) {
      const report = write("bad.json", text);
      expect(run([report, allowlist])).toEqual({
        code: 1,
        stderr: `check-skips: cannot read report ${report}\n`,
      });
    }
  });

  it("exits 1 when a record inside a valid testResults array is malformed", () => {
    const allowlist = write("any3.txt", "");
    const ok = { fullName: "a b", status: "passed" };
    const bad = [
      [{ assertionResults: [ok] }],
      [{ name: "tests/x.test.ts" }],
      [{ name: "tests/x.test.ts", assertionResults: "no" }],
      [{ name: "", assertionResults: [ok] }],
      [{ name: "tests/x.test.ts", assertionResults: [{ status: "passed" }] }],
      [
        {
          name: "tests/x.test.ts",
          assertionResults: [{ fullName: "", status: "passed" }],
        },
      ],
      [{ name: "tests/x.test.ts", assertionResults: [{ fullName: "a b" }] }],
      [{ name: "tests/x.test.ts", assertionResults: [null] }],
      ["tests/x.test.ts"],
    ];
    for (const testResults of bad) {
      const report = write("malformed.json", JSON.stringify({ testResults }));
      expect(run([report, allowlist])).toEqual({
        code: 1,
        stderr: `check-skips: cannot read report ${report}\n`,
      });
    }
  });

  it("exits 1 and names an allowlisted skip that two tests share", () => {
    const report = write(
      "twins.json",
      JSON.stringify({
        testResults: [
          {
            name: path.resolve("tests/twins.test.ts"),
            assertionResults: [
              { fullName: "twin needs the library", status: "skipped" },
              { fullName: "twin needs the library", status: "skipped" },
            ],
          },
        ],
      }),
    );
    const key = "tests/twins.test.ts::twin needs the library";
    const allowlist = write("twins.txt", `${key}\n`);
    const result = run([report, allowlist]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `check-skips: ${key} is on the allowlist but names more than one test, so one line cannot cover a single skip, give each test its own name\n`,
    );
  });

  it("exits 1 when the allowlist is missing", () => {
    const missing = path.join(scratch, "missing.txt");
    const result = run([FIXTURE, missing]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`cannot read allowlist ${missing}`);
  });

  it("exits 1 on the wrong number of arguments", () => {
    expect(run([FIXTURE]).code).toBe(1);
    expect(run([FIXTURE, ALLOWLIST, "extra"]).code).toBe(1);
  });
});

describe("check-skips as a command", () => {
  it("writes every diagnostic to a pipe before it exits 1", async () => {
    const count = 5000;
    const report = write(
      "huge.json",
      JSON.stringify({
        testResults: [
          {
            name: path.resolve("tests/huge.test.ts"),
            assertionResults: Array.from({ length: count }, (_, i) => ({
              fullName: `skipped test ${i}`,
              status: "skipped",
            })),
          },
        ],
      }),
    );
    const allowlist = write("huge.txt", "# nothing\n");
    const result = await execute(process.execPath, [
      "--experimental-strip-types",
      "scripts/check-skips.ts",
      report,
      allowlist,
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr.split("\n").filter(Boolean)).toHaveLength(count);
  });
});
