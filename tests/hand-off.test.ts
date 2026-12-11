import { describe, expect, it } from "vitest";
import {
  gatesPassed,
  type HandOff,
  parseHandOff,
  SOURCE_MODE_SKIPPED_GATES,
} from "../scripts/hand-off.ts";

const report = (patch: Record<string, unknown> = {}): HandOff =>
  ({
    pr: 7,
    head_sha: "a".repeat(40),
    node: "acme/data-cleanup",
    version: "1.2.0",
    asset_sha256: "b".repeat(64),
    source_digest: "c".repeat(40),
    results: [{ id: "type-check", status: "pass", findings: [] }],
    ...patch,
  }) as HandOff;
const parse = (patch: Record<string, unknown> = {}) =>
  parseHandOff(JSON.stringify(report(patch)));

describe("parseHandOff", () => {
  it("accepts a well formed report and returns it unchanged", () => {
    expect(parse()).toEqual(report());
    expect(parse({ head_sha: "d".repeat(64) }).head_sha).toBe("d".repeat(64));
  });

  it.each([
    ["pr", { pr: 0 }],
    ["pr", { pr: 1.5 }],
    ["pr", { pr: "7" }],
    ["head_sha", { head_sha: "abc" }],
    ["head_sha", { head_sha: "A".repeat(40) }],
    ["node", { node: "acme" }],
    ["node", { node: "Acme/x" }],
    ["node", { node: "../x/y" }],
    ["version", { version: "1.0.0 --foo" }],
    ["version", { version: "" }],
    ["version", { version: "-1.0.0" }],
    ["asset_sha256", { asset_sha256: "b".repeat(63) }],
    ["source_digest", { source_digest: "c".repeat(41) }],
    ["results", { results: [] }],
    ["results", { results: "pass" }],
    ["results", { results: [{ id: "x", status: "maybe", findings: [] }] }],
    ["results", { results: [{ id: "x", status: "pass" }] }],
    ["results", { results: [null] }],
  ])("rejects a bad %s", (field, patch) => {
    expect(() => parse(patch)).toThrow(
      new RegExp(`gate-report.json is malformed: .*${field}`),
    );
  });

  it("names every bad field at once", () => {
    expect(() => parse({ pr: 0, node: "x", results: [] })).toThrow(
      "gate-report.json is malformed: pr, node, results",
    );
  });

  it("rejects text that is not JSON", () => {
    expect(() => parseHandOff("not json")).toThrow(SyntaxError);
  });
});

describe("gatesPassed", () => {
  const results = (...statuses: string[]) =>
    report({
      results: statuses.map((status, i) => ({
        id: `g${i}`,
        status,
        findings: [],
      })),
    });

  it("passes when every gate passed or needs a reviewer", () => {
    expect(gatesPassed(results("pass", "review", "pass"))).toBe(true);
  });

  it("does not pass with a failed gate", () => {
    expect(gatesPassed(results("pass", "fail"))).toBe(false);
  });

  it("does not pass with a skipped gate that source mode does not skip", () => {
    expect(gatesPassed(results("pass", "skipped"))).toBe(false);
  });

  it.each([...SOURCE_MODE_SKIPPED_GATES])(
    "passes with a skipped %s gate",
    (id) => {
      const skipped = { id, status: "skipped", findings: [] };
      expect(
        gatesPassed(
          report({
            results: [
              { id: "type-check", status: "pass", findings: [] },
              skipped,
            ],
          }),
        ),
      ).toBe(true);
    },
  );

  it("names exactly the gates source mode skips", () => {
    expect([...SOURCE_MODE_SKIPPED_GATES].sort()).toEqual([
      "attestation",
      "identity-match",
      "release",
    ]);
  });

  it("does not let a failed gate hide behind a skip-exempt id", () => {
    const failed = { id: "release", status: "fail", findings: [] };
    expect(gatesPassed(report({ results: [failed] }))).toBe(false);
  });
});
