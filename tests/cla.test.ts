import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptance,
  CLA_CONTEXT,
  CLA_MARKER,
  CLA_SENTENCE,
  CLA_URL,
  type ClaReportInputs,
  type IssueComment,
  recheckCla,
  reportCla,
  versionOf,
} from "../scripts/cla.ts";
import type { GhApi } from "../scripts/gh-api.ts";
import {
  ALL_OPEN_PULLS,
  type Call,
  fakeApi,
  HEAD,
  QUEUE_REFS,
  REPO,
  type Routes,
} from "./fake-api.ts";

const AUTHOR = { login: "octo-dev", id: 4242 };
const OTHER = { login: "someone-else", id: 9 };
const BOT = { login: "github-actions[bot]", id: 41898282 };
const AGREEMENT_SHA = "e".repeat(40);
const OLD_AGREEMENT_SHA = "f".repeat(40);
const NEXT_AGREEMENT_SHA = "9".repeat(40);
const VERSION = "v.20261211";
const ACCEPTED_AT = "2026-12-03T10:00:00Z";
const RUN_URL = "https://github.com/UiPath/uipath-extensions/actions/runs/9";
const COMMENT_URL = `https://github.com/${REPO}/pull/7#issuecomment-60`;
const COMMENTS = `repos/${REPO}/issues/7/comments?per_page=100`;
const PULL = `repos/${REPO}/pulls/7`;
const STATUS = `repos/${REPO}/commits/${HEAD}/status?per_page=100`;
const AGREEMENT_NOW = `repos/${REPO}/commits?path=CLA.md&per_page=1`;
const REQUEST_ID = 50;
const textAt = (sha: string) => `repos/${REPO}/contents/CLA.md?ref=${sha}`;
const agreementText = (version?: string) =>
  [
    "# UiPath Contributor License Agreement",
    "",
    ...(version ? [`Version: ${version}`, ""] : []),
    "Thank you for your interest in contributing.",
  ].join("\n");

const comment = (
  user: { login: string; id: number },
  body: string,
  id = 60,
): IssueComment => ({
  id,
  node_id: `IC_${id}`,
  user,
  body,
  html_url: COMMENT_URL,
  created_at: ACCEPTED_AT,
  updated_at: ACCEPTED_AT,
});

const request = (): IssueComment =>
  comment(
    BOT,
    `${CLA_MARKER}\n### Contributor License Agreement\n\n@octo-dev, accept the [UiPath Contributor License Agreement](https://github.com/${REPO}/blob/${OLD_AGREEMENT_SHA}/CLA.md).`,
    REQUEST_ID,
  );

const accepts = (id = 60) => comment(AUTHOR, CLA_SENTENCE, id);

const RECORD_BODY = `${CLA_MARKER}\n### Contributor License Agreement\n\n@octo-dev (GitHub user id 4242) accepted the [UiPath Contributor License Agreement](https://github.com/${REPO}/blob/${OLD_AGREEMENT_SHA}/CLA.md) on ${ACCEPTED_AT} in [this comment](${COMMENT_URL}).`;
const RECORD_URL = `https://github.com/${REPO}/pull/7#issuecomment-${REQUEST_ID}`;
const recorded = (): IssueComment => ({
  ...comment(BOT, RECORD_BODY, REQUEST_ID),
  html_url: RECORD_URL,
});
const lastEditedBy = (login: string): Routes => ({
  send: {
    "POST graphql": {
      data: {
        node: { author: { login: "github-actions" }, editor: { login } },
      },
    },
  },
});

const api = (comments: IssueComment[], routes: Routes = {}) =>
  fakeApi({
    get: {
      [PULL]: { state: "open", user: AUTHOR, head: { sha: HEAD } },
      [AGREEMENT_NOW]: [{ sha: AGREEMENT_SHA }],
      ...routes.get,
    },
    getAll: {
      [COMMENTS]: comments,
      [QUEUE_REFS]: [],
      [ALL_OPEN_PULLS]: [],
      ...routes.getAll,
    },
    raw: {
      [textAt(AGREEMENT_SHA)]: agreementText(VERSION),
      [textAt(OLD_AGREEMENT_SHA)]: agreementText(),
      ...routes.raw,
    },
    send: routes.send,
  });

// Each read of the comments returns the next list, and the last one after that.
const readsInTurn = (gh: GhApi, lists: IssueComment[][]): GhApi => {
  let read = 0;
  return {
    ...gh,
    async getAll(path) {
      if (path !== COMMENTS) return gh.getAll(path);
      const list = lists[Math.min(read, lists.length - 1)] ?? [];
      read += 1;
      return list;
    },
  };
};

const inputs = (patch: Partial<ClaReportInputs> = {}): ClaReportInputs => ({
  repo: REPO,
  event: "pull_request",
  runUrl: RUN_URL,
  headSha: HEAD,
  selectResult: "success",
  kind: "source",
  pr: 7,
  member: false,
  ...patch,
});

const statuses = (calls: Call[]) =>
  calls.filter((c) => c.path.includes("/statuses/")).map((c) => c.body);
const writes = (calls: Call[]) =>
  calls.filter((c) => c.path.includes("/comments"));
const posted = (calls: Call[]) =>
  writes(calls).map((c) => String(c.body?.body));

const openRequest = async (routes: Routes = {}): Promise<IssueComment> => {
  const first = api([], routes);
  await reportCla(first.api, inputs());
  return { ...request(), body: posted(first.calls)[0] };
};

describe("acceptance", () => {
  it("finds the sentence in a comment from the author after the request", () => {
    const found = acceptance([request(), accepts()], AUTHOR, request());

    expect(found?.html_url).toBe(COMMENT_URL);
  });

  it("allows space around the sentence", () => {
    expect(
      acceptance([comment(AUTHOR, `\n  ${CLA_SENTENCE}\n`)], AUTHOR, request()),
    ).toBeDefined();
  });

  it.each([
    ["a comment from another user", comment(OTHER, CLA_SENTENCE)],
    [
      "the request comment of the bot, which quotes the sentence",
      comment(BOT, `${CLA_MARKER}\n> ${CLA_SENTENCE}`),
    ],
    [
      "the sentence with more text",
      comment(AUTHOR, `${CLA_SENTENCE} But not section 3.`),
    ],
    ["the sentence in a quote", comment(AUTHOR, `> ${CLA_SENTENCE}`)],
    ["another sentence", comment(AUTHOR, "I accept.")],
    [
      "a comment that the author edited into the sentence later",
      { ...accepts(), updated_at: "2026-12-04T08:00:00Z" },
    ],
    ["a comment with no body", { ...comment(AUTHOR, ""), body: null }],
    [
      "the sentence posted before the request, which named no text yet",
      accepts(REQUEST_ID - 1),
    ],
  ])("ignores %s", (_name, entry) => {
    expect(acceptance([entry], AUTHOR, request())).toBeUndefined();
  });

  it("matches the author by id, so a login that another user took over does not count", () => {
    const renamed = comment({ login: AUTHOR.login, id: 77 }, CLA_SENTENCE);

    expect(acceptance([renamed], AUTHOR, request())).toBeUndefined();
  });
});

describe("reportCla", () => {
  it("asks the author and names the current text and its version when there is no request yet", async () => {
    const { api: gh, calls } = api([]);

    expect(await reportCla(gh, inputs())).toBe("failure");

    expect(statuses(calls)).toEqual([
      {
        state: "failure",
        context: CLA_CONTEXT,
        description:
          "@octo-dev has not accepted the UiPath Contributor License Agreement.",
        target_url: `https://github.com/${REPO}/blob/${AGREEMENT_SHA}/CLA.md`,
      },
    ]);
    expect(writes(calls).map((c) => [c.method, c.path])).toEqual([
      ["POST", `repos/${REPO}/issues/7/comments`],
    ]);
    const [body] = posted(calls);
    expect(body?.startsWith(CLA_MARKER)).toBe(true);
    expect(body).toContain("@octo-dev");
    expect(body).toContain(["```text", CLA_SENTENCE, "```"].join("\n"));
    expect(body).toContain(
      `accept the [UiPath Contributor License Agreement](${CLA_URL}) ${VERSION} ([text of this version](https://github.com/${REPO}/blob/${AGREEMENT_SHA}/CLA.md)) before it can merge.`,
    );
  });

  it("does not count a sentence that the author posted before the request", async () => {
    const { api: gh, calls } = api([accepts(REQUEST_ID - 1), request()]);

    expect(await reportCla(gh, inputs())).toBe("failure");
    expect(statuses(calls)[0]?.state).toBe("failure");
    expect(posted(calls)[0]).not.toContain("accepted the");
  });

  it("records who accepted, when and the text that the request named", async () => {
    const { api: gh, calls } = api([request(), accepts()]);

    expect(await reportCla(gh, inputs())).toBe("success");

    expect(statuses(calls)).toEqual([
      {
        state: "success",
        context: CLA_CONTEXT,
        description:
          "@octo-dev accepted the UiPath Contributor License Agreement.",
        target_url: COMMENT_URL,
      },
    ]);
    expect(writes(calls).map((c) => [c.method, c.path])).toEqual([
      ["PATCH", `repos/${REPO}/issues/comments/${REQUEST_ID}`],
    ]);
    // CLA.md changed on the default branch after the request, so the newest commit is not the text the author read.
    // The commit the request named has no version line, so the record keeps the wording the request was posted with.
    expect(posted(calls)).toEqual([RECORD_BODY]);
  });

  it("records the version that the request named after CLA.md moves to the next one", async () => {
    const open = await openRequest();
    const { api: gh, calls } = api([open, accepts()], {
      get: { [AGREEMENT_NOW]: [{ sha: NEXT_AGREEMENT_SHA }] },
      raw: { [textAt(NEXT_AGREEMENT_SHA)]: agreementText("v.20270301") },
    });

    expect(await reportCla(gh, inputs())).toBe("success");

    const [record] = posted(calls);
    expect(record).toContain(
      `@octo-dev (GitHub user id 4242) accepted the [UiPath Contributor License Agreement](${CLA_URL}) ${VERSION} ([text of this version](https://github.com/${REPO}/blob/${AGREEMENT_SHA}/CLA.md)) on ${ACCEPTED_AT} in [this comment](${COMMENT_URL}).`,
    );
    expect(record).not.toContain("v.20270301");
    expect(record).not.toContain(NEXT_AGREEMENT_SHA);
  });

  it.each([
    ["deletes", [recorded()]],
    [
      "edits",
      [recorded(), { ...accepts(), updated_at: "2026-12-04T09:00:00Z" }],
    ],
  ])(
    "keeps the record when the author %s the acceptance",
    async (_verb, comments) => {
      const { api: gh, calls } = api(comments, lastEditedBy("github-actions"));

      expect(await reportCla(gh, inputs())).toBe("success");

      expect(writes(calls)).toEqual([]);
      expect(statuses(calls)).toEqual([
        {
          state: "success",
          context: CLA_CONTEXT,
          description:
            "@octo-dev accepted the UiPath Contributor License Agreement.",
          target_url: RECORD_URL,
        },
      ]);
      expect(calls.find((c) => c.path === "graphql")?.body?.id).toBe(
        `IC_${REQUEST_ID}`,
      );
    },
  );

  it.each([
    ["another account edited the record last", RECORD_BODY, OTHER.login],
    [
      "the record names another account",
      RECORD_BODY.replace("user id 4242", `user id ${OTHER.id}`),
      "github-actions",
    ],
  ])("reads the comments again when %s", async (_case, body, editor) => {
    const { api: gh, calls } = api(
      [{ ...recorded(), body }],
      lastEditedBy(editor),
    );

    expect(await reportCla(gh, inputs())).toBe("failure");

    expect(writes(calls).map((c) => [c.method, c.path])).toEqual([
      ["PATCH", `repos/${REPO}/issues/comments/${REQUEST_ID}`],
    ]);
    expect(posted(calls)[0]).toContain(
      "@octo-dev, this pull request adds or changes a node",
    );
  });

  it("reads no edit history while the acceptance is still there", async () => {
    const { api: gh, calls } = api([recorded(), accepts()]);

    expect(await reportCla(gh, inputs())).toBe("success");

    expect(calls.some((c) => c.path === "graphql")).toBe(false);
    expect(writes(calls)).toEqual([]);
  });

  it("keeps the text of an open request when CLA.md changes", async () => {
    const open = await openRequest({
      get: { [AGREEMENT_NOW]: [{ sha: OLD_AGREEMENT_SHA }] },
    });
    const { api: gh, calls } = api([open]);

    expect(await reportCla(gh, inputs())).toBe("failure");

    expect(writes(calls)).toEqual([]);
    expect(statuses(calls)[0]?.target_url).toBe(
      `https://github.com/${REPO}/blob/${OLD_AGREEMENT_SHA}/CLA.md`,
    );
  });

  it("turns its own failure into a success when the author accepts while it runs", async () => {
    const { api: base, calls } = api([]);
    const gh = readsInTurn(base, [[request()], [request(), accepts()]]);

    expect(await reportCla(gh, inputs())).toBe("success");

    expect(statuses(calls).map((s) => s?.state)).toEqual([
      "failure",
      "success",
    ]);
    const [record] = posted(calls).slice(-1);
    expect(record).toContain("accepted the [UiPath Contributor License");
  });

  it("ignores a comment of the author that copies the marker of the request", async () => {
    const forged = comment(
      AUTHOR,
      `${CLA_MARKER}\n[agreement](https://github.com/${REPO}/blob/${"0".repeat(40)}/CLA.md)`,
      40,
    );
    const { api: gh, calls } = api([forged, accepts()]);

    expect(await reportCla(gh, inputs())).toBe("failure");

    expect(writes(calls).map((c) => c.method)).toEqual(["POST"]);
    expect(posted(calls)[0]).toContain(`/blob/${AGREEMENT_SHA}/CLA.md`);
  });

  it("stops on a request that names no text, so no check passes without one", async () => {
    const broken = comment(BOT, `${CLA_MARKER}\nrequest`, REQUEST_ID);
    const { api: gh, calls } = api([broken, accepts()]);

    await expect(reportCla(gh, inputs())).rejects.toThrow(
      "names no commit of CLA.md",
    );
    expect(statuses(calls)).toEqual([]);
  });

  it("passes without a request when the author is a member of the organization", async () => {
    const { api: gh, calls } = api([]);

    expect(await reportCla(gh, inputs({ member: true }))).toBe("success");

    expect(statuses(calls)).toEqual([
      {
        state: "success",
        context: CLA_CONTEXT,
        description:
          "@octo-dev is a member of the UiPath organization, no agreement needed.",
        target_url: RUN_URL,
      },
    ]);
    expect(writes(calls)).toEqual([]);
  });

  it("passes without a request when Dependabot opened the pull request", async () => {
    const bot = { login: "dependabot[bot]", id: 49699333 };
    const { api: gh, calls } = api([], {
      get: { [PULL]: { state: "open", user: bot, head: { sha: HEAD } } },
    });

    expect(await reportCla(gh, inputs())).toBe("success");

    expect(statuses(calls)).toEqual([
      {
        state: "success",
        context: CLA_CONTEXT,
        description:
          "@dependabot[bot] is GitHub's Dependabot, no agreement needed.",
        target_url: RUN_URL,
      },
    ]);
    expect(writes(calls)).toEqual([]);
  });

  it("asks another GitHub App like a person", async () => {
    const other = { login: "some-app[bot]", id: 777 };
    const { api: gh } = api([], {
      get: { [PULL]: { state: "open", user: other, head: { sha: HEAD } } },
    });

    expect(await reportCla(gh, inputs())).toBe("failure");
  });

  it("checks the author of a pull request that select refused", async () => {
    const { api: gh, calls } = api([]);

    expect(await reportCla(gh, inputs({ kind: "invalid" }))).toBe("failure");
    expect(statuses(calls)[0]?.state).toBe("failure");
  });

  it("passes with no comment when no node folder changed", async () => {
    const { api: gh, calls } = api([]);

    expect(await reportCla(gh, inputs({ kind: "none" }))).toBe("success");

    expect(statuses(calls)).toEqual([
      {
        state: "success",
        context: CLA_CONTEXT,
        description: "No node folder changed, no agreement needed.",
        target_url: RUN_URL,
      },
    ]);
    expect(posted(calls)).toEqual([]);
  });

  it.each([
    ["select failed", { selectResult: "failure", kind: "", pr: 0 }],
    ["the kind is unknown", { kind: "other" }],
  ])("reports an error when %s", async (_name, patch) => {
    const { api: gh, calls } = api([]);

    expect(await reportCla(gh, inputs(patch))).toBe("failure");

    expect(statuses(calls).map((s) => [s?.state, s?.context])).toEqual([
      ["error", CLA_CONTEXT],
    ]);
    expect(posted(calls)).toEqual([]);
  });

  it("stops when CLA.md has no commit, so no check passes without a text", async () => {
    const { api: gh, calls } = api([], { get: { [AGREEMENT_NOW]: [] } });

    await expect(reportCla(gh, inputs())).rejects.toThrow(
      "CLA.md has no commit on the default branch",
    );
    expect(statuses(calls)).toEqual([]);
  });
});

describe("CLA.md", () => {
  it("names its version, so a request can record it", () => {
    const text = readFileSync(new URL("../CLA.md", import.meta.url), "utf8");

    expect(versionOf(text)).toBeDefined();
  });
});

describe("recheckCla", () => {
  const withStatuses = (
    comments: IssueComment[],
    list: { context: string; state: string }[],
    pull: Record<string, unknown> = {},
  ) =>
    api(comments, {
      get: {
        [PULL]: { state: "open", user: AUTHOR, head: { sha: HEAD }, ...pull },
        [STATUS]: { statuses: list },
      },
    });

  it("passes a failed check after the author accepts", async () => {
    const { api: gh, calls } = withStatuses(
      [request(), accepts()],
      [
        { context: "validate", state: "success" },
        { context: CLA_CONTEXT, state: "failure" },
      ],
    );

    expect(await recheckCla(gh, REPO, 7)).toBe("success");
    expect(statuses(calls)[0]).toMatchObject({
      state: "success",
      context: CLA_CONTEXT,
    });
  });

  it("passes a failed check for Dependabot without reading the comments", async () => {
    const { api: gh, calls } = withStatuses(
      [],
      [{ context: CLA_CONTEXT, state: "failure" }],
      { user: { login: "dependabot[bot]", id: 49699333 } },
    );

    expect(await recheckCla(gh, REPO, 7)).toBe("success");
    expect(statuses(calls)).toEqual([
      {
        state: "success",
        context: CLA_CONTEXT,
        description:
          "@dependabot[bot] is GitHub's Dependabot, no agreement needed.",
        target_url: CLA_URL,
      },
    ]);
    expect(writes(calls)).toEqual([]);
  });

  it("keeps a failed check when the new comment does not accept", async () => {
    const { api: gh, calls } = withStatuses(
      [request(), comment(OTHER, CLA_SENTENCE)],
      [{ context: CLA_CONTEXT, state: "failure" }],
    );

    expect(await recheckCla(gh, REPO, 7)).toBe("failure");
    expect(statuses(calls)[0]?.state).toBe("failure");
  });

  it.each([
    ["the gate has not judged the commit yet", []],
    [
      "the gate found that no agreement is needed",
      [{ context: CLA_CONTEXT, state: "success" }],
    ],
    ["only another check failed", [{ context: "validate", state: "failure" }]],
  ])("posts nothing when %s", async (_name, list) => {
    const { api: gh, calls } = withStatuses([request(), accepts()], list);

    expect(await recheckCla(gh, REPO, 7)).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("posts nothing on a closed pull request", async () => {
    const { api: gh, calls } = withStatuses(
      [request(), accepts()],
      [{ context: CLA_CONTEXT, state: "failure" }],
      { state: "closed" },
    );

    expect(await recheckCla(gh, REPO, 7)).toBe("skipped");
    expect(calls).toEqual([]);
  });
});

describe("cla on a commit that another pull request shares", () => {
  const QUEUE_REF = {
    ref: "refs/heads/gh-readonly-queue/main/pr-5-0000000",
    object: { sha: HEAD },
  };
  const failed = {
    [STATUS]: { statuses: [{ context: CLA_CONTEXT, state: "failure" }] },
  };
  const open = (number: number) => ({ number, head: { sha: HEAD } });
  const quiet = () => vi.spyOn(console, "log").mockImplementation(() => {});
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not pass the check from a newer pull request that holds a record", async () => {
    quiet();
    const { api: gh, calls } = api([recorded()], {
      ...lastEditedBy("github-actions"),
      get: failed,
      getAll: { [ALL_OPEN_PULLS]: [open(5), open(7)] },
    });

    expect(await recheckCla(gh, REPO, 7)).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("does not pass the check of the older pull request while a newer one shares its head", async () => {
    quiet();
    const { api: gh, calls } = api([recorded()], {
      ...lastEditedBy("github-actions"),
      get: failed,
      getAll: { [ALL_OPEN_PULLS]: [open(7), open(9)] },
    });

    expect(await recheckCla(gh, REPO, 7)).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("does not pass the check on a merge queue commit", async () => {
    quiet();
    const { api: gh, calls } = api([request(), accepts()], {
      get: failed,
      getAll: { [QUEUE_REFS]: [QUEUE_REF], [ALL_OPEN_PULLS]: [open(7)] },
    });

    expect(await recheckCla(gh, REPO, 7)).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "an older open pull request has the same head",
      { [ALL_OPEN_PULLS]: [open(5), open(7)] },
    ],
    [
      "a newer open pull request has the same head",
      { [ALL_OPEN_PULLS]: [open(7), open(9)] },
    ],
    ["the head is a merge queue commit", { [QUEUE_REFS]: [QUEUE_REF] }],
  ])(
    "posts no status and no request from the gate when %s",
    async (_name, getAll) => {
      quiet();
      const { api: gh, calls } = api([], { getAll });

      expect(await reportCla(gh, inputs())).toBe("skipped");
      expect(calls).toEqual([]);
    },
  );

  it("posts the select failure when its own pull request is the only one on the head", async () => {
    const { api: gh, calls } = api([], {
      getAll: { [ALL_OPEN_PULLS]: [open(7)] },
    });

    expect(
      await reportCla(gh, inputs({ selectResult: "failure", kind: "", pr: 0 })),
    ).toBe("failure");
    expect(statuses(calls).map((s) => [s?.state, s?.context])).toEqual([
      ["error", CLA_CONTEXT],
    ]);
  });

  it("posts nothing on a select failure when two open pull requests share the head", async () => {
    quiet();
    const { api: gh, calls } = api([], {
      getAll: { [ALL_OPEN_PULLS]: [open(5), open(7)] },
    });

    expect(
      await reportCla(gh, inputs({ selectResult: "failure", kind: "", pr: 0 })),
    ).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("posts the check of a merge queue run on its queue commit", async () => {
    const { api: gh, calls } = api([], {
      getAll: { [QUEUE_REFS]: [QUEUE_REF], [ALL_OPEN_PULLS]: [open(5)] },
    });

    expect(await reportCla(gh, inputs({ event: "merge_group" }))).toBe(
      "failure",
    );
    expect(statuses(calls)).toEqual([
      expect.objectContaining({ state: "failure", context: CLA_CONTEXT }),
    ]);
  });
});
