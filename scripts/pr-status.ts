import { isEntryPoint, run } from "./exec.ts";
import { createApi, type GhApi, requireEnv, runMain } from "./gh-api.ts";
import { check, oneLine } from "./patterns.ts";
import { ownComment, STATUS_CONTEXT, upsertComment } from "./post-report.ts";
import { STATUS_MARKER } from "./publish-status.ts";
import { type ChangedFile, classifyFiles, openPullRequests } from "./select.ts";

const CI_FAILED = ["failure", "timed_out"];
const CI_UNFINISHED = ["cancelled", "startup_failure"];
const PLAIN_URL = /^https:\/\/[A-Za-z0-9._~/?=&#%-]+$/;

const CODE_OWNERS = "@UiPath/maestro-dlg-backend";
const CONNECTOR_OWNERS = "@UiPath/integration-service-shield";
const CONNECTOR_PATH = /^nodes\/[^/]+\/connectors\//;

export type PreMergeState =
  | "ci-needs-approval"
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
  if (conclusion === "action_required") return "ci-needs-approval";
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
      case "ci-needs-approval":
        return `**Status: Waiting for a maintainer** (${sha}). CI waits for approval: ${link(facts.ci?.url ?? "")}. Next: a maintainer reads the changes and approves the run.`;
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

interface LivePull {
  state: string;
  head: { sha: string };
  requested_reviewers?: unknown[];
  requested_teams?: unknown[];
}

// The author of a fork can neither approve CI nor request a reviewer, so the owners must hear about both.
function ownerPing(
  facts: PrFacts,
  pr: { number: number; requested: boolean },
  repo: string,
  headSha: string,
  files: ChangedFile[],
): { marker: string; text: string } | undefined {
  const state = preMergeState(facts);
  if (state === "ci-needs-approval") {
    const sha = headSha.slice(0, 7);
    return {
      marker: `<!-- uipath-extensions:owner-ping ci ${sha} -->`,
      text: `${CODE_OWNERS} CI for ${sha} waits for approval, because this pull request comes from a fork. Read the changes, then approve the run: ${link(facts.ci?.url ?? "")}`,
    };
  }
  if (state !== "awaiting-approval" || !facts.draft || pr.requested) return;
  const owners = files.some((file) => CONNECTOR_PATH.test(file.filename))
    ? CONNECTOR_OWNERS
    : CODE_OWNERS;
  return {
    marker: "<!-- uipath-extensions:owner-ping review -->",
    text: `${owners} the checks passed and nobody is asked to review yet. The author cannot request a reviewer from a fork, so one of you requests the code owner: \`gh pr edit ${pr.number} --repo ${repo} --add-reviewer <login>\``,
  };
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
  const live = (await api.get(`repos/${repo}/pulls/${pr.number}`)) as LivePull;
  if (live.state !== "open" || live.head.sha !== headSha) return;
  await upsertComment(api, repo, pr.number, body, STATUS_MARKER);
  if (pr.head.repo?.full_name === repo) return;
  const requested =
    (live.requested_reviewers ?? []).length +
      (live.requested_teams ?? []).length >
    0;
  const ping = ownerPing(
    facts,
    { number: pr.number, requested },
    repo,
    headSha,
    files,
  );
  if (!ping) return;
  // An edit of the status comment may notify nobody, so the ping is a comment of its own.
  const comments = `repos/${repo}/issues/${pr.number}/comments`;
  const posted = (await api.getAll(`${comments}?per_page=100`)) as Parameters<
    typeof ownComment
  >[0];
  if (ownComment(posted, ping.marker)) return;
  await api.send("POST", comments, { body: `${ping.marker}\n${ping.text}` });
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
