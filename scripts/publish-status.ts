import { isEntryPoint, type Run, run, withToken } from "./exec.ts";
import {
  createApi,
  type GhApi,
  readAt,
  requireEnv,
  runMain,
} from "./gh-api.ts";
import { parseNodePath } from "./node-path.ts";
import { check, oneLine, PATTERNS, REGISTRATION_FILE } from "./patterns.ts";
import { upsertComment } from "./post-report.ts";
import {
  asSourceRegistration,
  type SourceRegistration,
} from "./registration.ts";
import { packageTag } from "./releases.ts";
import { isVersion, precedenceKey } from "./versions.ts";

export const STATUS_MARKER = "<!-- uipath-extensions:publish-status -->";
const BUILD_WORKFLOW = "build-index.yml";
const CATALOG_JOB = "catalog (prod)";
const PUBLISH_JOB = "publish (prod)";
const LEG_JOBS = ["pack-packages", "build-packages", "release-packages"];
const JOB_NAME_BREAK = /[\s,()]+/;
const FAILED_JOB = new Set(["failure", "timed_out", "cancelled"]);
const INDEX_TAG = /^index-prod-(\d+)$/;
const FAILED_POLL_LIMIT = 5;
const VERIFY_ATTEMPTS = 3;
const VERIFY_BUDGET_MS = 2 * 60_000;
const POST_RETRY_DELAY_MS = 5_000;
const NO_ASSET = /no assets match/;
const DEADLINE_REASON = "The build did not finish in 40 minutes";
const UNREACHABLE_REASON = "The status check could not reach GitHub";

export interface Expected {
  id: string;
  version: string;
  folder?: string;
  control?: { status: "blocked" | "yanked"; package: string };
}

export interface WatchRun {
  id: number;
  status: string;
  conclusion: string | null;
  runConclusion: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface Job {
  name: string;
  conclusion: string | null;
}

export type Decision =
  | { action: "wait" }
  | { action: "building"; run: WatchRun }
  | { action: "verify"; run: WatchRun }
  | { action: "failed"; run: WatchRun };

export type Status =
  | { state: "started" }
  | { state: "building"; runUrl: string }
  | { state: "ready"; runUrl: string; items: Expected[]; sequence: number }
  | { state: "ready-no-version"; runUrl: string }
  | { state: "failed"; runUrl: string; jobs: string[] }
  | { state: "not-in-index"; runUrl: string; missing: Expected[] }
  | { state: "unverified"; runUrl: string }
  | { state: "delayed" }
  | { state: "timeout"; reason: string };

export interface Author {
  login: string;
  type: string;
}

export interface Timing {
  pollMs: number;
  graceMs: number;
  deadlineMs: number;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export const realTiming: Timing = {
  pollMs: 20_000,
  graceMs: 90_000,
  deadlineMs: 40 * 60_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export interface Deps {
  idxApi: GhApi;
  wfApi: GhApi;
  wfRun: Run;
  timing: Timing;
  log?: (message: string) => void;
}

export interface Inputs {
  repo: string;
  wfRepo: string;
  baseSha: string;
  mergeSha: string;
}

export function expectedVersions(
  base: SourceRegistration | undefined,
  head: SourceRegistration,
): Expected[] {
  const before = new Map(base?.approved.map((e) => [e.version, e.status]));
  const changes: Expected[] = [];
  for (const { version, status } of head.approved) {
    const previous = before.get(version);
    if (previous === status) continue;
    if (status === "listed") changes.push({ id: head.id, version });
    else if (previous && (status === "yanked" || status === "blocked")) {
      changes.push({
        id: head.id,
        version,
        control: { status, package: head.package },
      });
    }
  }
  return changes;
}

const laterUpdate = (a: WatchRun, b: WatchRun): WatchRun =>
  Date.parse(b.updatedAt) > Date.parse(a.updatedAt) ? b : a;

function unretriedFailure(runs: WatchRun[]): WatchRun | undefined {
  if (runs.some((run) => run.status !== "completed")) return undefined;
  const failed = runs.filter((run) => run.conclusion === "failure");
  return failed.length === 0 ? undefined : failed.reduce(laterUpdate);
}

export function nextState(
  runs: WatchRun[],
  now: number,
  graceMs: number,
): Decision {
  const kept = runs
    .filter((run) => run.conclusion !== "cancelled")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (kept.length === 0) return { action: "wait" };
  const passed = kept.find((run) => run.conclusion === "success");
  if (passed) return { action: "verify", run: passed };
  const active = kept.filter((run) => run.status !== "completed");
  const oldestActive = active.at(-1);
  if (oldestActive) return { action: "building", run: oldestActive };
  const newest = kept.reduce(laterUpdate);
  return now - Date.parse(newest.updatedAt) >= graceMs
    ? { action: "failed", run: newest }
    : { action: "wait" };
}

const isTerminal = (status: Status): boolean =>
  !["started", "building", "delayed"].includes(status.state);

const code = (item: Expected): string => `\`${item.id}@${item.version}\``;

const names = (items: Expected[]): string => items.map(code).join(", ");

const be = (items: Expected[]): string => (items.length === 1 ? "is" : "are");

const inJobs = (jobs: string[]): string =>
  jobs.length === 0 ? "" : ` in ${jobs.map((job) => `\`${job}\``).join(", ")}`;

export function renderStatus(
  status: Status,
  author: Author,
  repo: string,
): string {
  // The registry can be public; keep private Actions links out of every status.
  const text = ((): string => {
    switch (status.state) {
      case "started":
        return "**Status: Merged.** The index build was started. It usually takes about 5 minutes.";
      case "building":
        return "**Status: Publishing.** The index build is running.";
      case "ready": {
        const summary = status.items.some((item) => item.control)
          ? `${status.items
              .map((item) =>
                item.control
                  ? `${code(item)} is ${item.control.status} in the prod control list and absent from the index.`
                  : `${code(item)} is listed in the prod index.`,
              )
              .join(" ")} Verified sequence ${status.sequence}.`
          : `${names(status.items)} ${be(status.items)} in the prod index (sequence ${status.sequence}).`;
        return [
          `**Status: Published.** ${summary}`,
          ...status.items.flatMap((item) =>
            item.control || item.folder === undefined
              ? []
              : [`Node: https://github.com/${repo}/tree/main/${item.folder}`],
          ),
        ].join("\n");
      }
      case "ready-no-version":
        return "**Status: Build completed.** No version change was verified.";
      case "failed":
        return `**Status: Publish failed.** The index build failed${inJobs(status.jobs)}. It retries once by itself and again at the next hourly run.`;
      case "not-in-index":
        if (status.missing.some((item) => item.control))
          return `**Status: Publish failed.** The prod index and control list do not reflect the expected changes for ${names(status.missing)}. Ask a maintainer to read the run log.`;
        return `**Status: Publish failed.** The index build finished, but ${names(status.missing)} ${be(status.missing)} not in the prod index. Ask a maintainer to read the run log.`;
      case "unverified":
        return "**Status: Published state unknown.** The index build finished, but the status check could not read the prod index. Ask a maintainer to check the index.";
      case "delayed":
        return "**Status: Publishing delayed.** The build could not be started from here. The hourly build picks this up within about an hour.";
      case "timeout":
        return `**Status: Publishing delayed.** ${status.reason}. The hourly build keeps trying.`;
    }
  })();
  const mention =
    isTerminal(status) &&
    author.type === "User" &&
    PATTERNS.login.test(author.login)
      ? `@${author.login} `
      : "";
  return `${STATUS_MARKER}\n${mention}${text}`;
}

interface ApiPull {
  number: number;
  merge_commit_sha: string | null;
  merged_at: string | null;
  user: { login: string; type: string };
}

interface ApiFile {
  filename: string;
  status?: string;
}

interface ApiRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  updated_at: string;
}

const registeredNode = (path: string) => {
  const node = parseNodePath(path);
  return node?.file === REGISTRATION_FILE ? node : undefined;
};

async function findExpected(api: GhApi, inputs: Inputs): Promise<Expected[]> {
  const { repo, baseSha, mergeSha } = inputs;
  const compare = (await api.get(
    `repos/${repo}/compare/${baseSha}...${mergeSha}`,
  )) as { files?: ApiFile[] };
  const expected: Expected[] = [];
  for (const file of compare.files ?? []) {
    const node = registeredNode(file.filename);
    if (file.status === "removed" || node === undefined) continue;
    const head = await readAt(api, repo, file.filename, mergeSha);
    if (head === undefined) continue;
    const base = await readAt(api, repo, file.filename, baseSha);
    expected.push(
      ...expectedVersions(
        base === undefined ? undefined : asSourceRegistration(base),
        asSourceRegistration(head),
      ).map((item) => ({ ...item, folder: node.folder })),
    );
  }
  return expected;
}

const jobFailed = (job: Job): boolean => FAILED_JOB.has(job.conclusion ?? "");

export const failedLegs = (jobs: Job[], expected: Expected[]): string[] => {
  const tags = new Set(
    expected.map((item) => packageTag(item.id, item.version)),
  );
  return jobs
    .filter(
      (job) =>
        jobFailed(job) &&
        LEG_JOBS.some((leg) => job.name.startsWith(leg)) &&
        job.name.split(JOB_NAME_BREAK).some((word) => tags.has(word)),
    )
    .map((job) => job.name);
};

const failedPublish = (jobs: Job[]): string[] =>
  jobs
    .filter((job) => job.name === PUBLISH_JOB && jobFailed(job))
    .map((job) => job.name);

export function judge(
  conclusion: string | null,
  jobs: Job[],
  expected: Expected[],
): "success" | "failure" | "dry" {
  if (failedLegs(jobs, expected).length > 0) return "failure";
  // A withdrawal alone should not pass on a catalog copy after a failed publish.
  if (
    expected.every((item) => item.control) &&
    failedPublish(jobs).length > 0
  ) {
    return "failure";
  }
  if (
    jobs.some((job) => job.name === CATALOG_JOB && job.conclusion === "success")
  ) {
    return "success";
  }
  return conclusion === "success" ? "dry" : "failure";
}

type JobPages = { jobs?: Job[] }[];

const fetchJobs = async (
  api: GhApi,
  wfRepo: string,
  runId: number,
): Promise<Job[]> =>
  (
    (await api.getAll(
      `repos/${wfRepo}/actions/runs/${runId}/jobs?per_page=100`,
    )) as JobPages
  ).flatMap((page) => page.jobs ?? []);

interface Judgement {
  verdict: ReturnType<typeof judge>;
  failedJobs: string[];
}

// A manual rerun keeps the run id and moves the update time.
const attemptKey = (id: number, updatedAt: string): string =>
  `${id} ${updatedAt}`;

async function watch(
  deps: Deps,
  inputs: Inputs,
  expected: Expected[],
  since: string,
  announce: (status: Status) => Promise<void>,
): Promise<Status> {
  const { wfApi, timing } = deps;
  const deadline = timing.now() + timing.deadlineMs;
  const judged = new Map<string, Judgement>();
  const failedStatus = (run: WatchRun): Status => ({
    state: "failed",
    runUrl: run.url,
    jobs: judged.get(attemptKey(run.id, run.updatedAt))?.failedJobs ?? [],
  });
  let unretried: WatchRun | undefined;
  let announced: number | undefined;
  let waitingOn: string | undefined;
  let failedPolls = 0;
  const path = `repos/${inputs.wfRepo}/actions/workflows/${BUILD_WORKFLOW}/runs?per_page=30&created=${encodeURIComponent(`>=${since}`)}`;
  const gh = async <T>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await call();
    } catch (error) {
      failedPolls += 1;
      deps.log?.(`poll failed: ${(error as Error).message}`);
      return undefined;
    }
  };
  for (;;) {
    const listed = (await gh(() => wfApi.get(path))) as
      | { workflow_runs?: ApiRun[] }
      | undefined;
    let runs: WatchRun[] | undefined = listed ? [] : undefined;
    for (const raw of listed?.workflow_runs ?? []) {
      let conclusion = raw.conclusion;
      if (raw.status === "completed" && conclusion !== "cancelled") {
        const key = attemptKey(raw.id, raw.updated_at);
        let judgement = judged.get(key);
        if (!judgement) {
          const jobs = await gh(() => fetchJobs(wfApi, inputs.wfRepo, raw.id));
          if (jobs === undefined) {
            runs = undefined;
            break;
          }
          judgement = {
            verdict: judge(raw.conclusion, jobs, expected),
            failedJobs: [...failedLegs(jobs, expected), ...failedPublish(jobs)],
          };
          judged.set(key, judgement);
        }
        if (judgement.verdict === "dry") continue;
        conclusion = judgement.verdict;
      }
      runs?.push({
        id: raw.id,
        status: raw.status,
        conclusion,
        runConclusion: raw.conclusion,
        url: raw.html_url,
        createdAt: raw.created_at,
        updatedAt: raw.updated_at,
      });
    }
    if (runs) {
      failedPolls = 0;
      const active = runs.filter((run) => run.status !== "completed");
      let decision = nextState(runs, timing.now(), timing.graceMs);
      // Several merges can share a build. Recheck a missing version when a
      // different run succeeds or the last pending build finishes.
      if (
        decision.action === "verify" &&
        active.length &&
        waitingOn === attemptKey(decision.run.id, decision.run.updatedAt)
      ) {
        decision = nextState(active, timing.now(), timing.graceMs);
      }
      if (decision.action === "verify") {
        const { run } = decision;
        const status = await verify(
          deps,
          inputs.wfRepo,
          run,
          expected,
          deadline,
        );
        if (status.state !== "not-in-index") return status;
        const key = attemptKey(run.id, run.updatedAt);
        if (run.runConclusion === "success") {
          // A later failed build can still dispatch its automatic retry.
          const pending = runs.filter(
            (other) =>
              other.status !== "completed" ||
              (other.conclusion === "failure" &&
                Date.parse(other.updatedAt) > Date.parse(run.updatedAt)),
          );
          if (pending.length === 0) return status;
          waitingOn = key;
          decision = nextState(pending, timing.now(), timing.graceMs);
        } else {
          // The run broke before it published the version, so a retry still can.
          const judgement = judged.get(key);
          if (judgement) judgement.verdict = "failure";
          run.conclusion = "failure";
        }
      }
      if (decision.action === "failed") return failedStatus(decision.run);
      unretried = unretriedFailure(runs);
      if (decision.action === "building" && announced !== decision.run.id) {
        announced = decision.run.id;
        await announce({ state: "building", runUrl: decision.run.url });
      }
    }
    if (failedPolls >= FAILED_POLL_LIMIT) {
      return { state: "timeout", reason: UNREACHABLE_REASON };
    }
    if (timing.now() >= deadline) {
      return unretried
        ? failedStatus(unretried)
        : { state: "timeout", reason: DEADLINE_REASON };
    }
    await timing.sleep(timing.pollMs);
  }
}

async function latestIndexTag(
  api: GhApi,
  wfRepo: string,
): Promise<{ tag: string; sequence: number } | undefined> {
  const releases = (await api.getAll(
    `repos/${wfRepo}/releases?per_page=100`,
  )) as { tag_name: string; draft: boolean }[];
  const sequences = releases.flatMap((release) => {
    const match = release.draft ? null : INDEX_TAG.exec(release.tag_name);
    return match?.[1] ? [Number(match[1])] : [];
  });
  if (sequences.length === 0) return undefined;
  const sequence = Math.max(...sequences);
  return { tag: `index-prod-${sequence}`, sequence };
}

type Lookup = "found" | "absent" | "error";

interface Versioned {
  versions?: { version: string }[];
}

async function lookup(
  deps: Deps,
  wfRepo: string,
  tag: string,
  item: Expected,
  until: number,
  cache: Map<string, string>,
): Promise<Lookup> {
  const match = PATTERNS.node.exec(item.id);
  if (!match) return "absent";
  const download = async (asset: string, missingIsExpected = false) => {
    const cached = cache.get(asset);
    if (cached !== undefined) return { code: 0, stdout: cached, stderr: "" };
    const result = await deps.wfRun(
      "gh",
      ["release", "download", tag, "-R", wfRepo, "-p", asset, "-O", "-"],
      // execFile reads a timeout of 0 as no limit.
      { timeout: Math.max(1, until - deps.timing.now()) },
    );
    if (result.code === 0) {
      cache.set(asset, result.stdout);
    } else if (!(missingIsExpected && NO_ASSET.test(result.stderr))) {
      console.warn(
        `publish-status: cannot download ${asset} of ${tag}: ${oneLine(result.stderr, 200)}`,
      );
    }
    return result;
  };
  const index = await download("index.json");
  if (index.code !== 0) return "error";
  try {
    const { items } = JSON.parse(index.stdout) as {
      items: (Versioned & { id: string })[];
    };
    // Absence is only evidence when every row can be identified.
    if (
      !Array.isArray(items) ||
      items.some(
        (row) => typeof row.id !== "string" || !PATTERNS.node.test(row.id),
      )
    )
      return "error";
    const matches = items.filter((candidate) => candidate.id === item.id);
    if (matches.length > 1) return "error";
    const [entry] = matches;
    if (entry) {
      let versions = entry.versions;
      if (!versions) {
        const detail = await download(
          `nodes__${match[1]}__${match[2]}.json`,
          !item.control,
        );
        if (detail.code !== 0) {
          return !item.control && NO_ASSET.test(detail.stderr)
            ? "absent"
            : "error";
        }
        versions = (JSON.parse(detail.stdout) as Versioned).versions;
      }
      if (
        !Array.isArray(versions) ||
        versions.some((v) => !isVersion(v.version))
      )
        return "error";
      const listed = versions.some((v) =>
        item.control
          ? precedenceKey(v.version) === precedenceKey(item.version)
          : v.version === item.version,
      );
      if (listed) return item.control ? "absent" : "found";
    }
    if (!item.control) return "absent";
    const control = await download("control.json");
    if (control.code !== 0) return "error";
    const data = JSON.parse(control.stdout);
    const { status, package: pkg } = item.control;
    const entries = data[status];
    if (
      !Number.isSafeInteger(data.sequence) ||
      `index-prod-${data.sequence}` !== tag ||
      !Array.isArray(entries)
    )
      return "error";
    return entries.some(
      (e) =>
        e.package === pkg &&
        isVersion(e.version) &&
        precedenceKey(e.version) === precedenceKey(item.version),
    )
      ? "found"
      : "absent";
  } catch (error) {
    console.warn(
      `publish-status: cannot read release ${tag}: ${oneLine(String(error), 200)}`,
    );
    cache.clear();
    return "error";
  }
}

async function retried<T>(
  deps: Deps,
  until: number,
  read: () => Promise<T>,
  settled: (value: T) => boolean,
): Promise<{ value: T } | undefined> {
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      const left = Math.max(0, until - deps.timing.now());
      await deps.timing.sleep(Math.min(deps.timing.pollMs, left));
    }
    if (deps.timing.now() >= until) return undefined;
    try {
      const value = await read();
      if (settled(value)) return { value };
    } catch (error) {
      deps.log?.(`index read failed: ${(error as Error).message}`);
    }
  }
  return undefined;
}

async function verify(
  deps: Deps,
  wfRepo: string,
  run: WatchRun,
  expected: Expected[],
  deadline: number,
): Promise<Status> {
  if (expected.length === 0) {
    return { state: "ready-no-version", runUrl: run.url };
  }
  const until = Math.min(deps.timing.now() + VERIFY_BUDGET_MS, deadline);
  const read = await retried(
    deps,
    until,
    () => latestIndexTag(deps.wfApi, wfRepo),
    () => true,
  );
  if (!read) return { state: "unverified", runUrl: run.url };
  const latest = read.value;
  if (!latest) {
    return { state: "not-in-index", runUrl: run.url, missing: expected };
  }
  const missing: Expected[] = [];
  const cache = new Map<string, string>();
  let unverified = false;
  for (const item of expected) {
    const found = await retried(
      deps,
      until,
      () => lookup(deps, wfRepo, latest.tag, item, until, cache),
      (result) => result !== "error",
    );
    if (!found) unverified = true;
    else if (found.value === "absent") missing.push(item);
  }
  if (missing.length > 0) {
    return { state: "not-in-index", runUrl: run.url, missing };
  }
  if (unverified) return { state: "unverified", runUrl: run.url };
  return {
    state: "ready",
    runUrl: run.url,
    items: expected,
    sequence: latest.sequence,
  };
}

export async function publishStatus(
  deps: Deps,
  inputs: Inputs,
): Promise<number> {
  const { idxApi, wfApi } = deps;
  const log = deps.log ?? (() => {});
  let dispatchFailed = false;
  try {
    await wfApi.send(
      "POST",
      `repos/${inputs.wfRepo}/actions/workflows/${BUILD_WORKFLOW}/dispatches`,
      { ref: "main" },
    );
  } catch (error) {
    dispatchFailed = true;
    log(`could not start the build: ${(error as Error).message}`);
  }

  const pulls = (await idxApi.get(
    `repos/${inputs.repo}/commits/${inputs.mergeSha}/pulls`,
  )) as ApiPull[];
  const pull = pulls.find((p) => p.merge_commit_sha === inputs.mergeSha);
  const since = pull?.merged_at;
  if (!pull || !since) {
    log(
      `no merged pull request has merge commit ${inputs.mergeSha}, nothing to report`,
    );
    return dispatchFailed ? 1 : 0;
  }

  const post = (status: Status) =>
    upsertComment(
      idxApi,
      inputs.repo,
      pull.number,
      renderStatus(status, pull.user, inputs.repo),
      STATUS_MARKER,
    );
  const announce = async (status: Status) => {
    try {
      await post(status);
    } catch (error) {
      log(`could not update the comment: ${(error as Error).message}`);
    }
  };
  const postLast = async (status: Status) => {
    try {
      await post(status);
    } catch (error) {
      log(
        `could not post the last comment, trying once more: ${(error as Error).message}`,
      );
      await deps.timing.sleep(POST_RETRY_DELAY_MS);
      await post(status);
    }
  };

  if (dispatchFailed) {
    await postLast({ state: "delayed" });
    return 1;
  }

  const expected = await findExpected(idxApi, inputs);
  await announce({ state: "started" });

  const status = await watch(deps, inputs, expected, since, announce);
  await postLast(status);
  return status.state === "ready" || status.state === "ready-no-version"
    ? 0
    : 1;
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    requireEnv("GH_TOKEN");
    const inputs: Inputs = {
      repo: check("repo", requireEnv("REPO")),
      wfRepo: check("repo", requireEnv("WF_REPO")),
      baseSha: check("commit", requireEnv("BASE_SHA")),
      mergeSha: check("commit", requireEnv("MERGE_SHA")),
    };
    const wfRun = withToken(run, () => requireEnv("WF_TOKEN"));
    process.exitCode = await publishStatus(
      {
        idxApi: createApi(run),
        wfApi: createApi(wfRun),
        wfRun,
        timing: realTiming,
        log: (message) => console.log(message),
      },
      inputs,
    );
  });
}
