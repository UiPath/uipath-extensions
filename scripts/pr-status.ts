import { isEntryPoint, run } from "./exec.ts";
import { createApi, type GhApi, requireEnv, runMain } from "./gh-api.ts";
import { check, oneLine } from "./patterns.ts";
import { STATUS_CONTEXT, upsertComment } from "./post-report.ts";
import { STATUS_MARKER } from "./publish-status.ts";
import { type ChangedFile, classifyFiles, openPullRequests } from "./select.ts";

const CI_FAILED = ["failure", "timed_out"];
const CI_UNFINISHED = ["cancelled", "startup_failure"];
const PLAIN_URL = /^https:\/\/[A-Za-z0-9._~/?=&#%-]+$/;

export type PreMergeState =
  | "checks-running"
  | "checks-failed"
  | "awaiting-approval"
  | "changes-requested"
  | "approved";

export interface PrFacts {
  ci: { conclusion: string | null; url: string } | undefined;
  validate: { state: string; url: string; description: string } | undefined;
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  draft?: boolean;
}

export function preMergeState({
  ci,
  validate,
  reviewDecision,
}: PrFacts): PreMergeState {
  // A rerun of CI leaves the verdict of its earlier attempt on the head.
  if (ci && ci.conclusion === null) return "checks-running";
  const conclusion = ci?.conclusion ?? "";
  if ([...CI_FAILED, ...CI_UNFINISHED].includes(conclusion)) {
    return "checks-failed";
  }
  if (validate?.state === "failure" || validate?.state === "error") {
    return "checks-failed";
  }
  if (validate?.state !== "success") return "checks-running";
  if (reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  return reviewDecision === "APPROVED" ? "approved" : "awaiting-approval";
}

const link = (url: string): string =>
  PLAIN_URL.test(url) ? url : "not available";

// A code span keeps GitHub from reading a mention, a link or markup in text the publisher can shape.
const quoted = (text: string): string => {
  const flat = oneLine(text, 140).replaceAll("`", "'");
  return flat ? ` \`${flat}\`` : "";
};

function failedText({ ci, validate }: PrFacts, sha: string): string {
  const conclusion = ci?.conclusion ?? "";
  if (ci && CI_FAILED.includes(conclusion)) {
    return `**Status: Checks failed** (${sha}). CI failed: ${link(ci.url)}. Next: fix it and run uip extension submit again.`;
  }
  if (ci && CI_UNFINISHED.includes(conclusion)) {
    return `**Status: Checks did not finish** (${sha}). Run: ${link(ci.url)}. Next: ask a maintainer to rerun CI.`;
  }
  const details = `${quoted(validate?.description ?? "")} Run: ${link(validate?.url ?? "")}.`;
  return validate?.state === "error"
    ? `**Status: Checks did not finish** (${sha}).${details} Next: ask a maintainer to rerun the gate.`
    : `**Status: Checks failed** (${sha}).${details} Next: open the run or the gate report comment, fix the cause and run uip extension submit again.`;
}

// A draft needs the same steps whether or not the code owner has approved, and the text stays true after the author marks it ready.
const draftText = (sha: string): string =>
  `**Status: Awaiting approval** (${sha}). Next: while the pull request is a draft, GitHub requests no reviewer, so request a code owner of the node folder from docs/REVIEW.md if none is requested yet (\`gh pr edit <number> --repo UiPath/uipath-extensions --add-reviewer <login or team>\`). An author who cannot push to this repository leaves that to a code owner. Once the code owner approves, mark it ready with \`gh pr ready <number> --repo UiPath/uipath-extensions\`, and the security team is asked to review.`;

export function renderPreMerge(facts: PrFacts, headSha: string): string {
  const sha = headSha.slice(0, 7);
  const text = ((): string => {
    switch (preMergeState(facts)) {
      case "checks-failed":
        return failedText(facts, sha);
      case "changes-requested":
        return `**Status: Changes requested** (${sha}). Next: answer the review comments and push again.`;
      case "approved":
        return facts.draft
          ? draftText(sha)
          : `**Status: Approved** (${sha}). Next: a code owner merges the pull request once every required review and check passes. Publishing usually takes about 5 minutes after the merge.`;
      case "awaiting-approval":
        return facts.draft
          ? draftText(sha)
          : `**Status: Awaiting approval** (${sha}). Next: a code owner reviews the pull request.`;
      case "checks-running":
        return `**Status: Checks running** (${sha}).`;
    }
  })();
  return `${STATUS_MARKER}\n${text}`;
}

interface ApiStatus {
  context: string;
  state: string;
  target_url: string | null;
  description: string | null;
}

async function readValidate(
  api: GhApi,
  repo: string,
  sha: string,
): Promise<PrFacts["validate"]> {
  const statuses = (await api.get(
    `repos/${repo}/commits/${sha}/statuses?per_page=100`,
  )) as ApiStatus[];
  const newest = statuses.find((status) => status.context === STATUS_CONTEXT);
  return (
    newest && {
      state: newest.state,
      url: newest.target_url ?? "",
      description: newest.description ?? "",
    }
  );
}

async function readReviewDecision(
  api: GhApi,
  repo: string,
  pr: number,
): Promise<PrFacts["reviewDecision"]> {
  const [owner, name] = repo.split("/");
  const number = check("number", String(pr));
  const response = (await api.send("POST", "graphql", {
    query: `query { repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { reviewDecision } } }`,
  })) as {
    data?: {
      repository?: {
        pullRequest?: { reviewDecision: PrFacts["reviewDecision"] };
      };
    };
  };
  const pull = response.data?.repository?.pullRequest;
  if (!pull) throw new Error(`no review decision for pull request ${number}`);
  return pull.reviewDecision;
}

export async function refreshStatus(
  api: GhApi,
  repo: string,
  headSha: string,
  checksSha: string = headSha,
): Promise<void> {
  check("repo", repo);
  check("commit", headSha, "head sha");
  check("commit", checksSha, "checks sha");
  const { default_branch: defaultBranch } = (await api.get(
    `repos/${repo}`,
  )) as {
    default_branch: string;
  };
  const matches = await openPullRequests(api, { repo, defaultBranch, headSha });
  const [pr] = matches;
  if (matches.length !== 1 || !pr) return;
  const files = (await api.getAll(
    `repos/${repo}/pulls/${pr.number}/files?per_page=100`,
  )) as ChangedFile[];
  if (classifyFiles(files).kind === "none") return;
  const facts: PrFacts = {
    ci: await latestCiRun(api, repo, checksSha),
    validate: await readValidate(api, repo, checksSha),
    reviewDecision: await readReviewDecision(api, repo, pr.number),
    draft: pr.draft === true,
  };
  const body = renderPreMerge(facts, checksSha);
  const { state, head } = (await api.get(
    `repos/${repo}/pulls/${pr.number}`,
  )) as { state: string; head: { sha: string } };
  if (state !== "open" || head.sha !== headSha) return;
  await upsertComment(api, repo, pr.number, body, STATUS_MARKER);
}

export async function latestCiRun(
  api: GhApi,
  repo: string,
  headSha: string,
): Promise<PrFacts["ci"]> {
  const { workflow_runs: runs } = (await api.get(
    `repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${headSha}`,
  )) as { workflow_runs: { conclusion: string | null; html_url: string }[] };
  const [newest] = runs;
  return newest && { conclusion: newest.conclusion, url: newest.html_url };
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    requireEnv("GH_TOKEN");
    const repo = check("repo", requireEnv("REPO"));
    const headSha = check("commit", requireEnv("HEAD_SHA"), "head sha");
    await refreshStatus(createApi(run), repo, headSha);
  });
}
