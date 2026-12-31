import { describe, expect, it, vi } from "vitest";
import { type ExecResult, withToken } from "../scripts/exec.ts";
import { createApi, type GhApi } from "../scripts/gh-api.ts";
import { MARKER, upsertComment } from "../scripts/post-report.ts";
import {
  type Author,
  expectedVersions,
  failedLegs,
  judge,
  nextState,
  publishStatus,
  renderStatus,
  STATUS_MARKER,
  type Status,
  type Timing,
  type WatchRun,
} from "../scripts/publish-status.ts";
import { asSourceRegistration } from "../scripts/registration.ts";
import { BASE, fakeApi, HEAD, REPO, registration } from "./fake-api.ts";

const WF = "acme/example";
const NODE_FILE = "nodes/acme/functions/data-cleanup/registration.yaml";
const START = Date.parse("2026-11-24T18:00:00Z");
const T0 = new Date(START).toISOString();
const RUN_URL = (id: number) => `https://github.com/${WF}/actions/runs/${id}`;
const alice: Author = { login: "alice", type: "User" };

const approved = (...entries: [string, string][]): string =>
  `[${entries
    .map(
      ([version, status]) =>
        `{version: "${version}", status: ${status}, status_reason: null, status_date: "2026-11-24"}`,
    )
    .join(", ")}]`;
const reg = (...entries: [string, string][]) =>
  registration({ approved: approved(...entries) });

const at = (seconds: number): string =>
  new Date(START + seconds * 1000).toISOString();

interface RunSpec {
  id: number;
  status: string;
  conclusion: string | null;
  created: number;
  updated: number;
}

const watchRun = (spec: RunSpec): WatchRun => ({
  id: spec.id,
  status: spec.status,
  conclusion: spec.conclusion,
  runConclusion: spec.conclusion,
  url: RUN_URL(spec.id),
  createdAt: at(spec.created),
  updatedAt: at(spec.updated),
});

const apiRun = (spec: RunSpec) => ({
  id: spec.id,
  status: spec.status,
  conclusion: spec.conclusion,
  html_url: RUN_URL(spec.id),
  created_at: at(spec.created),
  updated_at: at(spec.updated),
});

const finished = (
  id: number,
  conclusion: string,
  created: number,
  updated: number,
): RunSpec => ({ id, status: "completed", conclusion, created, updated });
const active = (id: number, status: string, created: number): RunSpec => ({
  id,
  status,
  conclusion: null,
  created,
  updated: created,
});

describe("expectedVersions", () => {
  const parse = (...entries: [string, string][]) =>
    asSourceRegistration(reg(...entries));

  it("expects every listed version of a new registration", () => {
    expect(
      expectedVersions(
        undefined,
        parse(["1.0.0", "listed"], ["0.9.0", "yanked"]),
      ),
    ).toEqual([{ id: "acme/data-cleanup", version: "1.0.0" }]);
  });

  it("expects only the versions that became listed", () => {
    expect(
      expectedVersions(
        parse(["1.0.0", "listed"]),
        parse(["1.0.0", "listed"], ["1.1.0", "listed"]),
      ),
    ).toEqual([{ id: "acme/data-cleanup", version: "1.1.0" }]);
  });

  it("expects a version that went from yanked back to listed", () => {
    expect(
      expectedVersions(parse(["1.0.0", "yanked"]), parse(["1.0.0", "listed"])),
    ).toEqual([{ id: "acme/data-cleanup", version: "1.0.0" }]);
  });

  it("expects the control entry for a yank", () => {
    expect(
      expectedVersions(parse(["1.0.0", "listed"]), parse(["1.0.0", "yanked"])),
    ).toEqual([
      {
        id: "acme/data-cleanup",
        version: "1.0.0",
        control: {
          status: "yanked",
          package: "uipath-extensions.acme.data-cleanup",
        },
      },
    ]);
  });
});

describe("nextState", () => {
  const GRACE = 90_000;
  const now = (seconds: number) => START + seconds * 1000;

  it("waits when no run exists yet", () => {
    expect(nextState([], now(10), GRACE)).toEqual({ action: "wait" });
  });

  it("drops a cancelled run", () => {
    const runs = [watchRun(finished(1, "cancelled", 5, 6))];
    expect(nextState(runs, now(500), GRACE)).toEqual({ action: "wait" });
  });

  it("verifies a run that succeeded", () => {
    const run = watchRun(finished(1, "success", 5, 200));
    expect(nextState([run], now(210), GRACE)).toEqual({
      action: "verify",
      run,
    });
  });

  it("reports building for a queued run", () => {
    const run = watchRun(active(1, "queued", 5));
    expect(nextState([run], now(10), GRACE)).toEqual({
      action: "building",
      run,
    });
  });

  it.each(["waiting", "pending", "requested"])(
    "keeps reporting building for a %s run after the grace period",
    (status) => {
      const run = watchRun(active(1, status, 5));
      expect(nextState([run], now(500), GRACE)).toEqual({
        action: "building",
        run,
      });
    },
  );

  it("reports building for a run in progress, the oldest first", () => {
    const old = watchRun(active(1, "in_progress", 5));
    const newer = watchRun(active(2, "queued", 50));
    expect(nextState([newer, old], now(60), GRACE)).toEqual({
      action: "building",
      run: old,
    });
  });

  it("waits for a retry while the newest failure is under 90 seconds old", () => {
    const runs = [watchRun(finished(1, "failure", 5, 100))];
    expect(nextState(runs, now(189), GRACE)).toEqual({ action: "wait" });
  });

  it("reports failed with the newest run after 90 seconds", () => {
    const first = watchRun(finished(1, "failure", 5, 100));
    const retry = watchRun(finished(2, "failure", 101, 200));
    expect(nextState([first, retry], now(290), GRACE)).toEqual({
      action: "failed",
      run: retry,
    });
  });

  it("prefers a retry that is running over a failed run", () => {
    const failed = watchRun(finished(1, "failure", 5, 100));
    const retry = watchRun(active(2, "queued", 101));
    expect(nextState([failed, retry], now(500), GRACE)).toEqual({
      action: "building",
      run: retry,
    });
  });

  it("prefers a retry that passed over a failed run", () => {
    const failed = watchRun(finished(1, "failure", 5, 100));
    const retry = watchRun(finished(2, "success", 101, 200));
    expect(nextState([failed, retry], now(500), GRACE)).toEqual({
      action: "verify",
      run: retry,
    });
  });

  it("counts a timed out run as a failure", () => {
    const run = watchRun(finished(1, "timed_out", 5, 100));
    expect(nextState([run], now(190), GRACE)).toEqual({
      action: "failed",
      run,
    });
  });
});

describe("failedLegs", () => {
  const item = { id: "a/b", version: "1.0.0" };
  const failed = (name: string) => ({ name, conclusion: "failure" });

  it.each([
    "pack-packages a__b__1.0.0",
    "build-packages a__b__1.0.0",
    "release-packages a__b__1.0.0",
    "release-packages (a/b, 1.0.0, a__b__1.0.0)",
  ])("names the failed leg %s", (name) => {
    expect(failedLegs([failed(name)], [item])).toEqual([name]);
  });

  it.each([
    "build-packages a__b__1.0.0-rc.1",
    "release-packages (a/b, 1.0.0-rc.1, a__b__1.0.0-rc.1)",
    "build-packages xa__b__1.0.0",
    "notify a__b__1.0.0",
  ])("does not take %s for a leg of a__b__1.0.0", (name) => {
    expect(failedLegs([failed(name)], [item])).toEqual([]);
  });

  it.each(["success", "skipped", null])(
    "does not name an own leg that reads %s",
    (conclusion) => {
      expect(
        failedLegs(
          [{ name: "build-packages a__b__1.0.0", conclusion }],
          [item],
        ),
      ).toEqual([]);
    },
  );
});

describe("judge", () => {
  const item = { id: "rliuup/fuzzy-match", version: "1.0.0" };
  const job = (name: string, conclusion: string) => ({ name, conclusion });
  const catalog = job("catalog (prod)", "success");

  it("passes a failed run in which only the legs of another node failed", () => {
    const jobs = [
      job("build-packages rliuup__brave-search__1.0.0", "failure"),
      job("notify-catalog", "failure"),
      catalog,
    ];
    expect(judge("failure", jobs, [item])).toBe("success");
  });

  it("fails a green run in which an own leg was cancelled", () => {
    const jobs = [
      job("build-packages rliuup__fuzzy-match__1.0.0", "cancelled"),
      catalog,
    ];
    expect(judge("success", jobs, [item])).toBe("failure");
  });

  it.each(["failure", "timed_out", "cancelled"])(
    "fails a yank when publish (prod) reads %s",
    (conclusion) => {
      const jobs = [job("publish (prod)", conclusion), catalog];
      expect(judge("failure", jobs, [])).toBe("failure");
    },
  );

  it("leaves a failed publish (prod) to the index lookup when a version is expected", () => {
    const jobs = [job("publish (prod)", "failure"), catalog];
    expect(judge("failure", jobs, [item])).toBe("success");
  });

  it.each([
    ["success", "dry"],
    ["failure", "failure"],
    ["timed_out", "failure"],
  ])("reads a %s run without the prod catalog as %s", (run, verdict) => {
    expect(judge(run, [job("catalog (prod)", "skipped")], [item])).toBe(
      verdict,
    );
  });
});

const folderOf = (id: string) => `nodes/${id.replace("/", "/functions/")}`;
const NODE_URL = (id: string) =>
  `https://github.com/${REPO}/tree/main/${folderOf(id)}`;

describe("renderStatus", () => {
  const item = {
    id: "acme/data-cleanup",
    version: "1.1.0",
    folder: folderOf("acme/data-cleanup"),
  };
  const url = RUN_URL(9);
  const render = (status: Status, author: Author = alice) =>
    renderStatus(status, author, REPO).split("\n");

  const rows: [string, Status, string][] = [
    [
      "started",
      { state: "started" },
      "**Status: Merged.** The index build was started. It usually takes about 5 minutes.",
    ],
    [
      "building",
      { state: "building", runUrl: url },
      "**Status: Publishing.** The index build is running.",
    ],
    [
      "ready",
      { state: "ready", runUrl: url, items: [item], sequence: 1795544649 },
      `**Status: Published.** \`acme/data-cleanup@1.1.0\` is in the prod index (sequence 1795544649).\nNode: ${NODE_URL("acme/data-cleanup")}`,
    ],
    [
      "ready with two versions",
      {
        state: "ready",
        runUrl: url,
        items: [
          item,
          {
            id: "acme/other",
            version: "2.0.0",
            folder: folderOf("acme/other"),
          },
        ],
        sequence: 5,
      },
      `**Status: Published.** \`acme/data-cleanup@1.1.0\`, \`acme/other@2.0.0\` are in the prod index (sequence 5).\nNode: ${NODE_URL("acme/data-cleanup")}\nNode: ${NODE_URL("acme/other")}`,
    ],
    [
      "ready, no version",
      { state: "ready-no-version", runUrl: url },
      "**Status: Build completed.** No version change was verified.",
    ],
    [
      "failed",
      { state: "failed", runUrl: url, jobs: [] },
      "**Status: Publish failed.** The index build failed. It retries once by itself and again at the next hourly run.",
    ],
    [
      "failed with a job name",
      { state: "failed", runUrl: url, jobs: ["build-packages a__b__1.0.0"] },
      `**Status: Publish failed.** The index build failed in \`build-packages a__b__1.0.0\`. It retries once by itself and again at the next hourly run.`,
    ],
    [
      "not in index",
      { state: "not-in-index", runUrl: url, missing: [item] },
      `**Status: Publish failed.** The index build finished, but \`acme/data-cleanup@1.1.0\` is not in the prod index. Ask a maintainer to read the run log.`,
    ],
    [
      "unverified",
      { state: "unverified", runUrl: url },
      "**Status: Published state unknown.** The index build finished, but the status check could not read the prod index. Ask a maintainer to check the index.",
    ],
    [
      "delayed",
      { state: "delayed" },
      "**Status: Publishing delayed.** The build could not be started from here. The hourly build picks this up within about an hour.",
    ],
    [
      "timeout at the deadline",
      { state: "timeout", reason: "The build did not finish in 40 minutes" },
      "**Status: Publishing delayed.** The build did not finish in 40 minutes. The hourly build keeps trying.",
    ],
    [
      "timeout after failed polls",
      {
        state: "timeout",
        reason: "The status check could not reach GitHub",
      },
      "**Status: Publishing delayed.** The status check could not reach GitHub. The hourly build keeps trying.",
    ],
  ];

  it.each(rows)("writes the %s text", (_name, status, text) => {
    const lines = render(status, { login: "bot", type: "Bot" });
    expect(lines[0]).toBe(STATUS_MARKER);
    expect(lines.slice(1).join("\n")).toBe(text);
    expect(lines.join("\n")).not.toContain(`https://github.com/${WF}/`);
  });

  const terminal = rows.filter(([name]) =>
    /^(ready|failed|not in index|unverified|timeout)/.test(name),
  );
  const quiet = rows.filter(([name]) =>
    /^(started|building|delayed)/.test(name),
  );

  it.each(terminal)(
    "starts the %s text with the author mention for a User",
    (_name, status, text) => {
      expect(render(status).slice(1).join("\n")).toBe(`@alice ${text}`);
    },
  );

  it.each(terminal)(
    "never mentions a Bot in the %s text",
    (_name, status, text) => {
      expect(
        render(status, { login: "dependabot[bot]", type: "Bot" })
          .slice(1)
          .join("\n"),
      ).toBe(text);
    },
  );

  it.each(quiet)(
    "never mentions anyone in the %s text",
    (_name, status, text) => {
      expect(render(status).slice(1).join("\n")).toBe(text);
    },
  );

  it("does not mention a login that is not a valid login", () => {
    expect(
      render(
        { state: "failed", runUrl: url, jobs: [] },
        { login: "a b\n@everyone", type: "User" },
      )[1],
    ).toMatch(/^\*\*Status: Publish failed\.\*\* The index build failed/);
  });
});

interface Scenario {
  author?: Author;
  base?: string | undefined;
  head?: string;
  files?: { filename: string; status?: string }[];
  raw?: Record<string, string>;
  runsAt?: (elapsed: number) => RunSpec[];
  pollFails?: (elapsed: number) => boolean;
  malformedRuns?: boolean;
  catalogOk?: (runId: number) => boolean;
  jobPages?: (
    runId: number,
  ) => { jobs: ({ name: string; conclusion: string } | null)[] }[];
  tags?: string[];
  tagsAt?: (elapsed: number) => string[];
  draftTags?: string[];
  assets?: Record<string, unknown>;
  failDispatch?: boolean;
  noPull?: boolean;
  mergedAt?: string | null;
  failFirstPatch?: boolean;
  failFirstPost?: boolean;
  failWrites?: { match: RegExp; times: number };
  compareFails?: boolean;
  tokenMissing?: boolean;
  tagsFail?: boolean;
  downloadFails?: (call: number) => boolean;
  downloadMs?: number;
  badJson?: string;
  deadlineMs?: number;
  pollMs?: number;
}

const tagNames = (...sequences: number[]) =>
  sequences.map((n) => `index-prod-${n}`);

const NODE_ASSET = "nodes__acme__data-cleanup.json";
const indexOf = (item: object = {}) => ({
  schema_version: 1,
  items: [{ id: "acme/data-cleanup", ...item }],
});
const versioned = (versions: string[]) => ({
  versions: versions.map((version) => ({ version })),
});
const schema1 = (tag: string, ...versions: string[]) => ({
  [`${tag}/index.json`]: indexOf(),
  [`${tag}/${NODE_ASSET}`]: versioned(versions),
});
const schema2 = (tag: string, ...versions: string[]) => ({
  [`${tag}/index.json`]: {
    ...indexOf(versioned(versions)),
    schema_version: 2,
  },
});

async function execute(scenario: Scenario = {}) {
  const clock = { t: START };
  const timing: Timing = {
    pollMs: scenario.pollMs ?? 20_000,
    graceMs: 90_000,
    deadlineMs: scenario.deadlineMs ?? 40 * 60_000,
    sleep: async (ms) => {
      clock.t += ms;
    },
    now: () => clock.t,
  };
  const elapsed = () => (clock.t - START) / 1000;
  const events: string[] = [];
  const bodies: string[] = [];
  const comments: { id: number; user: { login: string }; body: string }[] = [];
  let patches = 0;
  let posts = 0;
  let failedWrites = 0;

  const author = scenario.author ?? alice;
  const head =
    "head" in scenario
      ? scenario.head
      : reg(["1.0.0", "listed"], ["1.1.0", "listed"]);
  const base = "base" in scenario ? scenario.base : reg(["1.0.0", "listed"]);
  const stub = fakeApi({
    get: {
      [`repos/${REPO}/commits/${HEAD}/pulls`]: scenario.noPull
        ? []
        : [
            {
              number: 7,
              merge_commit_sha: HEAD,
              merged_at: "mergedAt" in scenario ? scenario.mergedAt : T0,
              user: author,
            },
          ],
      [`repos/${REPO}/compare/${BASE}...${HEAD}`]: {
        files: scenario.files ?? [{ filename: NODE_FILE, status: "modified" }],
      },
    },
    raw: {
      ...(head === undefined
        ? {}
        : { [`repos/${REPO}/contents/${NODE_FILE}?ref=${HEAD}`]: head }),
      ...(base === undefined
        ? {}
        : { [`repos/${REPO}/contents/${NODE_FILE}?ref=${BASE}`]: base }),
      ...Object.fromEntries(
        Object.entries(scenario.raw ?? {}).map(([at, text]) => [
          `repos/${REPO}/contents/${at}`,
          text,
        ]),
      ),
    },
  });
  const idxApi: GhApi = {
    ...stub.api,
    async get(path) {
      events.push(`idx:get ${path}`);
      if (scenario.compareFails && path.includes("/compare/")) {
        throw new Error("gh api: HTTP 502");
      }
      return stub.api.get(path);
    },
    async getAll(path) {
      if (path === `repos/${REPO}/issues/7/comments?per_page=100`) {
        return structuredClone(comments);
      }
      return stub.api.getAll(path);
    },
    async send(method, path, body) {
      const text = String(body?.body);
      const flaky = scenario.failWrites;
      if (flaky?.match.test(text) && failedWrites < flaky.times) {
        failedWrites += 1;
        throw new Error("gh api failed: HTTP 502");
      }
      if (method === "POST") {
        posts += 1;
        if (scenario.failFirstPost && posts === 1) {
          throw new Error("gh api failed: HTTP 502");
        }
        comments.push({
          id: comments.length + 1,
          user: { login: "github-actions[bot]" },
          body: text,
        });
      } else {
        patches += 1;
        if (scenario.failFirstPatch && patches === 1) {
          throw new Error("gh api failed: HTTP 502");
        }
        const id = Number(path.split("/").pop());
        const found = comments.find((c) => c.id === id);
        if (found) found.body = text;
      }
      bodies.push(text);
      return {};
    },
  };

  const wfSent: { path: string; body: unknown }[] = [];
  const polls: string[] = [];
  const getRuns = scenario.runsAt ?? (() => []);
  const wfApi: GhApi = {
    async get(path) {
      polls.push(path);
      if (scenario.pollFails?.(elapsed())) throw new Error("gh api: HTTP 502");
      if (path.includes("/runs?per_page=30&created=")) {
        if (scenario.malformedRuns) return { workflow_runs: 5 };
        return { workflow_runs: getRuns(elapsed()).map(apiRun) };
      }
      throw new Error(`gh api ${path} failed: gh: Not Found (HTTP 404)`);
    },
    async getAll(path) {
      polls.push(path);
      const jobs = /\/runs\/(\d+)\/jobs\?per_page=100$/.exec(path);
      if (jobs) {
        const id = Number(jobs[1]);
        const ok = scenario.catalogOk?.(id) ?? true;
        return (
          scenario.jobPages?.(id) ?? [
            {
              jobs: [
                { name: "clean", conclusion: "success" },
                {
                  name: "catalog (prod)",
                  conclusion: ok ? "success" : "skipped",
                },
              ],
            },
          ]
        );
      }
      if (path === `repos/${WF}/releases?per_page=100`) {
        if (scenario.tagsFail) throw new Error("gh api: HTTP 502");
        return [
          ...(
            scenario.tagsAt?.(elapsed()) ??
            scenario.tags ?? ["index-prod-1795544649"]
          ).map((tag) => ({
            tag_name: tag,
            draft: false,
          })),
          ...(scenario.draftTags ?? []).map((tag) => ({
            tag_name: tag,
            draft: true,
          })),
        ];
      }
      throw new Error(`gh api ${path} failed: gh: Not Found (HTTP 404)`);
    },
    async raw() {
      throw new Error("raw is not used");
    },
    async send(method, path, body) {
      events.push(`wf:send ${method} ${path}`);
      wfSent.push({ path, body });
      if (scenario.failDispatch) throw new Error("gh api: HTTP 403");
      if (scenario.tokenMissing) {
        const noToken = createApi(
          withToken(
            async () => ({ code: 0, stdout: "", stderr: "" }),
            () => {
              throw new Error("WF_TOKEN is not set");
            },
          ),
        );
        return noToken.send(method, path, body);
      }
      return undefined;
    },
  };

  const downloads: string[][] = [];
  const timeouts: (number | undefined)[] = [];
  const wfRun = async (
    _command: string,
    args: string[],
    options?: { timeout?: number },
  ): Promise<ExecResult> => {
    downloads.push(args);
    timeouts.push(options?.timeout);
    clock.t += scenario.downloadMs ?? 0;
    if (scenario.downloadFails?.(downloads.length)) {
      return { code: 1, stdout: "", stderr: "gh: HTTP 502" };
    }
    const tag = args[2];
    const file = args[args.indexOf("-p") + 1];
    if (file === scenario.badJson) {
      return { code: 0, stdout: "<html>", stderr: "" };
    }
    const doc = scenario.assets?.[`${tag}/${file}`];
    return doc === undefined
      ? { code: 1, stdout: "", stderr: "no assets match the file pattern" }
      : { code: 0, stdout: JSON.stringify(doc), stderr: "" };
  };

  const code = await publishStatus(
    { idxApi, wfApi, wfRun, timing },
    { repo: REPO, wfRepo: WF, baseSha: BASE, mergeSha: HEAD },
  );
  return {
    code,
    bodies,
    comments,
    events,
    wfSent,
    polls,
    downloads,
    timeouts,
    clock,
  };
}

const withdrawal = (status: string, sequence = 1795544649) => ({
  "index-prod-1795544649/index.json": { items: [] },
  "index-prod-1795544649/control.json": {
    sequence,
    yanked: [],
    blocked: [],
    [status]: [
      { package: "uipath-extensions.acme.data-cleanup", version: "1.0.0" },
    ],
  },
});
const READY_ASSETS = schema1("index-prod-1795544649", "1.1.0");
const passingRun = (): RunSpec[] => [finished(11, "success", 5, 200)];

// The jobs of wf run 46718336580: another node broke the run, and the prod catalog still ran.
const OTHER_TAG = "rliuup__brave-search__1.0.0";
const OTHER_NODE_FAILED = [
  {
    jobs: [
      { name: "plan-packages", conclusion: "success" },
      { name: `pack-packages ${OTHER_TAG}`, conclusion: "success" },
      { name: `build-packages ${OTHER_TAG}`, conclusion: "failure" },
      {
        name: `release-packages (rliuup/brave-search, 1.0.0, ${OTHER_TAG})`,
        conclusion: "failure",
      },
      { name: "build", conclusion: "success" },
      { name: "catalog (staging)", conclusion: "success" },
      { name: "catalog (prod)", conclusion: "success" },
      { name: "publish", conclusion: "skipped" },
      { name: "notify-catalog", conclusion: "failure" },
    ],
  },
];

const jobList = (...jobs: [string, string][]) => [
  { jobs: jobs.map(([name, conclusion]) => ({ name, conclusion })) },
];
const OWN_TAG = "acme__data-cleanup__1.1.0";
const OWN_BUILD = `build-packages ${OWN_TAG}`;
const OWN_RELEASE = `release-packages (acme/data-cleanup, 1.1.0, ${OWN_TAG})`;
const ownLegs = (conclusion: string) =>
  jobList(
    [OWN_BUILD, conclusion],
    [OWN_RELEASE, conclusion],
    ["catalog (prod)", "success"],
  );
const catalogAfterFailed = (job: string) =>
  jobList([job, "failure"], ["catalog (prod)", "success"]);
const MISSING_ASSETS = schema1("index-prod-1000", "1.0.0");
const retriedAssets = {
  ...MISSING_ASSETS,
  ...schema1("index-prod-2000", "1.0.0", "1.1.0"),
};
const line = (result: { comments: { body: string }[] }) =>
  result.comments[0]?.body.split("\n").slice(1).join("\n");

describe("publish verdict per node version", () => {
  it("reads ready when only the legs of another node failed (run 46718336580)", async () => {
    const result = await execute({
      runsAt: () => [finished(11, "failure", 5, 100)],
      jobPages: () => OTHER_NODE_FAILED,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(line(result)).toContain(
      "**Status: Published.** `acme/data-cleanup@1.1.0`",
    );
  });

  it.each(["failure", "cancelled", "timed_out"])(
    "reads failed with the job names when the own legs read %s",
    async (conclusion) => {
      const result = await execute({
        runsAt: () => [finished(11, "failure", 5, 100)],
        jobPages: () => ownLegs(conclusion),
        assets: READY_ASSETS,
      });
      expect(result.code).toBe(1);
      expect(line(result)).toBe(
        `@alice **Status: Publish failed.** The index build failed in \`${OWN_BUILD}\`, \`${OWN_RELEASE}\`. It retries once by itself and again at the next hourly run.`,
      );
      expect((result.clock.t - START) / 1000).toBe(200);
    },
  );

  it("reports building while a newer run is active after an own leg failed", async () => {
    const result = await execute({
      runsAt: (elapsed) => [
        finished(11, "failure", 5, 100),
        elapsed < 300
          ? active(12, "in_progress", 101)
          : finished(12, "success", 101, 300),
      ],
      jobPages: (id) =>
        id === 11 ? ownLegs("failure") : jobList(["catalog (prod)", "success"]),
      assets: READY_ASSETS,
    });
    expect(
      result.bodies.map((body) => body.split("\n").slice(1).join("\n")),
    ).toEqual([
      expect.stringMatching(/^\*\*Status: Merged\.\*\* /),
      "**Status: Publishing.** The index build is running.",
      expect.stringContaining("**Status: Published.**"),
    ]);
  });

  it.each(["publish (prod)", "plan-packages"])(
    "waits for the retry when %s failed and the version is absent",
    async (job) => {
      const result = await execute({
        runsAt: (elapsed) => [
          finished(11, "failure", 5, 100),
          elapsed < 100
            ? active(12, "in_progress", 101)
            : finished(12, "success", 101, 200),
        ],
        jobPages: (id) =>
          id === 11
            ? catalogAfterFailed(job)
            : jobList(["catalog (prod)", "success"]),
        tagsAt: (elapsed) =>
          elapsed < 100 ? ["index-prod-1000"] : ["index-prod-2000"],
        assets: retriedAssets,
      });
      expect(result.code).toBe(0);
      expect(
        result.bodies.map((body) => body.split("\n").slice(1).join("\n")),
      ).toEqual([
        expect.stringMatching(/^\*\*Status: Merged\.\*\* /),
        "**Status: Publishing.** The index build is running.",
        `@alice **Status: Published.** \`acme/data-cleanup@1.1.0\` is in the prod index (sequence 2000).\nNode: ${NODE_URL("acme/data-cleanup")}`,
      ]);
    },
  );

  it("reads failed when the version is absent from a failed run with no retry", async () => {
    const result = await execute({
      runsAt: () => [finished(11, "failure", 5, 100)],
      jobPages: () => catalogAfterFailed("publish (prod)"),
      tags: ["index-prod-1000"],
      assets: MISSING_ASSETS,
    });
    expect(result.code).toBe(1);
    expect(line(result)).toBe(
      `@alice **Status: Publish failed.** The index build failed in \`publish (prod)\`. It retries once by itself and again at the next hourly run.`,
    );
    expect((result.clock.t - START) / 1000).toBe(200);
  });

  it("names publish (prod) when a yank fails there with no retry", async () => {
    const result = await execute({
      head: reg(["1.0.0", "yanked"]),
      base: reg(["1.0.0", "listed"]),
      runsAt: () => [finished(11, "failure", 5, 100)],
      jobPages: () => catalogAfterFailed("publish (prod)"),
    });
    expect(line(result)).toContain(
      "The index build failed in `publish (prod)`.",
    );
  });

  it.each([
    ["before the grace period ends", () => jobList(["build", "failure"]), ""],
    [
      "after the version is missing from the index",
      () => catalogAfterFailed("publish (prod)"),
      " in `publish (prod)`",
    ],
  ])(
    "reads failed when the deadline passes %s",
    async (_when, jobPages, named) => {
      const result = await execute({
        runsAt: () => [finished(11, "failure", 5, 100)],
        jobPages,
        tags: ["index-prod-1000"],
        assets: MISSING_ASSETS,
        deadlineMs: 150_000,
      });
      expect(result.code).toBe(1);
      expect(line(result)).toBe(
        `@alice **Status: Publish failed.** The index build failed${named}. It retries once by itself and again at the next hourly run.`,
      );
      expect((result.clock.t - START) / 1000).toBe(160);
    },
  );

  it("reads timeout when a retry is still running at the deadline", async () => {
    const result = await execute({
      runsAt: () => [
        finished(11, "failure", 5, 100),
        active(12, "in_progress", 101),
      ],
      jobPages: () => catalogAfterFailed("publish (prod)"),
      tags: ["index-prod-1000"],
      assets: MISSING_ASSETS,
      deadlineMs: 150_000,
    });
    expect(line(result)).toContain("The build did not finish in 40 minutes.");
  });

  it("keeps an unreadable index apart from a missing version in a failed run", async () => {
    const result = await execute({
      runsAt: () => [finished(11, "failure", 5, 100)],
      jobPages: () => OTHER_NODE_FAILED,
      badJson: "index.json",
    });
    expect(result.code).toBe(1);
    expect(line(result)).toContain("could not read the prod index");
  });

  it("reads failed when the run failed before the prod catalog", async () => {
    const result = await execute({
      runsAt: () => [finished(11, "failure", 5, 100)],
      jobPages: () =>
        jobList(["build", "failure"], ["catalog (prod)", "skipped"]),
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(1);
    expect(line(result)).toContain(
      "**Status: Publish failed.** The index build failed.",
    );
    expect(result.downloads).toEqual([]);
  });

  it("keeps watching when an earlier successful run has not published the version", async () => {
    const result = await execute({
      runsAt: (elapsed) => [
        finished(11, "success", 5, 100),
        elapsed < 100
          ? active(12, "in_progress", 101)
          : finished(12, "success", 101, 200),
      ],
      tagsAt: (elapsed) =>
        elapsed < 100 ? ["index-prod-1000"] : ["index-prod-2000"],
      assets: retriedAssets,
    });
    expect(result.code).toBe(0);
    expect(result.bodies.some((body) => body.includes("Publishing."))).toBe(
      true,
    );
    expect(line(result)).toContain("sequence 2000");
  });

  it("keeps the retry grace period when an older success lacks the version", async () => {
    const result = await execute({
      catalogOk: (id) => id !== 12,
      runsAt: (elapsed) => [
        finished(11, "success", 1, 4),
        finished(12, "failure", 5, 10),
        ...(elapsed < 40 ? [] : [finished(13, "success", 20, 40)]),
      ],
      tagsAt: (elapsed) =>
        elapsed < 40 ? ["index-prod-1000"] : ["index-prod-2000"],
      assets: retriedAssets,
    });
    expect(result.code).toBe(0);
    expect(line(result)).toContain("sequence 2000");
  });

  it("can finish early when the expected version is already present", async () => {
    const result = await execute({
      runsAt: () => [...passingRun(), active(12, "in_progress", 101)],
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.clock.t).toBe(START);
  });

  it("waits for the retry of a yank when publish (prod) failed", async () => {
    const result = await execute({
      head: reg(["1.0.0", "yanked"]),
      assets: withdrawal("yanked"),
      base: reg(["1.0.0", "listed"]),
      runsAt: (elapsed) => [
        finished(11, "failure", 5, 100),
        elapsed < 100
          ? active(12, "in_progress", 101)
          : finished(12, "success", 101, 200),
      ],
      jobPages: (id) =>
        id === 11
          ? catalogAfterFailed("publish (prod)")
          : jobList(["catalog (prod)", "success"]),
    });
    expect(result.code).toBe(0);
    expect(
      result.bodies.map((body) => body.split("\n").slice(1).join("\n")),
    ).toEqual([
      expect.stringMatching(/^\*\*Status: Merged\.\*\* /),
      "**Status: Publishing.** The index build is running.",
      expect.stringContaining("is yanked"),
    ]);
  });

  it("fetches the jobs once per run and again after a rerun of the same id", async () => {
    let fetched = 0;
    const result = await execute({
      runsAt: (elapsed) => [
        elapsed < 60
          ? finished(11, "failure", 5, 50)
          : finished(11, "success", 5, 60),
        finished(9, "cancelled", 3, 4),
      ],
      jobPages: () =>
        fetched++ === 0
          ? ownLegs("failure")
          : jobList(["catalog (prod)", "success"]),
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.polls.filter((path) => path.includes("/jobs?"))).toHaveLength(
      2,
    );
  });

  it("never lets the two minute verify budget run past the watch deadline", async () => {
    const result = await execute({
      runsAt: (elapsed) =>
        elapsed < 40 ? [] : [finished(11, "success", 5, 40)],
      assets: READY_ASSETS,
      downloadFails: () => true,
      deadlineMs: 60_000,
    });
    expect(result.downloads).toHaveLength(1);
    expect(line(result)).toContain("could not read the prod index");
    expect((result.clock.t - START) / 1000).toBe(60);
  });

  it("cuts the retry sleep at a deadline that falls between two polls", async () => {
    const result = await execute({
      runsAt: (elapsed) =>
        elapsed < 40 ? [] : [finished(11, "success", 5, 40)],
      assets: READY_ASSETS,
      downloadFails: () => true,
      deadlineMs: 50_000,
    });
    expect(result.downloads).toHaveLength(1);
    expect((result.clock.t - START) / 1000).toBe(50);
  });

  it.each([
    [8_000, [20_000, 12_000]],
    [20_000, [20_000, 1]],
  ])(
    "gives each %i ms download only the time left before the deadline",
    async (downloadMs, timeouts) => {
      const result = await execute({
        runsAt: (elapsed) =>
          elapsed < 40 ? [] : [finished(11, "success", 5, 40)],
        assets: READY_ASSETS,
        downloadMs,
        deadlineMs: 60_000,
      });
      expect(result.timeouts).toEqual(timeouts);
    },
  );
});

describe("publishStatus", () => {
  it("starts the build before it reads anything from the repo", async () => {
    const result = await execute({ runsAt: passingRun, assets: READY_ASSETS });
    expect(result.events[0]).toBe(
      `wf:send POST repos/${WF}/actions/workflows/build-index.yml/dispatches`,
    );
    expect(result.events[1]).toBe(
      `idx:get repos/${REPO}/commits/${HEAD}/pulls`,
    );
    expect(result.wfSent[0]).toEqual({
      path: `repos/${WF}/actions/workflows/build-index.yml/dispatches`,
      body: { ref: "main" },
    });
  });

  it("keeps one comment that goes from started to ready", async () => {
    const result = await execute({
      runsAt: (elapsed) =>
        elapsed < 100 ? [active(11, "in_progress", 5)] : passingRun(),
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body.startsWith(STATUS_MARKER)).toBe(true);
    expect(
      result.bodies.map((body) => body.split("\n").slice(1).join("\n")),
    ).toEqual([
      expect.stringMatching(/^\*\*Status: Merged\.\*\* /),
      "**Status: Publishing.** The index build is running.",
      `@alice **Status: Published.** \`acme/data-cleanup@1.1.0\` is in the prod index (sequence 1795544649).\nNode: ${NODE_URL("acme/data-cleanup")}`,
    ]);
  });

  it("asks for runs created at or after the time of the merge", async () => {
    const mergedAt = new Date(START - 60_000).toISOString();
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      mergedAt,
    });
    expect(result.polls[0]).toBe(
      `repos/${WF}/actions/workflows/build-index.yml/runs?per_page=30&created=${encodeURIComponent(`>=${mergedAt}`)}`,
    );
  });

  it("announces a running build once per run", async () => {
    const result = await execute({
      runsAt: (elapsed) =>
        elapsed < 200 ? [active(11, "in_progress", 5)] : passingRun(),
      assets: READY_ASSETS,
    });
    const running = result.bodies.filter((b) => b.includes("is running"));
    expect(running).toHaveLength(1);
  });

  it("announces a second running build when a new run takes over", async () => {
    const result = await execute({
      catalogOk: (id) => id === 12,
      runsAt: (elapsed) => {
        if (elapsed < 60) return [active(11, "in_progress", 5)];
        if (elapsed < 120) {
          return [
            finished(11, "failure", 5, 50),
            active(12, "in_progress", 55),
          ];
        }
        return [
          finished(11, "failure", 5, 50),
          finished(12, "success", 55, 110),
        ];
      },
      assets: READY_ASSETS,
    });
    const running = result.bodies.filter((b) => b.includes("is running"));
    expect(running).toHaveLength(2);
    expect(result.code).toBe(0);
  });

  it("keeps going when a building update fails", async () => {
    const result = await execute({
      failFirstPatch: true,
      runsAt: (elapsed) =>
        elapsed < 100 ? [active(11, "in_progress", 5)] : passingRun(),
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain("**Status: Published.**");
  });

  it.each(["yanked", "blocked"])(
    "checks that a %s version is hidden and in control.json",
    async (status) => {
      const result = await execute({
        head: reg(["1.0.0", status]),
        runsAt: passingRun,
        assets: withdrawal(status),
      });
      expect(result.code).toBe(0);
      expect(line(result)).toContain(`is ${status}`);
      expect(result.downloads.map((a) => a[6])).toEqual([
        "index.json",
        "control.json",
      ]);
    },
  );

  it.each([
    ["unidentifiable index item", { items: [{}] }],
    ["invalid index id", { items: [{ id: "invalid" }] }],
    [
      "invalid version",
      {
        items: [{ id: "acme/data-cleanup", versions: [{ version: "broken" }] }],
      },
    ],
  ])("cannot verify a withdrawal with an %s", async (_label, index) => {
    const result = await execute({
      head: reg(["1.0.0", "yanked"]),
      runsAt: passingRun,
      assets: {
        ...withdrawal("yanked"),
        "index-prod-1795544649/index.json": index,
      },
    });
    expect(result.code).toBe(1);
    expect(line(result)).toContain("Published state unknown");
  });

  it.each([
    [
      "still listed with build metadata",
      {
        ...withdrawal("blocked"),
        ...schema2("index-prod-1795544649", "1.0.0+build"),
      },
    ],
    [
      "still listed",
      {
        ...withdrawal("blocked"),
        ...schema1("index-prod-1795544649", "1.0.0"),
      },
    ],
    ["only yanked", withdrawal("yanked")],
    [
      "wrong package",
      {
        ...withdrawal("blocked"),
        "index-prod-1795544649/control.json": {
          sequence: 1795544649,
          blocked: [{ package: "other", version: "1.0.0" }],
        },
      },
    ],
    [
      "wrong version",
      {
        ...withdrawal("blocked"),
        "index-prod-1795544649/control.json": {
          sequence: 1795544649,
          blocked: [
            {
              package: "uipath-extensions.acme.data-cleanup",
              version: "2.0.0",
            },
          ],
        },
      },
    ],
  ])("does not claim a block when %s", async (_why, assets) => {
    const result = await execute({
      head: reg(["1.0.0", "blocked"]),
      runsAt: passingRun,
      assets,
    });
    expect(result.code).toBe(1);
    expect(line(result)).toContain("Publish failed");
  });

  it("logs why it cannot read a release", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await execute({
      head: reg(["1.0.0", "yanked"]),
      runsAt: passingRun,
      assets: {
        ...withdrawal("yanked"),
        "index-prod-1795544649/index.json": null,
      },
    });

    expect(line(result)).toContain("Published state unknown");
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^publish-status: cannot read release index-prod-1795544649: TypeError/,
      ),
    );
    warn.mockRestore();
  });

  it("warns when the control file is missing from a release", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await execute({
      head: reg(["1.0.0", "yanked"]),
      runsAt: passingRun,
      assets: {
        "index-prod-1795544649/index.json": { items: [] },
      },
    });

    expect(warn).toHaveBeenCalledWith(
      "publish-status: cannot download control.json of index-prod-1795544649: no assets match the file pattern",
    );
    warn.mockRestore();
  });

  it("does not warn when a normal node detail file is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await execute({
      head: reg(["1.0.0", "listed"], ["1.1.0", "listed"]),
      runsAt: passingRun,
      assets: {
        "index-prod-1795544649/index.json": indexOf(),
      },
    });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps the node link for a listing alongside a withdrawal", async () => {
    const result = await execute({
      head: reg(["1.0.0", "yanked"], ["1.1.0", "listed"]),
      runsAt: passingRun,
      assets: { ...withdrawal("yanked"), ...READY_ASSETS },
    });
    expect(result.code).toBe(0);
    expect(line(result)).toContain("is yanked");
    expect(result.comments[0]?.body).toContain(NODE_URL("acme/data-cleanup"));
  });

  it("verifies a block of an already yanked version with one download per asset", async () => {
    const result = await execute({
      base: reg(["1.0.0", "yanked"], ["1.1.0", "listed"]),
      head: reg(["1.0.0", "blocked"], ["1.1.0", "yanked"]),
      runsAt: passingRun,
      assets: {
        "index-prod-1795544649/index.json": { items: [] },
        "index-prod-1795544649/control.json": {
          sequence: 1795544649,
          blocked: [
            {
              package: "uipath-extensions.acme.data-cleanup",
              version: "1.0.0+build",
            },
          ],
          yanked: [
            {
              package: "uipath-extensions.acme.data-cleanup",
              version: "1.1.0",
            },
          ],
        },
      },
    });
    expect(result.code).toBe(0);
    expect(line(result)).toContain("is blocked");
    expect(line(result)).toContain("is yanked");
    expect(result.downloads).toHaveLength(2);
  });

  it("does not verify a yank against another generation", async () => {
    const result = await execute({
      head: reg(["1.0.0", "yanked"]),
      runsAt: passingRun,
      assets: withdrawal("yanked", 100),
    });
    expect(result.code).toBe(1);
    expect(line(result)).toContain("Published state unknown");
  });

  it("reports a completed build without claiming a deleted registration was published", async () => {
    const result = await execute({
      files: [{ filename: NODE_FILE, status: "removed" }],
      runsAt: passingRun,
    });
    expect(line(result)).toContain("Build completed");
    expect(line(result)).not.toContain("Published");
  });

  it("expects nothing from a change that touches no registration", async () => {
    const result = await execute({
      files: [{ filename: "nodes/acme/functions/data-cleanup/functions/a.ts" }],
      runsAt: passingRun,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain(
      "No version change was verified",
    );
  });

  it("ignores a flat registration file", async () => {
    const result = await execute({
      files: [{ filename: "nodes/acme/data-cleanup.yaml", status: "modified" }],
      runsAt: passingRun,
    });
    expect(result.comments[0]?.body).toContain(
      "No version change was verified",
    );
  });

  it("ignores a registration in a folder that is outside a kind folder", async () => {
    const old = "nodes/acme/data-cleanup/registration.yaml";
    const result = await execute({
      files: [{ filename: old, status: "modified" }],
      // The file holds a new listed version, so reading it would expect 1.1.0.
      raw: {
        [`${old}?ref=${HEAD}`]: reg(["1.0.0", "listed"], ["1.1.0", "listed"]),
        [`${old}?ref=${BASE}`]: reg(["1.0.0", "listed"]),
      },
      runsAt: passingRun,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain(
      "No version change was verified",
    );
  });

  it("expects the new version of a node and links its kind folder", async () => {
    const result = await execute({
      head: reg(["1.0.0", "listed"], ["1.1.0", "listed"]),
      base: reg(["1.0.0", "listed"]),
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain(
      "`acme/data-cleanup@1.1.0` is in the prod index",
    );
    expect(result.comments[0]?.body).toContain(
      `Node: https://github.com/${REPO}/tree/main/nodes/acme/functions/data-cleanup`,
    );
  });

  it("ignores a registration file that sits loose in a kind folder", async () => {
    const result = await execute({
      files: [{ filename: "nodes/acme/functions/registration.yaml" }],
      runsAt: passingRun,
    });
    expect(result.comments[0]?.body).toContain(
      "No version change was verified",
    );
  });

  it("expects every listed version of a registration that is new", async () => {
    const result = await execute({
      base: undefined,
      head: reg(["1.1.0", "listed"]),
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain("**Status: Published.**");
  });

  it("does not mention a Bot author", async () => {
    const result = await execute({
      author: { login: "renovate[bot]", type: "Bot" },
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toMatch(
      /^\*\*Status: Published\.\*\* /,
    );
  });

  it("reads failed with the newest link when the retry also fails (C4)", async () => {
    const result = await execute({
      catalogOk: () => false,
      runsAt: (elapsed) => {
        if (elapsed < 100) return [active(11, "in_progress", 5)];
        const first = finished(11, "failure", 5, 100);
        if (elapsed < 200) return [first, active(12, "in_progress", 101)];
        return [first, finished(12, "failure", 101, 200)];
      },
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toBe(
      "@alice **Status: Publish failed.** The index build failed. It retries once by itself and again at the next hourly run.",
    );
    expect((result.clock.t - START) / 1000).toBeGreaterThanOrEqual(290);
  });

  it("reads ready when the retry passes (C4)", async () => {
    const result = await execute({
      catalogOk: (id) => id === 12,
      runsAt: (elapsed) =>
        elapsed < 105
          ? [finished(11, "failure", 5, 100)]
          : [
              finished(11, "failure", 5, 100),
              finished(12, "success", 101, 250),
            ],
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain("**Status: Published.**");
    expect(result.polls).toContain(
      `repos/${WF}/actions/runs/12/jobs?per_page=100`,
    );
  });

  it("reads failed after 90 seconds when only a failure exists", async () => {
    const result = await execute({
      catalogOk: () => false,
      runsAt: () => [finished(11, "failure", 5, 100)],
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain(
      "**Status: Publish failed.** The index build failed.",
    );
    expect((result.clock.t - START) / 1000).toBe(200);
  });

  it("lets three watchers reach ready although one run was cancelled in the queue (C5)", async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        execute({
          runsAt: (elapsed) => [
            finished(10, "cancelled", 3, 4),
            elapsed < 100
              ? active(11, "in_progress", 5)
              : finished(11, "success", 5, 100),
          ],
          assets: READY_ASSETS,
        }),
      ),
    );
    expect(results.map((r) => r.code)).toEqual([0, 0, 0]);
    for (const result of results) {
      expect(result.comments[0]?.body).toContain("**Status: Published.**");
    }
  });

  it("drops a green run that did not finish the prod catalog", async () => {
    const result = await execute({
      runsAt: (elapsed) =>
        elapsed < 200
          ? [finished(11, "success", 5, 60)]
          : [finished(11, "success", 5, 60), finished(12, "success", 150, 250)],
      catalogOk: (id) => id === 12,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain("**Status: Published.**");
    expect(result.polls).toContain(
      `repos/${WF}/actions/runs/12/jobs?per_page=100`,
    );
    expect((result.clock.t - START) / 1000).toBeGreaterThanOrEqual(200);
  });

  it("finds the prod catalog job on a later page of jobs", async () => {
    const filler = Array.from({ length: 100 }, (_v, i) => ({
      name: `build-packages ${i}`,
      conclusion: "success",
    }));
    const result = await execute({
      runsAt: passingRun,
      jobPages: () => [
        { jobs: filler },
        { jobs: [{ name: "catalog (prod)", conclusion: "success" }] },
      ],
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("keeps polling while the list is empty and times out at 40 minutes", async () => {
    const result = await execute({ runsAt: () => [] });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toMatch(
      /^@alice \*\*Status: Publishing delayed\.\*\* The build did not finish in 40 minutes\. The hourly build keeps trying\./,
    );
    expect((result.clock.t - START) / 1000).toBeGreaterThanOrEqual(2400);
    expect(result.bodies).toHaveLength(2);
  });

  it("times out after five failed polls in a row", async () => {
    const result = await execute({ pollFails: () => true });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain(
      "**Status: Publishing delayed.** The status check could not reach GitHub. The hourly build keeps trying.",
    );
    expect(result.polls).toHaveLength(5);
  });

  it("lets a programming error in the poll propagate instead of reporting an outage", async () => {
    await expect(execute({ malformedRuns: true })).rejects.toThrow(TypeError);
  });

  it("lets a programming error in the job pages propagate instead of reporting an outage", async () => {
    await expect(
      execute({
        runsAt: passingRun,
        jobPages: () => [{ jobs: [null] }],
        assets: READY_ASSETS,
      }),
    ).rejects.toThrow(TypeError);
  });

  it("starts the count of failed polls again after a good poll", async () => {
    const result = await execute({
      pollFails: (elapsed) => elapsed < 80 || (elapsed >= 100 && elapsed < 180),
      runsAt: (elapsed) => (elapsed < 300 ? [] : passingRun()),
      assets: READY_ASSETS,
      deadlineMs: 900_000,
    });
    expect(result.code).toBe(0);
  });

  it("reads failed with the not in index text when a version is missing", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: schema1("index-prod-1795544649", "1.0.0"),
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toBe(
      `@alice **Status: Publish failed.** The index build finished, but \`acme/data-cleanup@1.1.0\` is not in the prod index. Ask a maintainer to read the run log.`,
    );
  });

  it("reads ready from a schema 1 index and the node file", async () => {
    const result = await execute({ runsAt: passingRun, assets: READY_ASSETS });
    expect(result.code).toBe(0);
    expect(result.downloads.map((args) => args[6])).toEqual([
      "index.json",
      NODE_ASSET,
    ]);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("reads ready from a schema 2 index that has no node file", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: schema2("index-prod-1795544649", "1.0.0", "1.1.0"),
    });
    expect(result.code).toBe(0);
    expect(result.downloads.map((args) => args[6])).toEqual(["index.json"]);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("reads missing when a schema 2 item does not list the version", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: schema2("index-prod-1795544649", "1.0.0"),
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain("is not in the prod index");
  });

  it.each([1, 2])(
    "reads missing when a schema %i index does not list the node",
    async (schema_version) => {
      const result = await execute({
        runsAt: passingRun,
        assets: {
          "index-prod-1795544649/index.json": { schema_version, items: [] },
        },
      });
      expect(result.code).toBe(1);
      expect(result.comments[0]?.body).toContain("is not in the prod index");
    },
  );

  it("reads missing when the node file of a schema 1 item is not in the release", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: { "index-prod-1795544649/index.json": indexOf() },
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain("is not in the prod index");
  });

  it.each<[string, Record<string, unknown>]>([
    ["the index is not in the release", {}],
    ["the index has no item list", { "index-prod-1795544649/index.json": {} }],
  ])("reads unverified, not missing, when %s", async (_name, assets) => {
    const result = await execute({ runsAt: passingRun, assets });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain("could not read the prod index");
  });

  it("asks again after a download error and reads ready when it clears", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      downloadFails: (call) => call === 1,
    });
    expect(result.code).toBe(0);
    expect(result.downloads).toHaveLength(3);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("reads unverified, not missing, when every download fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      downloadFails: () => true,
    });
    expect(result.code).toBe(1);
    expect(result.downloads).toHaveLength(3);
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toBe(
      "@alice **Status: Published state unknown.** The index build finished, but the status check could not read the prod index. Ask a maintainer to check the index.",
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^publish-status: cannot download index\.json of \S+: gh: HTTP 502$/,
      ),
    );
    warn.mockRestore();
  });

  it("stops asking once the two minute budget is spent", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      downloadFails: () => true,
      pollMs: 100_000,
    });
    expect(result.code).toBe(1);
    expect(result.downloads).toHaveLength(2);
    expect(result.comments[0]?.body).toContain("could not read the prod index");
  });

  it("keeps a confirmed missing version when another lookup keeps failing", async () => {
    const result = await execute({
      runsAt: passingRun,
      head: reg(["1.1.0", "listed"], ["1.0.0", "yanked"]),
      assets: schema1("index-prod-1795544649", "0.9.0"),
      downloadFails: (call) => call > 2,
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body.split("\n").slice(1).join("\n")).toBe(
      `@alice **Status: Publish failed.** The index build finished, but \`acme/data-cleanup@1.1.0\` is not in the prod index. Ask a maintainer to read the run log.`,
    );
  });

  it("reads unverified when the node file is not JSON", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      badJson: NODE_ASSET,
    });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain("could not read the prod index");
  });

  it("reads unverified when the index is not JSON", async () => {
    const result = await execute({ runsAt: passingRun, badJson: "index.json" });
    expect(result.code).toBe(1);
    expect(result.comments[0]?.body).toContain("could not read the prod index");
  });

  it("reads unverified when the tag list cannot be read", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      tagsFail: true,
    });
    expect(result.code).toBe(1);
    expect(result.downloads).toEqual([]);
    expect(result.comments[0]?.body).toContain("could not read the prod index");
  });

  it("still posts the final comment when the first comment fails", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      failFirstPost: true,
    });
    expect(result.code).toBe(0);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("retries the final comment once when the write fails", async () => {
    const result = await execute({
      runsAt: passingRun,
      assets: READY_ASSETS,
      failWrites: { match: /is in the prod index/, times: 1 },
    });
    expect(result.code).toBe(0);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body).toContain("is in the prod index");
  });

  it("waits 5 seconds and not a poll interval before the final retry", async () => {
    const options = {
      runsAt: passingRun,
      assets: READY_ASSETS,
      pollMs: 600_000,
    };
    const clean = await execute(options);
    const flaky = await execute({
      ...options,
      failWrites: { match: /is in the prod index/, times: 1 },
    });
    expect(flaky.clock.t - clean.clock.t).toBe(5_000);
  });

  it("fails the job when the final comment cannot be written twice", async () => {
    await expect(
      execute({
        runsAt: passingRun,
        assets: READY_ASSETS,
        failWrites: { match: /is in the prod index/, times: 2 },
      }),
    ).rejects.toThrow("HTTP 502");
  });

  it("reads the index with the largest sequence among more than 100 releases", async () => {
    const tags = [
      ...tagNames(...Array.from({ length: 150 }, (_v, i) => 1_000 + i)),
      ...tagNames(1795544649),
    ];
    const result = await execute({
      runsAt: passingRun,
      tags,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(0);
    expect(result.downloads).toEqual(
      ["index.json", NODE_ASSET].map((asset) => [
        "release",
        "download",
        "index-prod-1795544649",
        "-R",
        WF,
        "-p",
        asset,
        "-O",
        "-",
      ]),
    );
    expect(result.polls).toContain(`repos/${WF}/releases?per_page=100`);
  });

  it("ignores a draft release and a release that is not an index", async () => {
    const result = await execute({
      runsAt: passingRun,
      tags: ["index-prod-1000", "index-dev-5000", "v9"],
      draftTags: ["index-prod-2000"],
      assets: schema1("index-prod-1000", "1.1.0"),
    });
    expect(result.code).toBe(0);
    expect(result.downloads[0]?.[2]).toBe("index-prod-1000");
    expect(result.comments[0]?.body).toContain("(sequence 1000)");
  });

  it("never reads the tag list, so a tag without a release cannot win", async () => {
    const result = await execute({ runsAt: passingRun, assets: READY_ASSETS });
    expect(result.polls.some((path) => path.includes("matching-refs"))).toBe(
      false,
    );
  });

  it("picks the sequence as a number and not as text", async () => {
    const result = await execute({
      runsAt: passingRun,
      tags: ["index-prod-99", "index-prod-1000"],
      assets: schema1("index-prod-1000", "1.1.0"),
    });
    expect(result.code).toBe(0);
    expect(result.downloads[0]?.[2]).toBe("index-prod-1000");
    expect(result.comments[0]?.body).toContain("(sequence 1000)");
  });

  it("writes every id and version inside a code span", async () => {
    const result = await execute({
      head: reg(["1.0.0", "listed"], ["1.1.0", "listed"], ["1.2.0", "listed"]),
      base: undefined,
      runsAt: passingRun,
      assets: schema1("index-prod-1795544649", "1.0.0", "1.1.0", "1.2.0"),
    });
    const body = result.comments[0]?.body ?? "";
    expect(body).toContain(
      "`acme/data-cleanup@1.0.0`, `acme/data-cleanup@1.1.0`, `acme/data-cleanup@1.2.0` are in the prod index",
    );
    expect(body.replace(/`[^`]*`/g, "")).not.toMatch(/data-cleanup@/);
  });

  it("reads delayed and exits 1 when the dispatch fails (C9)", async () => {
    const result = await execute({
      failDispatch: true,
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(1);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body).toBe(
      `${STATUS_MARKER}\n**Status: Publishing delayed.** The build could not be started from here. The hourly build picks this up within about an hour.`,
    );
    expect(result.polls).toEqual([]);
  });

  it("posts the delayed comment before it reads the registration", async () => {
    const result = await execute({
      failDispatch: true,
      compareFails: true,
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(1);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body).toContain("could not be started");
    expect(result.events.some((event) => event.includes("/compare/"))).toBe(
      false,
    );
  });

  it("reads delayed and exits 1 when the dispatch token is missing", async () => {
    const result = await execute({
      tokenMissing: true,
      runsAt: passingRun,
      assets: READY_ASSETS,
    });
    expect(result.code).toBe(1);
    expect(result.comments).toHaveLength(1);
    expect(result.comments[0]?.body).toBe(
      `${STATUS_MARKER}\n**Status: Publishing delayed.** The build could not be started from here. The hourly build picks this up within about an hour.`,
    );
    expect(result.polls).toEqual([]);
  });

  it("exits 0 when no pull request has the merge commit", async () => {
    const result = await execute({ noPull: true });
    expect(result.code).toBe(0);
    expect(result.comments).toEqual([]);
    expect(result.wfSent).toHaveLength(1);
  });

  it("exits 0 without a comment when the pull request has no merge time", async () => {
    const result = await execute({ mergedAt: null });
    expect(result.code).toBe(0);
    expect(result.comments).toEqual([]);
    expect(result.polls).toEqual([]);
  });

  it("exits 1 when no pull request has the merge commit and the dispatch failed", async () => {
    const result = await execute({ noPull: true, failDispatch: true });
    expect(result.code).toBe(1);
    expect(result.comments).toEqual([]);
  });
});

describe("upsertComment with a marker", () => {
  const bot = { login: "github-actions[bot]" };
  const comments = [
    { id: 1, user: bot, body: `${MARKER}\ngate report` },
    { id: 2, user: bot, body: `${STATUS_MARKER}\nMerged.` },
  ];
  const route = `repos/${REPO}/issues/7/comments?per_page=100`;

  it("edits the status comment and leaves the gate report alone", async () => {
    const { api, calls } = fakeApi({ getAll: { [route]: comments } });
    await upsertComment(
      api,
      REPO,
      7,
      `${STATUS_MARKER}\nReady.`,
      STATUS_MARKER,
    );
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: `repos/${REPO}/issues/comments/2`,
        body: { body: `${STATUS_MARKER}\nReady.` },
      },
    ]);
  });

  it("posts a new status comment when only the gate report exists", async () => {
    const { api, calls } = fakeApi({
      getAll: { [route]: comments.slice(0, 1) },
    });
    await upsertComment(
      api,
      REPO,
      7,
      `${STATUS_MARKER}\nMerged.`,
      STATUS_MARKER,
    );
    expect(calls.map((c) => c.method)).toEqual(["POST"]);
  });
});
