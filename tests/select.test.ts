import { describe, expect, it } from "vitest";
import {
  type ChangedFile,
  classifyFiles,
  outputsOf,
  type SelectInput,
  selectEvent,
  selectPullRequest,
} from "../scripts/select.ts";
import { BASE, fakeApi, HEAD, OPEN_PULLS, REPO } from "./fake-api.ts";

const PATH = "nodes/acme/data-cleanup.yaml";
const input: SelectInput = {
  repo: REPO,
  defaultBranch: "main",
  baseSha: BASE,
  headSha: HEAD,
};

const file = (filename: string, status = "added"): ChangedFile => ({
  filename,
  status,
});

describe("classifyFiles", () => {
  it.each(["added", "modified"])(
    "marks a flat registration file %s invalid and points to submit",
    (status) => {
      const result = classifyFiles([file(PATH, status)]);
      expect(result.kind).toBe("invalid");
      expect("reason" in result && result.reason).toContain("submit command");
    },
  );

  it("ignores a pull request that touches nothing under nodes/", () => {
    expect(classifyFiles([file("README.md")])).toEqual({ kind: "none" });
    expect(classifyFiles([])).toEqual({ kind: "none" });
  });

  it("ignores a pull request that touches only a publisher README", () => {
    expect(classifyFiles([file("nodes/uipath/README.md")])).toEqual({
      kind: "none",
    });
  });

  it("refuses a node pull request that also touches its publisher README", () => {
    const result = classifyFiles([
      file("nodes/acme/functions/data-cleanup/registration.yaml"),
      file("nodes/acme/README.md"),
    ]);
    expect(result.kind).toBe("invalid");
    expect("reason" in result && result.reason).toContain(
      "touches only nodes/acme/functions/data-cleanup/, found nodes/acme/README.md",
    );
  });

  it.each(["starter/package.json", "starter/functions/cleanRecord.ts"])(
    "ignores a pull request that touches only %s",
    (filename) => {
      expect(classifyFiles([file(filename)])).toEqual({ kind: "none" });
    },
  );

  it("lets a pull request that only removes flat registration files pass", () => {
    expect(
      classifyFiles([
        file(PATH, "removed"),
        file("nodes/acme/other.yaml", "removed"),
        file("docs/ARCHITECTURE.md", "modified"),
      ]),
    ).toEqual({ kind: "none" });
  });

  it.each([
    ["a second file", [file(PATH), file("README.md")]],
    ["two registration files", [file(PATH), file("nodes/acme/other.yaml")]],
    [
      "a removal next to an added registration file",
      [file(PATH, "removed"), file("nodes/acme/other.yaml")],
    ],
    [
      "a removed file that is not yaml",
      [file("nodes/acme/data.json", "removed")],
    ],
    ["the removed placeholder", [file("nodes/.gitkeep", "removed")]],
    [
      "a renamed file",
      [{ ...file(PATH, "renamed"), previous_filename: "x.md" }],
    ],
    [
      "a rename out of nodes/",
      [{ ...file("docs/x.md", "renamed"), previous_filename: PATH }],
    ],
    ["a file that is not yaml", [file("nodes/acme/data-cleanup.json")]],
    ["an upper case path", [file("nodes/Acme/data-cleanup.yaml")]],
    ["a traversal", [file("nodes/../.github/workflows/gate.yml")]],
    ["the placeholder", [file("nodes/.gitkeep")]],
  ])("rejects %s", (_name, files) => {
    expect(classifyFiles(files)).toMatchObject({
      kind: "invalid",
      reason: expect.stringContaining("no longer gated"),
    });
  });

  it("marks a policy change next to a node folder invalid", () => {
    expect(
      classifyFiles([
        file("nodes/acme/functions/data-cleanup/registration.yaml"),
        file("policy/allowed-dependencies.yaml", "modified"),
      ]),
    ).toEqual({
      kind: "invalid",
      reason:
        "A source pull request touches only nodes/acme/functions/data-cleanup/, found policy/allowed-dependencies.yaml",
    });
  });

  it("reads a nested path as a node folder and refuses its file", () => {
    expect(
      classifyFiles([file("nodes/acme/functions/sub/data-cleanup.yaml")]),
    ).toEqual({
      kind: "invalid",
      reason: '"data-cleanup.yaml" is not on the source file allow list',
    });
  });
});

function setup(
  options: {
    state?: string;
    files?: ChangedFile[];
    changed?: unknown;
    liveHead?: unknown;
  } = {},
) {
  const pr = {
    number: 7,
    state: options.state ?? "open",
    head: { sha: HEAD },
    base: { ref: "main", repo: { full_name: REPO } },
  };
  const files = options.files ?? [file(PATH)];
  return fakeApi({
    getAll: {
      [OPEN_PULLS]: [pr],
      [`repos/${REPO}/pulls/7/files?per_page=100`]: files,
    },
    get: {
      [`repos/${REPO}/pulls/7`]: {
        changed_files: "changed" in options ? options.changed : files.length,
        head: { sha: "liveHead" in options ? options.liveHead : HEAD },
        base: { ref: "main" },
      },
    },
  }).api;
}

describe("selectPullRequest", () => {
  it("marks a flat registration pull request invalid because the gate no longer fetches an author release", async () => {
    const result = await selectPullRequest(setup(), input);
    expect(result).toMatchObject({ kind: "invalid", pr: 7, headSha: HEAD });
    expect("reason" in result && result.reason).toContain("submit command");
  });

  it("returns none when the pull request touches no registration", async () => {
    const api = setup({ files: [file("README.md")] });
    expect(await selectPullRequest(api, input)).toEqual({
      kind: "none",
      pr: 7,
      headSha: HEAD,
    });
  });

  const docs = (count: number) =>
    Array.from({ length: count }, (_, i) => file(`docs/${i}.md`));

  it.each([
    [
      "it changes more files than the limit",
      { files: [file("README.md")], changed: 1001 },
      "changes 1000 files at most, and this one changes 1001",
    ],
    [
      "the list holds fewer files than it changes",
      { files: [file("README.md")], changed: 2 },
      "incomplete (listed 1, changed 2)",
    ],
    [
      "the list holds more files than it changes",
      { files: docs(2), changed: 1 },
      "incomplete (listed 2, changed 1)",
    ],
    [
      "it reports no file count",
      { files: [file("README.md")], changed: undefined },
      "no count of changed files (found undefined)",
    ],
    [
      "the file count is not a number",
      { files: [file("README.md")], changed: "1" },
      "no count of changed files (found 1)",
    ],
    [
      "the file count is not a whole number",
      { files: [file("README.md")], changed: 1.5 },
      "no count of changed files (found 1.5)",
    ],
    [
      "its head moved before select read the file list",
      { files: [file("README.md")], liveHead: BASE },
      `moved to ${BASE} while select ran`,
    ],
    [
      "it reports no head",
      { files: [file("README.md")], liveHead: null },
      "moved to null while select ran",
    ],
  ])("marks a pull request invalid when %s", async (_name, options, reason) => {
    const result = await selectPullRequest(setup(options), input);
    expect(result).toMatchObject({ kind: "invalid", pr: 7, headSha: HEAD });
    expect("reason" in result && result.reason).toContain(reason);
  });

  it("classifies a pull request that changes exactly the limit", async () => {
    const api = setup({ files: docs(1000) });
    expect(await selectPullRequest(api, input)).toMatchObject({ kind: "none" });
  });

  it("marks a pull request invalid when its head moves while the files are listed", async () => {
    const api = setup({ files: [file("README.md")] });
    const get = api.get;
    let reads = 0;
    api.get = async (path) =>
      path === `repos/${REPO}/pulls/7` && ++reads === 2
        ? { changed_files: 1, head: { sha: BASE } }
        : get(path);
    expect(await selectPullRequest(api, input)).toMatchObject({
      kind: "invalid",
      headSha: HEAD,
      reason: expect.stringContaining(`moved to ${BASE} while select ran`),
    });
    expect(reads).toBe(2);
  });

  it("marks a pull request invalid when its file count changes while the files are listed", async () => {
    const api = setup({ files: [file("README.md")] });
    const get = api.get;
    let reads = 0;
    api.get = async (path) =>
      path === `repos/${REPO}/pulls/7` && ++reads === 2
        ? { changed_files: 2, head: { sha: HEAD }, base: { ref: "main" } }
        : get(path);
    expect(await selectPullRequest(api, input)).toMatchObject({
      kind: "invalid",
      headSha: HEAD,
      reason: expect.stringContaining("moved from 1 to 2 while select ran"),
    });
    expect(reads).toBe(2);
  });

  it.each([1, 2])(
    "marks a pull request invalid when its base moves away from the default branch by read %i",
    async (moved) => {
      const api = setup({ files: [file("README.md")] });
      const get = api.get;
      let reads = 0;
      api.get = async (path) =>
        path === `repos/${REPO}/pulls/7` && ++reads === moved
          ? { changed_files: 1, head: { sha: HEAD }, base: { ref: "other" } }
          : get(path);
      expect(await selectPullRequest(api, input)).toMatchObject({
        kind: "invalid",
        headSha: HEAD,
        reason: expect.stringContaining(
          "The base of the pull request moved to other while select ran",
        ),
      });
    },
  );

  it("does not list the files of a pull request over the limit", async () => {
    const api = fakeApi({
      getAll: {
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: HEAD },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
      },
      get: {
        [`repos/${REPO}/pulls/7`]: {
          changed_files: 5000,
          head: { sha: HEAD },
          base: { ref: "main" },
        },
      },
    }).api;
    expect(await selectPullRequest(api, input)).toMatchObject({
      kind: "invalid",
      reason: expect.stringContaining("this one changes 5000"),
    });
  });

  it("fails when the head moved or two pull requests share the head", async () => {
    const moved = fakeApi({
      getAll: {
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: BASE },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
      },
    }).api;
    await expect(selectPullRequest(moved, input)).rejects.toThrow("found 0");
    const open = (number: number) => ({
      number,
      state: "open",
      head: { sha: HEAD },
      base: { ref: "main", repo: { full_name: REPO } },
    });
    const shared = fakeApi({
      getAll: {
        [OPEN_PULLS]: [open(7), open(8)],
      },
    }).api;
    await expect(selectPullRequest(shared, input)).rejects.toThrow("found 2");
  });

  it.each([
    ["a closed pull request", { state: "closed" }],
    [
      "another base branch",
      { base: { ref: "dev", repo: { full_name: REPO } } },
    ],
    [
      "another base repository",
      { base: { ref: "main", repo: { full_name: "x/y" } } },
    ],
  ])("ignores %s", async (_name, patch) => {
    const pr = {
      number: 7,
      state: "open",
      head: { sha: HEAD },
      base: { ref: "main", repo: { full_name: REPO } },
      ...patch,
    };
    const api = fakeApi({
      getAll: { [OPEN_PULLS]: [pr] },
    }).api;
    await expect(selectPullRequest(api, input)).rejects.toThrow("found 0");
  });

  const fromRepo = (number: number, full_name: string) => ({
    number,
    state: "open",
    head: { sha: HEAD, repo: { full_name } },
    base: { ref: "main", repo: { full_name: REPO } },
  });
  // GitHub does not return a pull request from a fork for commits/{sha}/pulls.
  const listing = (...prs: ReturnType<typeof fromRepo>[]) =>
    fakeApi({
      getAll: {
        [`repos/${REPO}/commits/${HEAD}/pulls?per_page=100`]: [],
        [OPEN_PULLS]: prs,
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [file("README.md")],
      },
      get: {
        [`repos/${REPO}/pulls/7`]: {
          changed_files: 1,
          head: { sha: HEAD },
          base: { ref: "main" },
        },
      },
    }).api;

  it("selects a pull request whose head is in a fork", async () => {
    const api = listing(fromRepo(7, "outsider/uipath-extensions"));
    expect(await selectPullRequest(api, input)).toEqual({
      kind: "none",
      pr: 7,
      headSha: HEAD,
    });
  });

  it("fails when pull requests from two repositories share the head", async () => {
    const api = listing(
      fromRepo(7, REPO),
      fromRepo(8, "outsider/uipath-extensions"),
    );
    await expect(selectPullRequest(api, input)).rejects.toThrow("found 2");
  });

  it("counts a pull request that is listed on two pages once", async () => {
    const api = listing(fromRepo(7, REPO), fromRepo(7, REPO));
    expect(await selectPullRequest(api, input)).toMatchObject({ pr: 7 });
  });

  it("encodes the base branch in the list query", async () => {
    const branch = "release/a&b";
    const pr = fromRepo(7, REPO);
    const api = fakeApi({
      getAll: {
        [`repos/${REPO}/pulls?state=open&base=release%2Fa%26b&per_page=100`]: [
          { ...pr, base: { ...pr.base, ref: branch } },
        ],
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [file("README.md")],
      },
      get: {
        [`repos/${REPO}/pulls/7`]: {
          changed_files: 1,
          head: { sha: HEAD },
          base: { ref: branch },
        },
      },
    }).api;
    expect(
      await selectPullRequest(api, { ...input, defaultBranch: branch }),
    ).toMatchObject({ pr: 7 });
  });

  it("rejects malformed shas before any request", async () => {
    await expect(
      selectPullRequest(setup(), { ...input, headSha: "HEAD" }),
    ).rejects.toThrow("invalid head sha");
    await expect(
      selectPullRequest(setup(), { ...input, repo: "../x" }),
    ).rejects.toThrow("invalid repo");
  });
});

describe("selectEvent", () => {
  const QUEUE = "9".repeat(40);
  const queued = { ...input, headSha: QUEUE };
  const entry = (
    oid: unknown,
    headRefOid: unknown = HEAD,
    number: unknown = 7,
  ) => ({
    headCommit: { oid },
    pullRequest: { number, headRefOid },
  });
  const queueApi = (queue: unknown) =>
    fakeApi({
      getAll: {
        [OPEN_PULLS]: [
          {
            number: 7,
            state: "open",
            head: { sha: HEAD },
            base: { ref: "main", repo: { full_name: REPO } },
          },
        ],
        [`repos/${REPO}/pulls/7/files?per_page=100`]: [file("README.md")],
      },
      get: {
        [`repos/${REPO}/pulls/7`]: {
          changed_files: 1,
          head: { sha: HEAD },
          base: { ref: "main" },
        },
      },
      send: {
        "POST graphql": { data: { repository: { mergeQueue: queue } } },
      },
    });
  const entries = (nodes: unknown, hasNextPage: unknown = false) => ({
    entries: { pageInfo: { hasNextPage }, nodes },
  });

  it("selects the pull request of a merge queue commit by the head of that pull request", async () => {
    const { api, calls } = queueApi(
      entries([entry("8".repeat(40), BASE), entry(QUEUE)]),
    );
    expect(await selectEvent(api, "merge_group", queued)).toEqual({
      kind: "none",
      pr: 7,
      headSha: HEAD,
    });
    expect(calls.map((call) => call.path)).toEqual(["graphql"]);
    expect(String(calls[0]?.body?.query)).toContain(
      'repository(owner: "UiPath", name: "uipath-extensions") { mergeQueue(branch: "main")',
    );
  });

  describe("with a second open pull request on the same head commit", () => {
    const pull = (number: number, repo: string, ref: string) => ({
      number,
      state: "open",
      head: { sha: HEAD, ref, repo: { full_name: repo } },
      base: { ref: "main", repo: { full_name: REPO } },
    });
    const twinApi = (twin = pull(9, "mallory/fork", "copy")) =>
      fakeApi({
        getAll: {
          [OPEN_PULLS]: [pull(7, "acme/fork", "register/acme__node"), twin],
          [`repos/${REPO}/pulls/7/files?per_page=100`]: [file("README.md")],
        },
        get: {
          [`repos/${REPO}/pulls/7`]: { changed_files: 1, head: { sha: HEAD } },
        },
        send: {
          "POST graphql": {
            data: {
              repository: {
                mergeQueue: entries([entry(QUEUE, HEAD, 7)]),
              },
            },
          },
        },
      }).api;

    it("selects the pull request of the run's head repository and branch", async () => {
      expect(
        await selectEvent(twinApi(), "pull_request", {
          ...input,
          headRepo: "acme/fork",
          headBranch: "register/acme__node",
        }),
      ).toMatchObject({ pr: 7, headSha: HEAD });
    });

    it("tells apart a pull request on the same branch name from another repository", async () => {
      expect(
        await selectEvent(
          twinApi(pull(9, "mallory/fork", "register/acme__node")),
          "pull_request",
          {
            ...input,
            headRepo: "acme/fork",
            headBranch: "register/acme__node",
          },
        ),
      ).toMatchObject({ pr: 7, headSha: HEAD });
    });

    it("selects the queued pull request by its number", async () => {
      expect(
        await selectEvent(twinApi(), "merge_group", {
          ...queued,
          headRepo: "UiPath/uipath-extensions",
          headBranch: "gh-readonly-queue/main/pr-7",
        }),
      ).toMatchObject({ pr: 7, headSha: HEAD });
    });

    it("fails a run whose head branch matches no pull request", async () => {
      await expect(
        selectEvent(twinApi(), "pull_request", {
          ...input,
          headRepo: "acme/fork",
          headBranch: "other",
        }),
      ).rejects.toThrow(
        `expected one open pull request with head ${HEAD} from acme/fork:other, found 0`,
      );
    });
  });

  it("reads no merge queue for a pull request run", async () => {
    const { api, calls } = queueApi(entries([]));
    expect(await selectEvent(api, "pull_request", input)).toMatchObject({
      pr: 7,
      headSha: HEAD,
    });
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "no entry has the commit",
      entries([entry(BASE)]),
      `expected one merge queue entry with head ${QUEUE}, found 0`,
    ],
    [
      "two entries have the commit",
      entries([entry(QUEUE), entry(QUEUE)]),
      `expected one merge queue entry with head ${QUEUE}, found 2`,
    ],
    [
      "the branch has no merge queue",
      null,
      "the merge queue could not be read in full",
    ],
    [
      "the queue has a second page",
      entries([entry(QUEUE)], true),
      "the merge queue could not be read in full",
    ],
    [
      "the queue reports no page state",
      entries([entry(QUEUE)], null),
      "the merge queue could not be read in full",
    ],
    [
      "the entry names no pull request head",
      entries([entry(QUEUE, null)]),
      "invalid pull request head sha",
    ],
    [
      "the entry names no pull request number",
      entries([entry(QUEUE, HEAD, null)]),
      "invalid pull request number in the merge queue entry",
    ],
    [
      "the entry names pull request number 0",
      entries([entry(QUEUE, HEAD, 0)]),
      "invalid pull request number in the merge queue entry",
    ],
    [
      "the entry names a pull request number that is not an integer",
      entries([entry(QUEUE, HEAD, 1.5)]),
      "invalid pull request number in the merge queue entry",
    ],
    [
      "the entry names a head that the pull request has left",
      entries([entry(QUEUE, BASE)]),
      `expected one open pull request with head ${BASE} and number #7, found 0`,
    ],
  ])("fails a merge queue run when %s", async (_name, queue, message) => {
    await expect(
      selectEvent(queueApi(queue).api, "merge_group", queued),
    ).rejects.toThrow(message);
  });

  it.each(["push", "pull_request_target", ""])(
    "refuses the event %j before any request",
    async (event) => {
      const { api, calls } = queueApi(entries([entry(QUEUE)]));
      await expect(selectEvent(api, event, queued)).rejects.toThrow(
        "select does not handle the event",
      );
      expect(calls).toEqual([]);
    },
  );
});

describe("outputsOf", () => {
  it("flattens a reason onto one line", () => {
    const outputs = outputsOf({
      kind: "invalid",
      pr: 1,
      headSha: HEAD,
      reason: "a\nb\r\nc\u0007d",
    });
    expect(outputs.reason).toBe("a b c d");
  });

  it("gives a source pull request no repository or digest outputs", () => {
    const outputs = outputsOf({
      kind: "source",
      pr: 1,
      headSha: HEAD,
      node: "acme/data-cleanup",
      version: "1.2.0",
    });
    expect(Object.keys(outputs).sort()).toEqual([
      "head_sha",
      "kind",
      "node",
      "pr",
      "version",
    ]);
  });

  it("only sets node fields for a source pull request", () => {
    expect(
      Object.keys(outputsOf({ kind: "none", pr: 1, headSha: HEAD })),
    ).toEqual(["kind", "pr", "head_sha"]);
  });
});
