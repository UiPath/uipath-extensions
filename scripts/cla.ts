import { run as defaultRun, isEntryPoint } from "./exec.ts";
import {
  createApi,
  type GhApi,
  readAt,
  requireEnv,
  runMain,
} from "./gh-api.ts";
import { check } from "./patterns.ts";
import { ownComment, postStatus, sharedHeadProblem } from "./post-report.ts";

export const CLA_CONTEXT = "cla";
export const CLA_MARKER = "<!-- uipath-extensions:cla -->";
export const CLA_SENTENCE =
  "I have read the UiPath Contributor License Agreement and I accept it.";
export const CLA_URL =
  "https://www.uipath.com/assets/downloads/uipath-contributor-license-agreement";
const CLA_FILE = "CLA.md";
const CLA_NAME = "UiPath Contributor License Agreement";
const REVISION = /\/blob\/([^/\s]+)\/CLA\.md\)/;
const VERSION = /^Version: (v\.\d{8})$/m;
const RECORDED = /^@\S+ \(GitHub user id (\d+)\) accepted the /m;
const EDITORS =
  "query($id: ID!) { node(id: $id) { ... on IssueComment { author { login } editor { login } } } }";

interface User {
  login: string;
  id: number;
}

// GitHub Apps whose pull requests need no agreement, by their immutable user id:
// an App cannot accept, and what these open has no human author. Any other App
// is asked like a person, so a maintainer notices it.
const EXEMPT_APPS = new Map<number, string>([
  [49699333, "GitHub's Dependabot"],
]);

interface PullRequest {
  state: string;
  user: User;
  head: { sha: string };
}

export interface IssueComment {
  id: number;
  node_id: string;
  user: User;
  body?: string | null;
  html_url: string;
  created_at: string;
  updated_at: string;
}

interface CommitStatus {
  context: string;
  state: string;
}

export interface ClaReportInputs {
  repo: string;
  event: string;
  runUrl: string;
  headSha: string;
  selectResult: string;
  kind: string;
  pr: number;
  member: boolean;
}

export type ClaVerdict = "success" | "failure";

// Only a comment from the author of the pull request counts, only the sentence alone,
// and only one posted after the request, because the request names the text the author accepts.
// An edited comment does not count, because its time would not be the time of the sentence.
export const acceptance = (
  comments: IssueComment[],
  author: User,
  request: IssueComment,
): IssueComment | undefined =>
  comments.find(
    (comment) =>
      comment.id > request.id &&
      comment.user.id === author.id &&
      comment.body?.trim() === CLA_SENTENCE &&
      comment.updated_at === comment.created_at,
  );

// The request keeps the commit of CLA.md that it named first, so a later edit
// of CLA.md does not change what the author accepted.
const revisionOf = (request: IssueComment): string => {
  const revision = request.body?.match(REVISION)?.[1];
  if (revision === undefined) {
    throw new Error(
      `the ${CLA_CONTEXT} comment ${request.html_url} names no commit of ${CLA_FILE}. Delete it, and the next gate run posts a new request.`,
    );
  }
  return check("commit", revision);
};

async function currentRevision(api: GhApi, repo: string): Promise<string> {
  const commits = (await api.get(
    `repos/${repo}/commits?path=${CLA_FILE}&per_page=1`,
  )) as { sha: string }[];
  const sha = commits[0]?.sha;
  if (sha === undefined) {
    throw new Error(`${CLA_FILE} has no commit on the default branch`);
  }
  return check("commit", sha);
}

const agreementUrl = (repo: string, revision: string): string =>
  `https://github.com/${repo}/blob/${revision}/${CLA_FILE}`;

export const versionOf = (text: string | undefined): string | undefined =>
  text?.match(VERSION)?.[1];

// A commit of CLA.md from before it named a version keeps the wording that its
// request and record were posted with, which links only that commit.
const named = (copy: string, version: string | undefined): string =>
  version === undefined
    ? `[${CLA_NAME}](${copy})`
    : `[${CLA_NAME}](${CLA_URL}) ${version} ([text of this version](${copy}))`;

const HEADING = [CLA_MARKER, "### Contributor License Agreement", ""];

const requestBody = (author: User, agreement: string): string =>
  [
    ...HEADING,
    `@${author.login}, this pull request adds or changes a node, so UiPath needs you to accept the ${agreement} before it can merge.`,
    "",
    "To accept it, read the agreement and post this sentence as a new comment on this pull request, with no other text:",
    "",
    "```text",
    CLA_SENTENCE,
    "```",
    "",
    `The \`${CLA_CONTEXT}\` check passes after your comment. Only a comment from the author of the pull request, posted after this one, counts.`,
  ].join("\n");

const acceptedBody = (
  author: User,
  agreement: string,
  comment: IssueComment,
): string =>
  [
    ...HEADING,
    `@${author.login} (GitHub user id ${author.id}) accepted the ${agreement} on ${comment.created_at} in [this comment](${comment.html_url}).`,
  ].join("\n");

interface ClaState {
  request?: IssueComment;
  accepted?: IssueComment;
  kept: boolean;
}

interface Editors {
  data?: {
    node?: {
      author?: { login: string } | null;
      editor?: { login: string } | null;
    } | null;
  };
}

// Only the bot turns its comment into a record. A record that another account
// edited last could say anything, so the comments decide again.
async function keeps(
  api: GhApi,
  request: IssueComment,
  author: User,
): Promise<boolean> {
  if (Number(request.body?.match(RECORDED)?.[1]) !== author.id) return false;
  const reply = (await api.send("POST", "graphql", {
    query: EDITORS,
    id: request.node_id,
  })) as Editors | undefined;
  const editor = reply?.data?.node?.editor?.login;
  return editor !== undefined && editor === reply?.data?.node?.author?.login;
}

async function readState(
  api: GhApi,
  repo: string,
  pr: number,
  author: User,
): Promise<ClaState> {
  const comments = (await api.getAll(
    `repos/${repo}/issues/${pr}/comments?per_page=100`,
  )) as IssueComment[];
  const request = ownComment(comments, CLA_MARKER);
  const accepted = request && acceptance(comments, author, request);
  return {
    request,
    accepted,
    kept:
      request !== undefined &&
      accepted === undefined &&
      (await keeps(api, request, author)),
  };
}

async function record(
  api: GhApi,
  repo: string,
  pr: number,
  headSha: string,
  author: User,
  { request, accepted, kept }: ClaState,
): Promise<ClaVerdict> {
  const status = async (
    passed: boolean,
    target: string,
  ): Promise<ClaVerdict> => {
    await postStatus(
      api,
      repo,
      headSha,
      passed ? "success" : "failure",
      `@${author.login} ${passed ? "accepted" : "has not accepted"} the ${CLA_NAME}.`,
      target,
      CLA_CONTEXT,
    );
    return passed ? "success" : "failure";
  };
  // A record stays once the bot wrote it, so an author who deletes or edits the
  // acceptance afterwards does not undo it.
  if (request && kept) {
    return status(true, request.html_url);
  }
  const revision = request
    ? revisionOf(request)
    : await currentRevision(api, repo);
  const copy = agreementUrl(repo, revision);
  const agreement = named(
    copy,
    versionOf(await readAt(api, repo, CLA_FILE, revision)),
  );
  const body = accepted
    ? acceptedBody(author, agreement, accepted)
    : requestBody(author, agreement);
  if (!request) {
    await api.send("POST", `repos/${repo}/issues/${pr}/comments`, { body });
  } else if (request.body !== body) {
    await api.send("PATCH", `repos/${repo}/issues/comments/${request.id}`, {
      body,
    });
  }
  return status(accepted !== undefined, accepted?.html_url ?? copy);
}

// The gate and cla.yml both write the check. A run that read the comments just
// before the author accepted would post a stale failure, so a failure is followed
// by a second read that can only turn it into a success.
export async function checkCla(
  api: GhApi,
  repo: string,
  pr: number,
  headSha: string,
  pull: PullRequest,
): Promise<ClaVerdict> {
  const first = await readState(api, repo, pr, pull.user);
  if ((await record(api, repo, pr, headSha, pull.user, first)) === "success") {
    return "success";
  }
  const second = await readState(api, repo, pr, pull.user);
  return second.accepted || second.kept
    ? record(api, repo, pr, headSha, pull.user, second)
    : "failure";
}

const exemptApp = (user: User): string | undefined => {
  const name = EXEMPT_APPS.get(user.id);
  return name && `@${user.login} is ${name}, no agreement needed.`;
};

const readPull = async (
  api: GhApi,
  repo: string,
  pr: number,
): Promise<PullRequest> =>
  (await api.get(`repos/${repo}/pulls/${pr}`)) as PullRequest;

export async function reportCla(
  api: GhApi,
  input: ClaReportInputs,
): Promise<ClaVerdict | "skipped"> {
  if (input.event !== "merge_group") {
    const shared = await sharedHeadProblem(
      api,
      input.repo,
      input.pr,
      input.headSha,
    );
    if (shared) {
      console.log(
        `::warning::no ${CLA_CONTEXT} status posted: ${shared.problem}`,
      );
      return "skipped";
    }
  }
  const status = (state: "success" | "error", description: string) =>
    postStatus(
      api,
      input.repo,
      input.headSha,
      state,
      description,
      input.runUrl,
      CLA_CONTEXT,
    );
  if (input.selectResult !== "success") {
    await status(
      "error",
      "The gate workflow failed before a verdict. See the run.",
    );
    return "failure";
  }
  if (input.kind === "none") {
    await status("success", "No node folder changed, no agreement needed.");
    return "success";
  }
  if (input.kind !== "source" && input.kind !== "invalid") {
    await status(
      "error",
      "The gate workflow could not classify the pull request.",
    );
    return "failure";
  }
  const pull = await readPull(api, input.repo, input.pr);
  const app = exemptApp(pull.user);
  if (app) {
    await status("success", app);
    return "success";
  }
  if (input.member) {
    const [org] = input.repo.split("/");
    await status(
      "success",
      `@${pull.user.login} is a member of the ${org} organization, no agreement needed.`,
    );
    return "success";
  }
  return checkCla(api, input.repo, input.pr, input.headSha, pull);
}

// Runs after a new comment. It only settles a check that the gate already
// failed, so it never decides whether a pull request needs the agreement.
export async function recheckCla(
  api: GhApi,
  repo: string,
  pr: number,
): Promise<ClaVerdict | "skipped"> {
  const pull = await readPull(api, repo, pr);
  if (pull.state !== "open") return "skipped";
  const headSha = check("commit", pull.head.sha);
  // The combined status holds the newest status of each context.
  const combined = (await api.get(
    `repos/${repo}/commits/${headSha}/status?per_page=100`,
  )) as { statuses: CommitStatus[] };
  const latest = combined.statuses.find(
    (status) => status.context === CLA_CONTEXT,
  );
  if (latest?.state !== "failure") return "skipped";
  const shared = await sharedHeadProblem(api, repo, pr, headSha);
  if (shared) {
    console.log(
      `::warning::no ${CLA_CONTEXT} status posted: ${shared.problem}`,
    );
    return "skipped";
  }
  const app = exemptApp(pull.user);
  if (app) {
    await postStatus(api, repo, headSha, "success", app, CLA_URL, CLA_CONTEXT);
    return "success";
  }
  return checkCla(api, repo, pr, headSha, pull);
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const repo = check("repo", requireEnv("REPO"));
    const pr = Number(check("number", requireEnv("PR")));
    const verdict = await recheckCla(createApi(defaultRun), repo, pr);
    console.log(`cla: ${verdict}`);
  });
}
