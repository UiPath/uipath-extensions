import { describe, expect, it } from "vitest";
import type { GateResult } from "../scripts/library.ts";
import {
  COMMENT_LIMIT,
  fence,
  formatResults,
  MARKER,
  postStatus,
  type ReportView,
  renderReport,
  upsertComment,
  visible,
} from "../scripts/post-report.ts";
import { fakeApi, HEAD, REPO } from "./fake-api.ts";

const view = (patch: Partial<ReportView> = {}): ReportView => ({
  node: "acme/data-cleanup",
  version: "1.2.0",
  verdict: "success",
  problems: [],
  results: [{ id: "type-check", status: "pass", findings: [] }],
  runUrl: "https://github.com/UiPath/uipath-extensions/actions/runs/1",
  ...patch,
});

describe("fence", () => {
  it("is longer than every backtick run in the text", () => {
    expect(fence("a")).toBe("```\na\n```");
    expect(fence("a ``` b", "text")).toBe("````text\na ``` b\n````");
    expect(fence("`````` x")).toBe("```````\n`````` x\n```````");
  });
});

describe("visible", () => {
  it("shows bidirectional and zero width characters as escapes", () => {
    const text = `a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x200b)}c`;
    expect(visible(text)).toBe("a\\u202eb\\u200bc");
    expect(visible("plain")).toBe("plain");
  });
});

describe("formatResults", () => {
  it("shows the computed hash for a new registration entry", () => {
    const surfaceHash = "a".repeat(64);
    expect(
      formatResults([
        {
          id: "schema-diff",
          status: "pass",
          findings: [],
          data: { surfaceHash },
        },
      ]),
    ).toContain(`surface_hash: "${surfaceHash}"`);
  });

  it("lists each gate with its findings on one line each", () => {
    const results: GateResult[] = [
      {
        id: "egress",
        status: "fail",
        findings: [
          {
            gate: "egress",
            severity: "error",
            message: "bad\nhost",
            file: "src/a.ts",
            line: 3,
          },
        ],
      },
      { id: "lockfile", status: "review", findings: [] },
    ];
    expect(formatResults(results)).toBe(
      "fail    egress\n    bad host (src/a.ts:3)\nreview  lockfile",
    );
  });
});

describe("renderReport", () => {
  it("renders the verdict and the results as code blocks and points to the pull request diff", () => {
    const text = renderReport(view());
    expect(text.startsWith(MARKER)).toBe(true);
    expect(text).toContain("## Gate report for acme/data-cleanup 1.2.0");
    expect(text).toContain("```text\npass    type-check\n```");
    expect(text).toContain(
      "A person still reads the pull request diff.\n\nNext: a code owner reviews and approves this pull request, then merges it. Publishing usually takes about 5 minutes. The status comment on this pull request follows each step.\n\n### Gate results",
    );
    expect(text).not.toContain("source diff");
    expect(text).toContain(
      "[Workflow run](https://github.com/UiPath/uipath-extensions/actions/runs/1)",
    );
  });

  it("states a failure and keeps problems in a code block", () => {
    const text = renderReport(
      view({
        verdict: "failure",
        problems: ["[click](http://evil) @everyone"],
      }),
    );
    expect(text).toContain(
      "The gates did not pass.\n\nNext: fix the findings below and run uip extension submit again.\n\n```text",
    );
    expect(text).toContain("```text\n[click](http://evil) @everyone\n```");
  });

  it("cannot be broken out of by hostile findings", () => {
    const hostile = "```\n# injected\n```";
    const text = renderReport(
      view({
        results: [
          {
            id: "x",
            status: "fail",
            findings: [{ gate: "x", severity: "error", message: hostile }],
          },
        ],
      }),
    );
    expect(text).toContain("````text\nfail    x\n    ``` # injected ```\n````");
  });

  it("cuts a huge results block", () => {
    const findings = Array.from({ length: 5000 }, () => ({
      gate: "g",
      severity: "error" as const,
      message: "m".repeat(100),
    }));
    const text = renderReport(
      view({ results: [{ id: "g", status: "fail", findings }] }),
    );
    expect(text).toContain("more characters not shown");
    expect(text.length).toBeLessThanOrEqual(COMMENT_LIMIT);
  });
});

describe("upsertComment", () => {
  const path = `repos/${REPO}/issues/7/comments?per_page=100`;
  const body = `${MARKER}\nreport`;

  it("creates a comment when none carries the marker", async () => {
    const { api, calls } = fakeApi({
      getAll: { [path]: [{ id: 1, body: "hi", user: { login: "x" } }] },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls).toEqual([
      {
        method: "POST",
        path: `repos/${REPO}/issues/7/comments`,
        body: { body },
      },
    ]);
  });

  it("updates the comment the workflow posted before", async () => {
    const { api, calls } = fakeApi({
      getAll: {
        [path]: [
          {
            id: 5,
            body: `${MARKER}\nold`,
            user: { login: "github-actions[bot]" },
          },
        ],
      },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: `repos/${REPO}/issues/comments/5`,
        body: { body },
      },
    ]);
  });

  it("marks reports with the uipath-extensions name", () => {
    expect(MARKER).toBe("<!-- uipath-extensions:gate-report -->");
  });

  it("updates a full gate report found by its marker", async () => {
    const { api, calls } = fakeApi({
      getAll: {
        [path]: [
          {
            id: 6,
            body: "<!-- uipath-extensions:gate-report -->\n## Gate report for acme/x 1.0.0\nold",
            user: { login: "github-actions[bot]" },
          },
        ],
      },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ["PATCH", `repos/${REPO}/issues/comments/6`],
    ]);
  });

  it("ignores a comment that copies the marker but comes from someone else", async () => {
    const { api, calls } = fakeApi({
      getAll: { [path]: [{ id: 5, body, user: { login: "attacker" } }] },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls[0]?.method).toBe("POST");
  });
});

describe("postStatus", () => {
  it("posts the validate context on the head commit with a one line description", async () => {
    const { api, calls } = fakeApi({});
    await postStatus(
      api,
      REPO,
      HEAD,
      "failure",
      `two\nlines ${"x".repeat(300)}`,
      "https://example.test/run",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: `repos/${REPO}/statuses/${HEAD}`,
      body: {
        state: "failure",
        context: "validate",
        target_url: "https://example.test/run",
      },
    });
    const description = String(calls[0]?.body?.description);
    expect(description).toHaveLength(140);
    expect(description).not.toContain("\n");
  });
});
