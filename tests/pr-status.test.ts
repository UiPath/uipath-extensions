import { describe, expect, it } from "vitest";
import {
  latestCiRun,
  type PrFacts,
  preMergeState,
  refreshStatus,
  renderPreMerge,
} from "../scripts/pr-status.ts";
import { STATUS_MARKER } from "../scripts/publish-status.ts";
import { fakeApi, HEAD, OPEN_PULLS, REPO, type Routes } from "./fake-api.ts";

const CI_URL = "https://github.com/UiPath/uipath-extensions/actions/runs/1";
const GATE_URL = "https://github.com/UiPath/uipath-extensions/actions/runs/2";
const SHA7 = HEAD.slice(0, 7);

const ci = (conclusion: string | null) => ({ conclusion, url: CI_URL });
const validate = (state: string, description = "Gates not passed: egress") => ({
  state,
  url: GATE_URL,
  description,
});
const facts = (patch: Partial<PrFacts> = {}): PrFacts => ({
  ci: undefined,
  validate: validate("success"),
  reviewDecision: "REVIEW_REQUIRED",
  ...patch,
});

const ciFailed = `**Status: Checks failed** (${SHA7}). CI failed: ${CI_URL}. Next: fix it and run uip extension submit again.`;
const ciUnfinished = `**Status: Checks did not finish** (${SHA7}). Run: ${CI_URL}. Next: ask a maintainer to rerun CI.`;
const awaiting = `**Status: Awaiting approval** (${SHA7}). Next: a code owner reviews the pull request.`;
const running = `**Status: Checks running** (${SHA7}).`;
const ciNeedsApproval = `**Status: Waiting for a maintainer** (${SHA7}). CI waits for approval: ${CI_URL}. Next: a maintainer reads the changes and approves the run.`;
const draftAwaiting = `**Status: Awaiting approval** (${SHA7}). Next: while the pull request is a draft, GitHub requests no reviewer, so request a code owner of the node folder from docs/REVIEW.md if none is requested yet (\`gh pr edit <number> --repo UiPath/uipath-extensions --add-reviewer <login or team>\`). An author who cannot push to this repository leaves that to a code owner. Once the code owner approves, mark it ready with \`gh pr ready <number> --repo UiPath/uipath-extensions\`, and the security team is asked to review.`;

describe("pre-merge state", () => {
  it.each([
    ["a failed CI run", { ci: ci("failure") }, "checks-failed", ciFailed],
    ["a timed out CI run", { ci: ci("timed_out") }, "checks-failed", ciFailed],
    [
      "a cancelled CI run",
      { ci: ci("cancelled") },
      "checks-failed",
      ciUnfinished,
    ],
    [
      "a CI run that did not start",
      { ci: ci("startup_failure") },
      "checks-failed",
      ciUnfinished,
    ],
    [
      "a failed gate",
      { validate: validate("failure") },
      "checks-failed",
      `**Status: Checks failed** (${SHA7}). \`Gates not passed: egress\` Run: ${GATE_URL}. Next: open the run or the gate report comment, fix the cause and run uip extension submit again.`,
    ],
    [
      "a broken gate",
      { validate: validate("error") },
      "checks-failed",
      `**Status: Checks did not finish** (${SHA7}). \`Gates not passed: egress\` Run: ${GATE_URL}. Next: ask a maintainer to rerun the gate.`,
    ],
    [
      "requested changes",
      { reviewDecision: "CHANGES_REQUESTED" },
      "changes-requested",
      `**Status: Changes requested** (${SHA7}). Next: answer the review comments and push again.`,
    ],
    [
      "an approval",
      { reviewDecision: "APPROVED" },
      "approved",
      `**Status: Approved** (${SHA7}). Next: a code owner merges the pull request once every required review and check passes. Publishing usually takes about 5 minutes after the merge.`,
    ],
    ["a required review", {}, "awaiting-approval", awaiting],
    [
      "a draft that waits for a review",
      { draft: true },
      "awaiting-approval",
      draftAwaiting,
    ],
    [
      "an approved draft",
      { draft: true, reviewDecision: "APPROVED" },
      "approved",
      draftAwaiting,
    ],
    [
      "a draft that still needs the security review",
      { draft: true, reviewDecision: "REVIEW_REQUIRED" },
      "awaiting-approval",
      draftAwaiting,
    ],
    [
      "a draft with requested changes",
      { draft: true, reviewDecision: "CHANGES_REQUESTED" },
      "changes-requested",
      `**Status: Changes requested** (${SHA7}). Next: answer the review comments and push again.`,
    ],
    [
      "no review decision",
      { reviewDecision: null },
      "awaiting-approval",
      awaiting,
    ],
    [
      "no gate verdict",
      { validate: undefined, reviewDecision: "APPROVED" },
      "checks-running",
      running,
    ],
    [
      "a pending gate",
      { ci: ci(null), validate: validate("pending") },
      "checks-running",
      running,
    ],
    [
      "an unfinished CI run over an earlier success and approval",
      { ci: ci(null), reviewDecision: "APPROVED" },
      "checks-running",
      running,
    ],
    [
      "an unfinished CI run over an earlier gate failure",
      { ci: ci(null), validate: validate("failure") },
      "checks-running",
      running,
    ],
    [
      "a CI run that waits for approval, over an earlier gate success",
      { ci: ci("action_required"), draft: true },
      "ci-needs-approval",
      ciNeedsApproval,
    ],
  ])("reads %s", (_name, patch, state, line) => {
    const read = facts(patch as Partial<PrFacts>);
    expect(preMergeState(read)).toBe(state);
    expect(renderPreMerge(read, HEAD)).toBe(`${STATUS_MARKER}\n${line}`);
  });

  it("keeps text from GitHub from adding a mention or a line", () => {
    const body = renderPreMerge(
      facts({
        validate: {
          state: "failure",
          url: "https://example.com/ @org/team",
          description: "bad ` @org/team\n\n# Approved\u202e `",
        },
      }),
      HEAD,
    );
    expect(body.split("\n")).toHaveLength(2);
    expect(body).toContain(
      "`bad ' @org/team # Approved  '` Run: not available.",
    );
    expect(body.replace(/`[^`]*`/g, "")).not.toContain("@");
  });

  it("leaves out an empty description", () => {
    expect(
      renderPreMerge(facts({ validate: validate("error", "") }), HEAD),
    ).toContain(`(${SHA7}). Run: ${GATE_URL}.`);
  });
});

const pull = (number: number) => ({
  number,
  state: "open",
  head: { sha: HEAD, repo: { full_name: REPO } },
  base: { ref: "main", repo: { full_name: REPO } },
});
const forkPull = {
  ...pull(7),
  draft: true,
  head: { sha: HEAD, repo: { full_name: "acme/uipath-extensions" } },
};
const FILES = `repos/${REPO}/pulls/7/files?per_page=100`;
const COMMENTS = `repos/${REPO}/issues/7/comments?per_page=100`;
const nodeFile = {
  filename: "nodes/acme/functions/data-cleanup/package.json",
  status: "added",
};
const CI_RUNS = `repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${HEAD}`;

function routes(
  patch: {
    pulls?: unknown[];
    files?: unknown[];
    state?: string;
    head?: string;
    ciConclusion?: string;
  } = {},
): Routes {
  return {
    get: {
      [CI_RUNS]: {
        workflow_runs: [
          { conclusion: patch.ciConclusion ?? "success", html_url: CI_URL },
        ],
      },
      [`repos/${REPO}`]: { default_branch: "main" },
      [`repos/${REPO}/commits/${HEAD}/statuses?per_page=100`]: [
        { context: "other", state: "failure" },
        {
          context: "validate",
          state: "success",
          target_url: GATE_URL,
          description: "All gates passed.",
        },
        { context: "validate", state: "failure" },
      ],
      [`repos/${REPO}/pulls/7`]: {
        state: patch.state ?? "open",
        head: { sha: patch.head ?? HEAD },
      },
    },
    getAll: {
      [OPEN_PULLS]: patch.pulls ?? [pull(7)],
      [FILES]: patch.files ?? [nodeFile],
      [COMMENTS]: [],
    },
    send: {
      "POST graphql": {
        data: { repository: { pullRequest: { reviewDecision: "APPROVED" } } },
      },
    },
  };
}

const writes = <T extends { path: string }>(calls: T[]): T[] =>
  calls.filter((call) => call.path !== "graphql");

describe("refreshStatus", () => {
  it("writes the status comment from the live facts", async () => {
    const { api, calls } = fakeApi(routes());
    await refreshStatus(api, REPO, HEAD);
    expect(String(calls[0]?.body?.query)).toContain(
      'repository(owner: "UiPath", name: "uipath-extensions") { pullRequest(number: 7) { reviewDecision }',
    );
    expect(writes(calls)).toEqual([
      {
        method: "POST",
        path: `repos/${REPO}/issues/7/comments`,
        body: {
          body: expect.stringContaining(
            `${STATUS_MARKER}\n**Status: Approved**`,
          ),
        },
      },
    ]);
  });

  it("tells the author of a draft to request the code owner", async () => {
    const base = routes({ pulls: [{ ...pull(7), draft: true }] });
    const { api, calls } = fakeApi({
      ...base,
      send: {
        "POST graphql": {
          data: {
            repository: { pullRequest: { reviewDecision: "REVIEW_REQUIRED" } },
          },
        },
      },
    });
    await refreshStatus(api, REPO, HEAD);
    expect(writes(calls)).toEqual([
      {
        method: "POST",
        path: `repos/${REPO}/issues/7/comments`,
        body: { body: `${STATUS_MARKER}\n${draftAwaiting}` },
      },
    ]);
  });

  it("updates the comment it posted before and shows the newest CI run", async () => {
    const base = routes({ ciConclusion: "failure" });
    const { api, calls } = fakeApi({
      ...base,
      getAll: {
        ...base.getAll,
        [COMMENTS]: [
          {
            id: 3,
            body: `${STATUS_MARKER}\nold`,
            user: { login: "github-actions[bot]" },
          },
        ],
      },
    });
    await refreshStatus(api, REPO, HEAD);
    expect(writes(calls)).toEqual([
      {
        method: "PATCH",
        path: `repos/${REPO}/issues/comments/3`,
        body: { body: `${STATUS_MARKER}\n${ciFailed}` },
      },
    ]);
  });

  it.each([
    ["a closed pull request", { pulls: [{ ...pull(7), state: "closed" }] }],
    ["a pull request that closes before the write", { state: "closed" }],
    ["a head that moves before the write", { head: "f".repeat(40) }],
    [
      "a pull request with no node file",
      { files: [{ filename: "README.md", status: "modified" }] },
    ],
    ["two matching pull requests", { pulls: [pull(7), pull(8)] }],
  ])("writes nothing for %s", async (_name, patch) => {
    const { api, calls } = fakeApi(routes(patch));
    await refreshStatus(api, REPO, HEAD);
    expect(writes(calls)).toEqual([]);
  });

  describe("the owner ping on a pull request from a fork", () => {
    const pings = async (
      options: {
        pull?: unknown;
        files?: unknown[];
        ciConclusion?: string;
        comments?: unknown[];
        requested?: Record<string, unknown[]>;
        reviewDecision?: string;
      } = {},
    ): Promise<string[]> => {
      const base = routes({
        pulls: [options.pull ?? forkPull],
        files: options.files,
        ciConclusion: options.ciConclusion,
      });
      const { api, calls } = fakeApi({
        get: {
          ...base.get,
          [`repos/${REPO}/pulls/7`]: {
            state: "open",
            head: { sha: HEAD },
            requested_reviewers: [],
            requested_teams: [],
            ...options.requested,
          },
        },
        getAll: { ...base.getAll, [COMMENTS]: options.comments ?? [] },
        send: {
          "POST graphql": {
            data: {
              repository: {
                pullRequest: {
                  reviewDecision: options.reviewDecision ?? "REVIEW_REQUIRED",
                },
              },
            },
          },
        },
      });
      await refreshStatus(api, REPO, HEAD);
      return writes(calls)
        .filter((call) => call.method === "POST")
        .map((call) => String(call.body?.body))
        .filter((body) => !body.startsWith(STATUS_MARKER));
    };
    const posted = (body: string | undefined) => ({
      id: 9,
      body,
      user: { login: "github-actions[bot]" },
    });

    it("asks for the CI approval once for each head", async () => {
      const [ping, ...rest] = await pings({ ciConclusion: "action_required" });
      expect(rest).toEqual([]);
      expect(ping).toContain(`@UiPath/maestro-dlg-backend CI for ${SHA7}`);
      expect(ping).toContain(CI_URL);
      expect(
        await pings({
          ciConclusion: "action_required",
          comments: [posted(ping)],
        }),
      ).toEqual([]);
      expect(
        await pings({
          ciConclusion: "action_required",
          comments: [posted(ping?.replaceAll(SHA7, "bbbbbbb"))],
        }),
      ).toEqual([ping]);
    });

    it("asks for a code owner once when the checks of a draft pass", async () => {
      const [ping, ...rest] = await pings();
      expect(rest).toEqual([]);
      expect(ping).toContain("@UiPath/maestro-dlg-backend");
      expect(ping).toContain("gh pr edit 7 ");
      expect(await pings({ comments: [posted(ping)] })).toEqual([]);
    });

    it("asks the connector team about a connector", async () => {
      const [ping] = await pings({
        files: [
          {
            filename: "nodes/acme/connectors/crm/package.json",
            status: "added",
          },
        ],
      });
      expect(ping).toContain("@UiPath/integration-service-shield");
    });

    it("ignores a ping that somebody else wrote", async () => {
      const [ping] = await pings();
      expect(
        await pings({
          comments: [{ ...posted(ping), user: { login: "acme" } }],
        }),
      ).toEqual([ping]);
    });

    it.each([
      ["a branch of this repository", { pull: { ...pull(7), draft: true } }],
      ["a pull request that is ready", { pull: { ...forkPull, draft: false } }],
      ["a requested person", { requested: { requested_reviewers: [{}] } }],
      ["a requested team", { requested: { requested_teams: [{}] } }],
      ["requested changes", { reviewDecision: "CHANGES_REQUESTED" }],
      ["failed checks", { ciConclusion: "failure" }],
    ])("does not ask for a code owner on %s", async (_name, options) => {
      expect(await pings(options)).toEqual([]);
    });
  });

  it("fails when GitHub returns no pull request for the review decision", async () => {
    const { api, calls } = fakeApi({ ...routes(), send: {} });
    await expect(refreshStatus(api, REPO, HEAD)).rejects.toThrow(
      "no review decision",
    );
    expect(writes(calls)).toEqual([]);
  });
});

describe("latestCiRun", () => {
  const path = `repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${HEAD}`;

  it("reads the newest run of the head", async () => {
    const { api } = fakeApi({
      get: {
        [path]: {
          workflow_runs: [
            { conclusion: "failure", html_url: CI_URL },
            { conclusion: "success", html_url: GATE_URL },
          ],
        },
      },
    });
    expect(await latestCiRun(api, REPO, HEAD)).toEqual(ci("failure"));
  });

  it("reads nothing before the first run", async () => {
    const { api } = fakeApi({ get: { [path]: { workflow_runs: [] } } });
    expect(await latestCiRun(api, REPO, HEAD)).toBeUndefined();
  });
});
