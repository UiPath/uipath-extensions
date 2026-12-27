import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MARKER, sharedHeadComment } from "../scripts/post-report.ts";
import { STATUS_MARKER } from "../scripts/publish-status.ts";
import { type ReportInputs, report } from "../scripts/report.ts";
import {
  ALL_OPEN_PULLS,
  type Call,
  fakeApi,
  HEAD,
  OPEN_PULLS,
  QUEUE_REFS,
  REPO,
  SOURCE,
} from "./fake-api.ts";

const SHA = "a".repeat(64);

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "report-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
});

const results = [{ id: "type-check", status: "pass", findings: [] }];
const handOff = (patch: Record<string, unknown> = {}) => ({
  pr: 7,
  head_sha: HEAD,
  node: "acme/data-cleanup",
  version: "1.2.0",
  asset_sha256: SHA,
  source_digest: SOURCE,
  results,
  ...patch,
});

async function inputs(
  patch: Partial<ReportInputs> = {},
  report?: unknown,
): Promise<ReportInputs> {
  const reportDir = join(root, "gate-report");
  await mkdir(reportDir, { recursive: true });
  if (report !== undefined)
    await writeFile(
      join(reportDir, "gate-report.json"),
      typeof report === "string" ? report : JSON.stringify(report),
    );
  return {
    repo: REPO,
    event: "pull_request",
    runUrl: "https://github.com/UiPath/uipath-extensions/actions/runs/9",
    headSha: HEAD,
    prHeadSha: HEAD,
    headRepo: "acme/fork",
    headBranch: "register/acme__node",
    selectResult: "success",
    gateResult: "success",
    kind: "source",
    pr: 7,
    node: "acme/data-cleanup",
    version: "1.2.0",
    reason: "",
    reportDir,
    ...patch,
  };
}

const UNSHARED = { [QUEUE_REFS]: [], [ALL_OPEN_PULLS]: [] };

function deps() {
  const { api, calls } = fakeApi({
    getAll: {
      ...UNSHARED,
      [`repos/${REPO}/issues/7/comments?per_page=100`]: [],
    },
  });
  return { deps: { api }, calls };
}

const statuses = (calls: Call[]) =>
  calls.filter((c) => c.path.includes("/statuses/")).map((c) => c.body);
const comments = (calls: Call[]) =>
  calls
    .filter((c) => c.path.includes("/comments"))
    .map((c) => String(c.body?.body));

describe("report", () => {
  it("posts a success for a source pull request whose gates passed", async () => {
    const { deps: d, calls } = deps();
    expect(await report(d, await inputs({}, handOff()))).toEqual({
      verdict: "success",
    });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({
        state: "success",
        context: "validate",
        description: "All gates passed. A person reads the pull request diff.",
      }),
    ]);
    expect(comments(calls)[0]).toContain(MARKER);
    expect(comments(calls)[0]).toContain("pass    type-check");
    expect(comments(calls)[0]).not.toContain("Source diff");
  });

  it.each([
    ["pr", { pr: 8 }],
    ["head_sha", { head_sha: "9".repeat(40) }],
    ["node", { node: "evil/node" }],
    ["version", { version: "9.9.9" }],
  ])("fails when the gate report names another %s", async (name, patch) => {
    const { deps: d, calls } = deps();
    await report(d, await inputs({}, handOff(patch)));
    expect(String(statuses(calls)[0]?.description)).toContain(
      `${name} in the gate report differs`,
    );
  });

  it("posts the verdict of a merge queue run on the queue commit, for a gate report that names the pull request head", async () => {
    const { deps: d, calls } = deps();
    const queue = "9".repeat(40);
    expect(
      await report(d, await inputs({ headSha: queue }, handOff())),
    ).toEqual({ verdict: "success" });
    expect(
      calls.filter((c) => c.path.includes("/statuses/")).map((c) => c.path),
    ).toEqual([`repos/${REPO}/statuses/${queue}`]);
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "success", context: "validate" }),
    ]);
  });

  it("fails a merge queue run whose gate report names the queue commit", async () => {
    const { deps: d, calls } = deps();
    const queue = "9".repeat(40);
    await report(
      d,
      await inputs({ headSha: queue }, handOff({ head_sha: queue })),
    );
    expect(String(statuses(calls)[0]?.description)).toContain(
      "head_sha in the gate report differs",
    );
  });

  it("fails and lists the gates that did not pass", async () => {
    const { deps: d, calls } = deps();
    const failing = [
      ...results,
      {
        id: "egress",
        status: "fail",
        findings: [{ gate: "egress", severity: "error", message: "bad host" }],
      },
      { id: "fixtures", status: "skipped", findings: [] },
    ];
    expect(
      await report(d, await inputs({}, handOff({ results: failing }))),
    ).toEqual({ verdict: "failure" });
    expect(String(statuses(calls)[0]?.description)).toBe(
      "Gates not passed: egress, fixtures",
    );
    expect(comments(calls)[0]).toContain("bad host");
  });

  it("leaves the expected source-mode skips out of the failure list", async () => {
    const { deps: d, calls } = deps();
    const failing = [
      ...results,
      { id: "release", status: "skipped", findings: [] },
      { id: "attestation", status: "skipped", findings: [] },
      { id: "identity-match", status: "skipped", findings: [] },
      {
        id: "egress",
        status: "fail",
        findings: [{ gate: "egress", severity: "error", message: "bad host" }],
      },
    ];
    await report(d, await inputs({}, handOff({ results: failing })));
    expect(String(statuses(calls)[0]?.description)).toBe(
      "Gates not passed: egress",
    );
  });

  it("treats a review result as a pass", async () => {
    const { deps: d } = deps();
    const reviewed = [{ id: "egress", status: "review", findings: [] }];
    expect(
      (await report(d, await inputs({}, handOff({ results: reviewed }))))
        .verdict,
    ).toBe("success");
  });

  it.each([
    [
      "a gate job that failed",
      { gateResult: "failure" },
      "did not finish (failure)",
    ],
    [
      "a skipped gate job",
      { gateResult: "skipped" },
      "did not finish (skipped)",
    ],
  ])("fails for %s", async (_name, patch, message) => {
    const { deps: d, calls } = deps();
    await report(d, await inputs(patch as Partial<ReportInputs>));
    expect(String(statuses(calls)[0]?.description)).toContain(message);
  });

  it("posts no comment for a gate job that a newer push cancelled", async () => {
    const { deps: d, calls } = deps();
    const result = await report(d, await inputs({ gateResult: "cancelled" }));
    expect(result.verdict).toBe("failure");
    expect(comments(calls)).toEqual([]);
    expect(statuses(calls)).toHaveLength(1);
  });

  it("fails for a gate report that is not valid", async () => {
    const { deps: d, calls } = deps();
    await report(d, await inputs({}, "{ not json"));
    expect(String(statuses(calls)[0]?.description)).toContain(
      "The gate report is unreadable",
    );
    const missing = deps();
    await report(missing.deps, await inputs());
    expect(String(statuses(missing.calls)[0]?.description)).toContain(
      "unreadable",
    );
  });

  it("posts an error status when the select job failed", async () => {
    const { deps: d, calls } = deps();
    expect(
      await report(
        d,
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "failure" });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "error" }),
    ]);
    expect(comments(calls)).toEqual([]);
  });

  it("passes a pull request that touches no node folder without a comment", async () => {
    const { deps: d, calls } = deps();
    expect(
      await report(d, await inputs({ kind: "none", node: "", version: "" })),
    ).toEqual({ verdict: "success" });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "success" }),
    ]);
    expect(comments(calls)).toEqual([]);
  });

  it("fails an invalid pull request with its reason", async () => {
    const { deps: d, calls } = deps();
    await report(
      d,
      await inputs({
        kind: "invalid",
        node: "",
        version: "",
        reason: "A source pull request must change exactly one folder",
      }),
    );
    expect(statuses(calls)).toEqual([
      expect.objectContaining({
        state: "failure",
        description: "A source pull request must change exactly one folder",
      }),
    ]);
    expect(comments(calls)[0]).toContain("must change exactly one folder");
  });

  it.each(["registration", "approval", "surprise"])(
    "refuses the %s kind, which the gate no longer runs",
    async (kind) => {
      const { deps: d, calls } = deps();
      expect(await report(d, await inputs({ kind }))).toEqual({
        verdict: "failure",
      });
      expect(statuses(calls)[0]?.state).toBe("error");
    },
  );

  it("keeps a failed CI rerun in the status comment of an earlier report", async () => {
    const run = "https://github.com/UiPath/uipath-extensions/actions/runs/1";
    const { api, calls } = fakeApi({
      get: {
        [`repos/${REPO}`]: { default_branch: "main" },
        [`repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${HEAD}`]: {
          workflow_runs: [{ conclusion: "failure", html_url: run }],
        },
        [`repos/${REPO}/commits/${HEAD}/statuses?per_page=100`]: [
          { context: "validate", state: "success" },
        ],
        [`repos/${REPO}/pulls/7`]: { state: "open", head: { sha: HEAD } },
      },
      getAll: {
        ...UNSHARED,
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: HEAD },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [
          {
            filename: "nodes/acme/functions/data-cleanup/package.json",
            status: "added",
          },
        ],
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [],
      },
      send: {
        "POST graphql": {
          data: { repository: { pullRequest: { reviewDecision: "APPROVED" } } },
        },
      },
    });
    await report({ api }, await inputs({}, handOff()));
    expect(comments(calls).at(-1)).toContain(`CI failed: ${run}. Next: fix it`);
  });

  it("shows a failed merge queue gate in the status comment of the pull request", async () => {
    const queue = "9".repeat(40);
    const { api, calls } = fakeApi({
      get: {
        [`repos/${REPO}`]: { default_branch: "main" },
        [`repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${queue}`]: {
          workflow_runs: [{ conclusion: "success", html_url: "" }],
        },
        [`repos/${REPO}/commits/${queue}/statuses?per_page=100`]: [
          { context: "validate", state: "failure" },
        ],
        [`repos/${REPO}/pulls/7`]: { state: "open", head: { sha: HEAD } },
      },
      getAll: {
        ...UNSHARED,
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: HEAD },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [
          {
            filename: "nodes/acme/functions/data-cleanup/package.json",
            status: "added",
          },
        ],
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [
          {
            id: 3,
            body: `${STATUS_MARKER}\n**Status: Approved**`,
            user: { login: "github-actions[bot]" },
          },
        ],
      },
      send: {
        "POST graphql": {
          data: { repository: { pullRequest: { reviewDecision: "APPROVED" } } },
        },
      },
    });
    await report(
      { api },
      await inputs({ headSha: queue, gateResult: "failure" }),
    );
    expect(
      calls
        .filter((c) => c.path === `repos/${REPO}/issues/comments/3`)
        .map((c) => String(c.body?.body)),
    ).toEqual([
      expect.stringContaining(
        `**Status: Checks failed** (${queue.slice(0, 7)})`,
      ),
    ]);
  });

  it("keeps its verdict when the status comment cannot be written", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = fakeApi({
      get: {
        [`repos/${REPO}`]: { default_branch: "main" },
        [`repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${HEAD}`]: {
          workflow_runs: [],
        },
        [`repos/${REPO}/commits/${HEAD}/statuses?per_page=100`]: [],
        [`repos/${REPO}/pulls/7`]: { state: "open", head: { sha: HEAD } },
      },
      getAll: {
        ...UNSHARED,
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: HEAD },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [
          {
            filename: "nodes/acme/functions/data-cleanup/package.json",
            status: "added",
          },
        ],
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [],
      },
      send: {
        "POST graphql": {
          data: { repository: { pullRequest: { reviewDecision: null } } },
        },
      },
      failSend: [`POST repos/${REPO}/issues/7/comments`],
    });
    const none = await inputs({ kind: "none", node: "", version: "" });
    expect(await report({ api }, none)).toEqual({ verdict: "success" });
    expect(statuses(calls)).toHaveLength(1);
    expect(comments(calls)).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^::warning::could not update the status comment/),
    );
  });

  it("refuses malformed node values", async () => {
    const { deps: d } = deps();
    await expect(
      report(d, await inputs({ node: "../x" }, handOff())),
    ).rejects.toThrow("invalid node");
  });
});

describe("report on a commit that another pull request shares", () => {
  const QUEUE = "9".repeat(40);
  const shared = (getAll: Record<string, unknown[]>) =>
    fakeApi({
      getAll: {
        ...UNSHARED,
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [],
        ...getAll,
      },
    });
  const open = (number: number, sha = HEAD) => ({ number, head: { sha } });
  const from = (number: number, repo: string | null, ref: string) => ({
    number,
    head: { sha: HEAD, ref, repo: repo === null ? null : { full_name: repo } },
  });
  const queueRef = (sha: string) => ({
    ref: "refs/heads/gh-readonly-queue/main/pr-5-0000000",
    object: { sha },
  });

  it("posts no status and a comment that names the older open pull request on the head", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({ [ALL_OPEN_PULLS]: [open(5), open(7)] });
    expect(await report({ api }, await inputs({}, handOff()))).toEqual({
      verdict: "skipped",
    });
    expect(statuses(calls)).toEqual([]);
    expect(comments(calls)).toEqual([
      sharedHeadComment({
        problem: "pull request #5 has the same head commit",
        queue: false,
      }),
    ]);
    expect(comments(calls)[0]).toContain("ask a maintainer to close");
    expect(log).toHaveBeenCalledWith(
      "::warning::no validate status posted: pull request #5 has the same head commit",
    );
  });

  it("posts no status and a comment when a newer open pull request has the same head", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({ [ALL_OPEN_PULLS]: [open(7), open(9)] });
    expect(await report({ api }, await inputs({}, handOff()))).toEqual({
      verdict: "skipped",
    });
    expect(statuses(calls)).toEqual([]);
    expect(comments(calls)).toEqual([
      sharedHeadComment({
        problem: "pull request #9 has the same head commit",
        queue: false,
      }),
    ]);
    expect(log).toHaveBeenCalledWith(
      "::warning::no validate status posted: pull request #9 has the same head commit",
    );
  });

  it("posts when the only open pull request on the head is its own", async () => {
    const { api, calls } = shared({
      [ALL_OPEN_PULLS]: [open(7), open(9, "8".repeat(40))],
    });
    expect(await report({ api }, await inputs({}, handOff()))).toEqual({
      verdict: "success",
    });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "success", context: "validate" }),
    ]);
  });

  it("posts the select failure when its own pull request is the only one on the head", async () => {
    const { api, calls } = shared({
      [ALL_OPEN_PULLS]: [from(7, "acme/fork", "register/acme__node")],
    });
    expect(
      await report(
        { api },
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "failure" });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "error", context: "validate" }),
    ]);
  });

  it("posts the select failure when no open pull request is on the head", async () => {
    const { api, calls } = shared({});
    expect(
      await report(
        { api },
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "failure" });
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "error", context: "validate" }),
    ]);
  });

  it.each([
    ["another head repository", from(5, "other/fork", "register/acme__node")],
    ["another head branch", from(5, "acme/fork", "other")],
    ["a deleted head repository", from(5, null, "register/acme__node")],
  ])(
    "posts nothing on a select failure when the only open pull request on the head has %s",
    async (_name, pull) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const { api, calls } = shared({ [ALL_OPEN_PULLS]: [pull] });
      expect(
        await report(
          { api },
          await inputs({ selectResult: "failure", kind: "", pr: 0 }),
        ),
      ).toEqual({ verdict: "skipped" });
      expect(calls).toEqual([]);
      expect(log).toHaveBeenCalledWith(
        "::warning::no validate status posted: pull request #5 has the same head commit",
      );
    },
  );

  it("posts nothing on a select failure when the run and the open pull request both have no head repository", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({
      [ALL_OPEN_PULLS]: [from(5, null, "register/acme__node")],
    });
    expect(
      await report(
        { api },
        await inputs({
          selectResult: "failure",
          kind: "",
          pr: 0,
          headRepo: "",
        }),
      ),
    ).toEqual({ verdict: "skipped" });
    expect(calls).toEqual([]);
  });

  it("names the other pull request on a select failure when its own is on the head too", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({
      [ALL_OPEN_PULLS]: [
        from(7, "acme/fork", "register/acme__node"),
        from(9, "other/fork", "register/acme__node"),
      ],
    });
    expect(
      await report(
        { api },
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "skipped" });
    expect(calls).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      "::warning::no validate status posted: pull request #9 has the same head commit",
    );
  });

  it("posts nothing on a select failure when two open pull requests have the head branch of the run", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({
      [ALL_OPEN_PULLS]: [
        from(7, "acme/fork", "register/acme__node"),
        from(9, "acme/fork", "register/acme__node"),
      ],
    });
    expect(
      await report(
        { api },
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "skipped" });
    expect(calls).toEqual([]);
  });

  it("posts nothing on a select failure when two open pull requests share the head", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({ [ALL_OPEN_PULLS]: [open(5), open(7)] });
    expect(
      await report(
        { api },
        await inputs({ selectResult: "failure", kind: "", pr: 0 }),
      ),
    ).toEqual({ verdict: "skipped" });
    expect(calls).toEqual([]);
  });

  it("posts no status on a merge queue commit for a pull request run, and a comment only for a known pull request", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { api, calls } = shared({
      [QUEUE_REFS]: [queueRef(QUEUE)],
      [ALL_OPEN_PULLS]: [open(7, QUEUE)],
    });
    const invalid = await inputs({
      headSha: QUEUE,
      prHeadSha: QUEUE,
      kind: "invalid",
      node: "",
      version: "",
      reason: "A source pull request must change exactly one folder",
    });
    expect(await report({ api }, invalid)).toEqual({ verdict: "skipped" });
    const failed = await inputs({
      headSha: QUEUE,
      selectResult: "failure",
      kind: "",
      pr: 0,
    });
    expect(await report({ api }, failed)).toEqual({ verdict: "skipped" });
    expect(statuses(calls)).toEqual([]);
    expect(comments(calls)).toEqual([
      sharedHeadComment({
        problem: `${QUEUE} is a merge queue commit`,
        queue: true,
      }),
    ]);
    expect(comments(calls)[0]).not.toContain("close the other pull request");
  });

  it("posts the verdict of a merge queue run on its own queue commit", async () => {
    const { api, calls } = shared({
      [QUEUE_REFS]: [queueRef(QUEUE)],
      [ALL_OPEN_PULLS]: [open(5, QUEUE)],
    });
    expect(
      await report(
        { api },
        await inputs({ event: "merge_group", headSha: QUEUE }, handOff()),
      ),
    ).toEqual({ verdict: "success" });
    expect(
      calls.filter((c) => c.path.includes("/statuses/")).map((c) => c.path),
    ).toEqual([`repos/${REPO}/statuses/${QUEUE}`]);
  });

  it("posts the status before the comment", async () => {
    const { deps: d, calls } = deps();
    await report(d, await inputs({}, handOff()));
    expect(
      calls
        .filter((c) => c.method === "POST")
        .map((c) => c.path)
        .slice(0, 2),
    ).toEqual([
      `repos/${REPO}/statuses/${HEAD}`,
      `repos/${REPO}/issues/7/comments`,
    ]);
  });

  it("posts no comment when the status cannot be posted", async () => {
    const { api, calls } = fakeApi({
      getAll: {
        ...UNSHARED,
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [],
      },
      failSend: [`POST repos/${REPO}/statuses/${HEAD}`],
    });
    await expect(report({ api }, await inputs({}, handOff()))).rejects.toThrow(
      "HTTP 500",
    );
    await expect(
      report({ api }, await inputs({ kind: "invalid", reason: "bad" })),
    ).rejects.toThrow("HTTP 500");
    expect(comments(calls)).toEqual([]);
  });
});
