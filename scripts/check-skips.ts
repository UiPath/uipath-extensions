import { readFileSync } from "node:fs";
import path from "node:path";
import { isEntryPoint } from "./exec.ts";

export type VitestJsonReport = {
  testResults: {
    name: string;
    assertionResults: { fullName: string; status: string }[];
  }[];
};

export type SkipCheck = {
  total: number;
  unlisted: string[];
  stale: string[];
  ambiguous: string[];
};

const RAN = new Set(["passed", "failed"]);

const keyOf = (file: string, fullName: string): string =>
  `${path.relative(process.cwd(), file).split(path.sep).join("/")}::${fullName}`;

export function parseAllowlist(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

export function checkSkips(
  report: VitestJsonReport,
  allowlist: string[],
): SkipCheck {
  let total = 0;
  const seen = new Map<string, number>();
  const skipped = new Set<string>();
  for (const file of report.testResults) {
    for (const test of file.assertionResults) {
      total += 1;
      const key = keyOf(file.name, test.fullName);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      if (!RAN.has(test.status)) skipped.add(key);
    }
  }
  const listed = new Set(allowlist);
  return {
    total,
    unlisted: [...skipped].filter((key) => !listed.has(key)).sort(),
    stale: [...listed].filter((key) => !skipped.has(key)).sort(),
    ambiguous: [...skipped]
      .filter((key) => listed.has(key) && (seen.get(key) ?? 0) > 1)
      .sort(),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isText = (value: unknown): boolean =>
  typeof value === "string" && value !== "";

const isAssertion = (value: unknown): boolean =>
  isRecord(value) && isText(value.fullName) && typeof value.status === "string";

const isFileResult = (value: unknown): boolean =>
  isRecord(value) &&
  isText(value.name) &&
  Array.isArray(value.assertionResults) &&
  value.assertionResults.every(isAssertion);

const isReport = (value: unknown): value is VitestJsonReport =>
  isRecord(value) &&
  Array.isArray(value.testResults) &&
  value.testResults.every(isFileResult);

export function run(argv: string[]): { code: number; stderr: string } {
  const [reportPath, allowlistPath, ...extra] = argv;
  if (reportPath === undefined || allowlistPath === undefined || extra.length) {
    return {
      code: 1,
      stderr: "check-skips: usage: check-skips.ts <report.json> <allowlist>\n",
    };
  }
  let report: unknown;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {
    report = undefined;
  }
  if (!isReport(report)) {
    return {
      code: 1,
      stderr: `check-skips: cannot read report ${reportPath}\n`,
    };
  }
  let allowlist: string[];
  try {
    allowlist = parseAllowlist(readFileSync(allowlistPath, "utf8"));
  } catch {
    return {
      code: 1,
      stderr: `check-skips: cannot read allowlist ${allowlistPath}\n`,
    };
  }
  const { total, unlisted, stale, ambiguous } = checkSkips(report, allowlist);
  const lines = [
    ...(total === 0
      ? ["check-skips: the report holds no tests, so the test step ran nothing"]
      : []),
    ...unlisted.map(
      (key) =>
        `check-skips: ${key} was skipped and is not on the allowlist, add it to ${allowlistPath} or remove the skip`,
    ),
    ...stale.map(
      (key) =>
        `check-skips: ${key} is on the allowlist but did not skip, remove it from ${allowlistPath}`,
    ),
    ...ambiguous.map(
      (key) =>
        `check-skips: ${key} is on the allowlist but names more than one test, so one line cannot cover a single skip, give each test its own name`,
    ),
  ];
  return {
    code: lines.length === 0 ? 0 : 1,
    stderr: lines.join("\n") + (lines.length ? "\n" : ""),
  };
}

if (isEntryPoint(import.meta.url)) {
  const result = run(process.argv.slice(2));
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
