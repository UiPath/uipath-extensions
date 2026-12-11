import type { GateResult } from "./library.ts";

export interface HandOff {
  pr: number;
  head_sha: string;
  node: string;
  version: string;
  asset_sha256: string;
  source_digest: string;
  gateLibraryVersion?: string;
  surfaceHash?: string;
  results: GateResult[];
}

const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const NODE = /^[a-z0-9-]+\/[a-z0-9-]+$/;
const STATUSES = ["pass", "fail", "review", "skipped"];

export function parseHandOff(text: string): HandOff {
  const data = JSON.parse(text) as Record<string, unknown>;
  const problems: string[] = [];
  const expect = (ok: boolean, message: string) => {
    if (!ok) problems.push(message);
  };
  const str = (key: string, pattern: RegExp) =>
    typeof data[key] === "string" && pattern.test(data[key] as string);
  expect(Number.isInteger(data.pr) && (data.pr as number) > 0, "pr");
  expect(str("head_sha", COMMIT), "head_sha");
  expect(str("node", NODE), "node");
  expect(str("version", /^[0-9A-Za-z][0-9A-Za-z.+-]*$/), "version");
  expect(str("asset_sha256", SHA256), "asset_sha256");
  expect(str("source_digest", COMMIT), "source_digest");
  const results = data.results;
  expect(
    Array.isArray(results) &&
      results.length > 0 &&
      results.every(
        (r) =>
          typeof r?.id === "string" &&
          STATUSES.includes(r.status) &&
          Array.isArray(r.findings),
      ),
    "results",
  );
  if (problems.length > 0) {
    throw new Error(`gate-report.json is malformed: ${problems.join(", ")}`);
  }
  return data as unknown as HandOff;
}

export const SOURCE_MODE_SKIPPED_GATES: ReadonlySet<string> = new Set([
  "release",
  "attestation",
  "identity-match",
]);

export const gatePassed = (r: GateResult): boolean =>
  r.status === "pass" ||
  r.status === "review" ||
  (r.status === "skipped" && SOURCE_MODE_SKIPPED_GATES.has(r.id));

export const gatesPassed = (report: HandOff): boolean =>
  report.results.every(gatePassed);
