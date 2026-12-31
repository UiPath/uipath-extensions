import type { GhApi } from "./gh-api.ts";
import type { GateResult } from "./library.ts";
import { oneLine } from "./patterns.ts";

// upsertComment finds the report it posted before by this exact string at the start of the comment.
export const MARKER = "<!-- uipath-extensions:gate-report -->";
export const REPORT_AUTHOR = "github-actions[bot]";
export const STATUS_CONTEXT = "validate";
export const COMMENT_LIMIT = 60_000;
const RESULTS_LIMIT = 20_000;
const INVISIBLE =
  /[\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{2069}\u{feff}]/gu;

export interface ReportView {
  node: string;
  version: string;
  verdict: "success" | "failure";
  problems: string[];
  results: GateResult[];
  runUrl: string;
}

export function fence(text: string, info = ""): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const mark = "`".repeat(Math.max(3, longest + 1));
  return `${mark}${info}\n${text}\n${mark}`;
}

export const visible = (text: string): string =>
  text.replace(
    INVISIBLE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

function truncate(text: string, limit: number): { text: string; cut: number } {
  if (text.length <= limit) return { text, cut: 0 };
  const head = text.slice(0, limit);
  const kept = head.slice(0, Math.max(head.lastIndexOf("\n"), 0));
  return { text: kept, cut: text.length - kept.length };
}

export function formatResults(results: GateResult[]): string {
  return results
    .map((result) => {
      const lines = result.findings.map((finding) => {
        const line = finding.line ? `:${finding.line}` : "";
        const where = finding.file
          ? ` (${oneLine(finding.file, 120)}${line})`
          : "";
        return `    ${oneLine(finding.message, 400)}${where}`;
      });
      const hash = result.data?.surfaceHash;
      if (
        result.id === "schema-diff" &&
        typeof hash === "string" &&
        /^[a-f0-9]{64}$/.test(hash)
      ) {
        lines.push(`    surface_hash: "${hash}"`);
      }
      return [
        `${result.status.padEnd(7)} ${oneLine(result.id, 60)}`,
        ...lines,
      ].join("\n");
    })
    .join("\n");
}

export function renderReport(view: ReportView): string {
  const passed = view.verdict === "success";
  const results = truncate(visible(formatResults(view.results)), RESULTS_LIMIT);
  const problems =
    view.problems.length > 0
      ? fence(
          visible(view.problems.map((p) => oneLine(p, 400)).join("\n")),
          "text",
        )
      : "";
  const head = [
    MARKER,
    view.node
      ? `## Gate report for ${view.node} ${view.version}`
      : "## Gate report",
    passed
      ? "Every gate passed or carries a reviewer note. A person still reads the pull request diff."
      : "The gates did not pass.",
    passed
      ? "Next: a code owner reviews and approves this pull request, then merges it. Publishing usually takes about 5 minutes. The status comment on this pull request follows each step."
      : "Next: fix the findings below and run uip extension submit again.",
    problems,
    "### Gate results",
  ]
    .filter(Boolean)
    .join("\n\n");
  const resultsBlock = fence(
    results.cut > 0
      ? `${results.text}\n... ${results.cut} more characters not shown`
      : results.text || "no results",
    "text",
  );
  const footer = `[Workflow run](${view.runUrl})`;
  return [head, resultsBlock, footer].join("\n\n");
}

interface Comment {
  id: number;
  body?: string | null;
  user: { login: string };
}

export const ownComment = <T extends Comment>(
  comments: T[],
  marker: string = MARKER,
): T | undefined =>
  comments.find(
    (comment) =>
      comment.user.login === REPORT_AUTHOR &&
      comment.body?.startsWith(marker) === true,
  );

export async function upsertComment(
  api: GhApi,
  repo: string,
  pr: number,
  body: string,
  marker: string = MARKER,
): Promise<void> {
  const comments = (await api.getAll(
    `repos/${repo}/issues/${pr}/comments?per_page=100`,
  )) as Comment[];
  const mine = ownComment(comments, marker);
  if (mine) {
    await api.send("PATCH", `repos/${repo}/issues/comments/${mine.id}`, {
      body,
    });
  } else {
    await api.send("POST", `repos/${repo}/issues/${pr}/comments`, { body });
  }
}

// A status belongs to a commit, so every open pull request on that commit shows it.
// None of them posts one while another open pull request shares the commit, and none posts on a
// merge queue commit, so the required check stays missing instead of showing another pull request's verdict.
export async function sharedHeadProblem(
  api: GhApi,
  repo: string,
  pr: number,
  sha: string,
): Promise<{ problem: string; queue: boolean } | undefined> {
  const queue = (await api.getAll(
    `repos/${repo}/git/matching-refs/heads/gh-readonly-queue/`,
  )) as { object: { sha: string } }[];
  if (queue.some((ref) => ref.object.sha === sha)) {
    return { problem: `${sha} is a merge queue commit`, queue: true };
  }
  const open = (await api.getAll(
    `repos/${repo}/pulls?state=open&per_page=100`,
  )) as { number: number; head: { sha: string } }[];
  const onHead = open.filter((pull) => pull.head.sha === sha);
  const other =
    pr > 0
      ? onHead.find((pull) => pull.number !== pr)
      : onHead.length > 1
        ? onHead[0]
        : undefined;
  return (
    other && {
      problem: `pull request #${other.number} has the same head commit`,
      queue: false,
    }
  );
}

// The comment names why the check waits, because no status says it.
export const sharedHeadComment = ({
  problem,
  queue,
}: {
  problem: string;
  queue: boolean;
}): string =>
  [
    MARKER,
    "## Gate report",
    `No \`validate\` status for this commit: ${problem}. A status belongs to the commit, so the gate posts none while another pull request could show it.`,
    "",
    queue
      ? "Next: push a new commit to this pull request. The merge queue run of this commit gets its own status."
      : "Next: push a new commit to this pull request, or ask a maintainer to close the other pull request and then re-run CI.",
  ].join("\n");

export async function postStatus(
  api: GhApi,
  repo: string,
  sha: string,
  state: "success" | "failure" | "error",
  description: string,
  targetUrl: string,
  context: string = STATUS_CONTEXT,
): Promise<void> {
  await api.send("POST", `repos/${repo}/statuses/${sha}`, {
    state,
    context,
    description: oneLine(description, 140),
    target_url: targetUrl,
  });
}

export const GATE_STATUS_SERVICE = "https://cla.prd.uipath.systems";
export const GATE_STATUS_PATH = "/gate/status";
export const GATE_STATUS_TIMEOUT_MS = 10_000;
export const GATE_STATUS_RETRY_DELAY_MS = 2_000;

export async function actionsIdToken(
  env: NodeJS.ProcessEnv,
  audience: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !requestToken) {
    throw new Error("the job has no id-token permission");
  }
  const response = await fetchFn(
    `${url}&audience=${encodeURIComponent(audience)}`,
    {
      headers: {
        Authorization: `bearer ${requestToken}`,
        Accept: "application/json; api-version=2.0",
      },
      signal: AbortSignal.timeout(GATE_STATUS_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`the id token request answered ${response.status}`);
  }
  const { value } = (await response.json()) as { value?: unknown };
  if (typeof value !== "string" || value === "") {
    throw new Error("the id token response has no value");
  }
  console.log(`::add-mask::${value}`);
  return value;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function postAppStatus(
  fetchFn: typeof fetch,
  token: string,
  input: {
    sha: string;
    state: "success" | "failure" | "error";
    description: string;
    targetUrl: string;
  },
  service = GATE_STATUS_SERVICE,
  retryDelayMs = GATE_STATUS_RETRY_DELAY_MS,
): Promise<void> {
  const send = () =>
    fetchFn(`${service}${GATE_STATUS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(GATE_STATUS_TIMEOUT_MS),
      body: JSON.stringify({
        token,
        sha: input.sha,
        state: input.state,
        description: oneLine(input.description, 140),
        target_url: input.targetUrl,
      }),
    });
  let response = await send().catch(() => undefined);
  if (response === undefined || response.status >= 500) {
    await sleep(retryDelayMs);
    response = await send();
  }
  if (response.status !== 204) {
    const body = (await response.text()).slice(0, 200);
    throw new Error(
      `the gate status service answered ${response.status}: ${body}`,
    );
  }
}
