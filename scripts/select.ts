import { isDeepStrictEqual } from "node:util";
import { isEntryPoint, run } from "./exec.ts";
import {
  createApi,
  type GhApi,
  isNotFound,
  readAt,
  requireEnv,
  runMain,
  setOutputs,
} from "./gh-api.ts";
import {
  CONNECTOR_ELEMENT,
  CONNECTOR_METADATA,
  type Kind,
  resolveNodeKind,
} from "./kind.ts";
import {
  flatPathOf,
  isKindFolder,
  KIND_FOLDERS,
  kindFolderProblem,
  type NodeLocation,
  nodeFoldersOf,
  nodeIdOf,
  oldNodeFolderProblem,
  parseNodeFolder,
  parseNodePath,
} from "./node-path.ts";
import {
  assetsProblem,
  check,
  oneLine,
  PATTERNS,
  REGISTRATION_FILE,
  SOURCE_LIMITS,
  sourceFileProblem,
} from "./patterns.ts";
import { parsePublisher, publisherPathOf } from "./publishers.ts";
import { pyprojectVersion } from "./pyproject.ts";
import {
  asSourceRegistration,
  type SourceRegistration,
  sourceLockProblems,
} from "./registration.ts";
import {
  UIPATH_PUBLISHER,
  validateRegistration,
} from "./validate-registration.ts";
import { compareVersions, isVersion, precedenceKey } from "./versions.ts";

const MAX_REGISTRATION_BYTES = 64 * 1024;

export interface ChangedFile {
  filename: string;
  status: string;
  previous_filename?: string;
}

export type Classification =
  | { kind: "none" }
  | { kind: "invalid"; reason: string }
  | { kind: "source"; node: string; folder: string }
  | { kind: "removal"; folders: string[] };

export type Selection =
  | { kind: "none"; pr: number; headSha: string }
  | { kind: "invalid"; pr: number; headSha: string; reason: string }
  | {
      kind: "source";
      pr: number;
      headSha: string;
      node: string;
      version: string;
    };

const SOURCE_STATUSES = ["added", "modified", "removed", "renamed"];
const MAX_CHANGED_FILES = SOURCE_LIMITS.files * 2;

const namesOf = (file: ChangedFile): string[] =>
  [file.filename, file.previous_filename].filter(
    (name): name is string => name !== undefined,
  );

function classifySource(
  files: ChangedFile[],
  folders: Set<string>,
): Classification {
  const invalid = (reason: string): Classification => ({
    kind: "invalid",
    reason,
  });
  const [folder] = folders;
  if (folders.size !== 1 || !folder) {
    return invalid(
      "A source pull request must change exactly one folder, nodes/<publisher>/<kind>/<name>/",
    );
  }
  if (files.length > MAX_CHANGED_FILES) {
    return invalid(
      `A source pull request changes ${MAX_CHANGED_FILES} files at most`,
    );
  }
  const node = parseNodeFolder(folder);
  if (!node) return invalid(`${oneLine(folder, 100)} is not a node folder`);
  const flat = flatPathOf(node);
  for (const file of files) {
    if (!SOURCE_STATUSES.includes(file.status)) {
      return invalid(
        `${oneLine(file.filename, 100)} has the change status "${oneLine(file.status, 20)}", which a source pull request cannot use`,
      );
    }
    if (file.status !== "removed" && file.filename.startsWith(`${folder}/`)) {
      const problem = sourceFileProblem(file.filename.slice(folder.length + 1));
      if (problem) return invalid(problem);
    }
    for (const name of namesOf(file)) {
      if (name.startsWith(`${folder}/`)) continue;
      if (name === flat) {
        if (name !== file.filename || file.status === "removed") continue;
        return invalid(
          `A node uses ${flat} or ${folder}/, never both. Remove or move ${flat} in the same pull request`,
        );
      }
      return invalid(
        `A source pull request touches only ${folder}/, found ${oneLine(name, 100)}`,
      );
    }
  }
  return { kind: "source", node: nodeIdOf(node), folder };
}

const PUBLISHER_README = /^nodes\/[^/]+\/README\.md$/;

const touchesNodes = (file: ChangedFile): boolean =>
  namesOf(file).some(
    (name) => name.startsWith("nodes/") && !PUBLISHER_README.test(name),
  );

const isFlatRemoval = (file: ChangedFile): boolean =>
  file.status === "removed" && PATTERNS.nodePath.test(file.filename);

export function classifyFiles(files: ChangedFile[]): Classification {
  if (!files.some(touchesNodes)) return { kind: "none" };
  // nodes/<publisher>/<name>/ held a node before the kind folders. A uip release
  // from that time still writes there, so the reason tells its author what to do.
  const old = oldNodeFolderProblem(files.flatMap(namesOf));
  if (old !== undefined) {
    return {
      kind: "invalid",
      reason: `${old}. Update uip and run uip extension submit again, which writes the node to its kind folder`,
    };
  }
  const folders = new Set(
    files.flatMap(namesOf).flatMap((name) => {
      const node = parseNodePath(name);
      return node ? [node.folder] : [];
    }),
  );
  // Every node file is deleted, so no node code is left to gate. Files outside
  // nodes/ are reviewed as in any pull request that changes no node.
  const deletesOnly = files
    .filter(touchesNodes)
    .every(
      (file) =>
        file.status === "removed" && parseNodePath(file.filename) !== undefined,
    );
  if (folders.size > 0 && deletesOnly) {
    return { kind: "removal", folders: [...folders].sort() };
  }
  if (folders.size > 0) return classifySource(files, folders);
  if (files.every((file) => !touchesNodes(file) || isFlatRemoval(file))) {
    return { kind: "none" };
  }
  return {
    kind: "invalid",
    reason:
      "A flat nodes/<publisher>/<name>.yaml registration is no longer gated. Use the uip extension submit command, which opens a pull request that changes nodes/<publisher>/<kind>/<name>/",
  };
}

interface PullRequest {
  number: number;
  state: string;
  draft?: boolean;
  user: { login: string; id: number };
  head: { sha: string; ref?: string; repo?: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
}

export interface SelectInput {
  repo: string;
  defaultBranch: string;
  baseSha: string;
  headSha: string;
  queueSha?: string;
  headRepo?: string;
  headBranch?: string;
  prNumber?: number;
}

export async function openPullRequests(
  api: GhApi,
  input: Pick<SelectInput, "repo" | "defaultBranch" | "headSha">,
): Promise<PullRequest[]> {
  // commits/{sha}/pulls does not return a pull request from a fork.
  const open = (await api.getAll(
    `repos/${input.repo}/pulls?state=open&base=${encodeURIComponent(input.defaultBranch)}&per_page=100`,
  )) as PullRequest[];
  // The list can shift between pages and repeat a pull request.
  const unique = [...new Map(open.map((pr) => [pr.number, pr])).values()];
  return unique.filter(
    (pr) =>
      pr.state === "open" &&
      pr.head.sha === input.headSha &&
      pr.base.repo.full_name === input.repo &&
      pr.base.ref === input.defaultBranch,
  );
}

async function findPullRequest(
  api: GhApi,
  input: SelectInput,
): Promise<PullRequest> {
  // Anyone can open a second pull request on the same head commit, so pick the one this run belongs to.
  const matches = (await openPullRequests(api, input)).filter((pr) =>
    input.prNumber !== undefined
      ? pr.number === input.prNumber
      : input.headRepo === undefined ||
        (pr.head.repo?.full_name === input.headRepo &&
          pr.head.ref === input.headBranch),
  );
  const [match] = matches;
  if (matches.length !== 1 || !match) {
    const filter =
      input.prNumber !== undefined
        ? ` and number #${input.prNumber}`
        : input.headRepo !== undefined
          ? ` from ${input.headRepo}:${input.headBranch}`
          : "";
    throw new Error(
      `expected one open pull request with head ${input.headSha}${filter}, found ${matches.length}`,
    );
  }
  return match;
}

interface QueueEntries {
  pageInfo?: { hasNextPage?: unknown };
  nodes?: {
    headCommit?: { oid?: unknown } | null;
    pullRequest?: { number?: unknown; headRefOid?: unknown } | null;
  }[];
}

export async function queuedHead(
  api: GhApi,
  input: Pick<SelectInput, "repo" | "defaultBranch">,
  queueSha: string,
): Promise<{ headSha: string; pr: number }> {
  const [owner, name] = check("repo", input.repo).split("/");
  check("commit", queueSha, "merge queue commit");
  const response = (await api.send("POST", "graphql", {
    query: `query { repository(owner: "${owner}", name: "${name}") { mergeQueue(branch: ${JSON.stringify(input.defaultBranch)}) { entries(first: 100) { pageInfo { hasNextPage } nodes { headCommit { oid } pullRequest { number headRefOid } } } } } }`,
  })) as {
    data?: { repository?: { mergeQueue?: { entries?: QueueEntries } | null } };
  };
  const entries = response.data?.repository?.mergeQueue?.entries;
  if (
    !Array.isArray(entries?.nodes) ||
    entries.pageInfo?.hasNextPage !== false
  ) {
    throw new Error("the merge queue could not be read in full");
  }
  const heads = entries.nodes
    .filter((entry) => entry?.headCommit?.oid === queueSha)
    .map((entry) => entry?.pullRequest);
  if (heads.length !== 1) {
    throw new Error(
      `expected one merge queue entry with head ${queueSha}, found ${heads.length}`,
    );
  }
  const pr = heads[0]?.number;
  if (typeof pr !== "number" || !Number.isInteger(pr) || pr < 1) {
    throw new Error("invalid pull request number in the merge queue entry");
  }
  return {
    headSha: check("commit", heads[0]?.headRefOid, "pull request head sha"),
    pr,
  };
}

export function errorLine(error: unknown): string {
  return oneLine(error instanceof Error ? error.message : String(error));
}

export interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  size?: number;
}

const REGULAR_MODES = ["100644", "100755"];
const MIB = 1024 * 1024;

export function treeProblems(entries: TreeEntry[]): string[] {
  const problems: string[] = [];
  const blobs = entries.filter((entry) => entry.type !== "tree");
  let total = 0;
  for (const entry of blobs) {
    const shown = JSON.stringify(oneLine(entry.path, 80));
    if (entry.type === "commit") problems.push(`${shown} is a submodule`);
    else if (entry.mode === "120000") problems.push(`${shown} is a symlink`);
    else if (!REGULAR_MODES.includes(entry.mode)) {
      problems.push(`${shown} is not a regular file`);
    }
    const problem = sourceFileProblem(entry.path);
    if (problem) problems.push(problem);
    const size = entry.size ?? Number.POSITIVE_INFINITY;
    total += size;
    if (size > SOURCE_LIMITS.fileBytes) {
      problems.push(
        `${shown} is larger than ${SOURCE_LIMITS.fileBytes / MIB} MiB`,
      );
    }
  }
  if (blobs.length > SOURCE_LIMITS.files) {
    problems.push(`the folder has more than ${SOURCE_LIMITS.files} files`);
  }
  if (total > SOURCE_LIMITS.totalBytes) {
    problems.push(
      `the folder is larger than ${SOURCE_LIMITS.totalBytes / MIB} MiB`,
    );
  }
  const assets = assetsProblem(blobs.map((entry) => entry.path));
  if (assets) problems.push(assets);
  const has = (path: string) => blobs.some((entry) => entry.path === path);
  if (!has(REGISTRATION_FILE)) {
    problems.push(`the folder has no ${REGISTRATION_FILE}`);
  }
  if (
    !has("package.json") &&
    !has("pyproject.toml") &&
    !has("app/element/element.json")
  ) {
    problems.push(
      "the folder has no package.json, pyproject.toml or app/element/element.json",
    );
  }
  return problems;
}

interface ListingEntry {
  name: string;
  type: string;
  sha: string;
}

async function listAt(
  api: GhApi,
  input: SelectInput,
  dir: string,
  ref = input.headSha,
): Promise<ListingEntry[] | undefined> {
  try {
    const listing = await api.get(
      `repos/${input.repo}/contents/${dir}?ref=${ref}`,
    );
    return Array.isArray(listing) ? (listing as ListingEntry[]) : undefined;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

const approvedTwin = (
  registration: { approved: { version: string }[] } | undefined,
  version: string,
): string | undefined =>
  registration?.approved.find(
    (entry) => precedenceKey(entry.version) === precedenceKey(version),
  )?.version;

const WRITE_PERMISSIONS = ["admin", "write"];

async function canWrite(
  api: GhApi,
  repo: string,
  login: string,
): Promise<boolean> {
  try {
    const data = (await api.get(
      `repos/${repo}/collaborators/${check("login", login)}/permission`,
    )) as { permission?: string };
    return WRITE_PERMISSIONS.includes(data.permission ?? "");
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

const lists = (
  registration: { maintainers?: { id: number }[] | undefined } | undefined,
  author: PullRequest["user"],
): boolean =>
  registration?.maintainers?.some(
    (maintainer) => maintainer.id === author.id,
  ) ?? false;

interface NodeSlot {
  name: string;
  folder: string;
  type: string;
  sha: string;
}

interface PublisherListing {
  slots: NodeSlot[];
  flats: string[];
}

async function listPublisher(
  api: GhApi,
  input: SelectInput,
  publisher: string,
  ref: string,
): Promise<PublisherListing | undefined> {
  const dir = `nodes/${publisher}`;
  const top = await listAt(api, input, dir, ref);
  if (top === undefined) return undefined;
  const slots: NodeSlot[] = [];
  for (const entry of top) {
    // An entry outside a kind folder is no node folder. It stays a slot so that
    // a second home of a node is seen and refused.
    if (!isKindFolder(entry.name)) {
      slots.push({ ...entry, folder: `${dir}/${entry.name}` });
      continue;
    }
    if (entry.type !== "dir") continue;
    const inside = await listAt(api, input, `${dir}/${entry.name}`, ref);
    if (inside === undefined) {
      throw new Error(`${dir}/${entry.name} is listed but cannot be read`);
    }
    for (const node of inside) {
      slots.push({ ...node, folder: `${dir}/${entry.name}/${node.name}` });
    }
  }
  return {
    slots,
    flats: top
      .filter((entry) => entry.type === "file" && entry.name.endsWith(".yaml"))
      .map((entry) => `${dir}/${entry.name}`),
  };
}

// Only a node folder holds a registration that can vouch for its maintainers.
const registrationPaths = (listing: PublisherListing): string[] => [
  ...listing.slots
    .filter(
      (slot) =>
        slot.type === "dir" && parseNodeFolder(slot.folder) !== undefined,
    )
    .map((slot) => `${slot.folder}/${REGISTRATION_FILE}`),
  ...listing.flats,
];

async function listsAuthorUnder(
  api: GhApi,
  input: SelectInput,
  author: PullRequest["user"],
  registrations: string[],
): Promise<boolean> {
  for (const path of registrations) {
    const text = await readAt(api, input.repo, path, input.baseSha);
    if (text && lists(asSourceRegistration(text), author)) return true;
  }
  return false;
}

function wrongKindFolder(
  node: NodeLocation,
  entries: TreeEntry[],
  declared: Kind | undefined,
): string | undefined {
  const paths = entries
    .filter((entry) => entry.type === "blob")
    .map((entry) => entry.path);
  try {
    return kindFolderProblem(node, resolveNodeKind(paths, declared).kind);
  } catch (error) {
    return errorLine(error);
  }
}

async function folderTree(
  api: GhApi,
  repo: string,
  sha: string,
): Promise<TreeEntry[] | undefined> {
  const tree = (await api.get(
    `repos/${repo}/git/trees/${check("commit", sha, "folder tree")}?recursive=1`,
  )) as { tree?: TreeEntry[]; truncated?: boolean };
  return Array.isArray(tree.tree) && tree.truncated === false
    ? tree.tree
    : undefined;
}

type NodeAtBase =
  | { kind: "registered"; current: SourceRegistration }
  | { kind: "new-publisher" }
  | { kind: "new-in-publisher"; registrations: string[] };

async function authorProblem(
  api: GhApi,
  input: SelectInput,
  author: PullRequest["user"],
  atBase: NodeAtBase,
  folder: string,
): Promise<string | undefined> {
  const [, publisher = ""] = folder.split("/");
  const login = oneLine(author.login, 40);
  if (publisher === UIPATH_PUBLISHER) {
    if (await canWrite(api, input.repo, author.login)) return undefined;
    return `${login} needs write access to this repository to add or change a node under nodes/${UIPATH_PUBLISHER}/`;
  }
  if (atBase.kind === "registered") {
    const { current } = atBase;
    if ((current.maintainers ?? []).length === 0) return undefined;
    if (lists(current, author)) return undefined;
    if (await canWrite(api, input.repo, author.login)) return undefined;
    return `${login} is not in maintainers of ${REGISTRATION_FILE} on ${input.defaultBranch}, so only a listed maintainer or a repository writer can change this node`;
  }
  if (atBase.kind === "new-publisher") return undefined;
  if (await listsAuthorUnder(api, input, author, atBase.registrations)) {
    return undefined;
  }
  if (await canWrite(api, input.repo, author.login)) return undefined;
  return `${login} is not in maintainers of an existing node under nodes/${publisher}/, so only a listed maintainer of that publisher or a repository writer can add a node there`;
}

type NodeChange = "source" | "status" | "removal";

type PublisherVerdict =
  | { kind: "no-file" }
  | { kind: "allowed" }
  | { kind: "refused"; reason: string };

// The file is read from the base commit, so a pull request cannot add its own author.
async function publisherVerdict(
  api: GhApi,
  input: SelectInput,
  author: PullRequest["user"],
  publisher: string,
  change: NodeChange,
): Promise<PublisherVerdict> {
  if (publisher === UIPATH_PUBLISHER) return { kind: "no-file" };
  const path = publisherPathOf(publisher);
  const text = await readAt(api, input.repo, path, input.baseSha);
  if (text === undefined) return { kind: "no-file" };
  const parsed = parsePublisher(text, publisher);
  const status =
    "problems" in parsed ? "broken" : parsed.publisher.verified.status;
  if (
    "publisher" in parsed &&
    status === "verified" &&
    parsed.publisher.members.some((member) => member.id === author.id)
  ) {
    return { kind: "allowed" };
  }
  if (
    (change !== "source" || status === "revoked") &&
    (await canWrite(api, input.repo, author.login))
  ) {
    return { kind: "allowed" };
  }
  const where = `${path} on ${input.defaultBranch}`;
  if ("problems" in parsed) {
    return {
      kind: "refused",
      reason: `${where} is invalid (${oneLine(parsed.problems[0] ?? "", 200)}), so nobody can submit a node under nodes/${publisher}/ until it is fixed`,
    };
  }
  return {
    kind: "refused",
    reason:
      status === "revoked"
        ? `UiPath revoked the publisher ${publisher} (${where}), so only a repository writer can change its nodes`
        : `${oneLine(author.login, 40)} is not in members of ${where}. ${publisher} is a verified publisher, so ask one of its members to submit, or ask UiPath to add you`,
  };
}

// A deleted node keeps its folder in the history of the default branch, and the
// last registration there names who may register the id again.
async function retiredProblem(
  api: GhApi,
  input: SelectInput,
  author: PullRequest["user"],
  node: string,
): Promise<string | undefined> {
  let latest: { folder: string; parent: string; at: number } | undefined;
  for (const folder of nodeFoldersOf(node)) {
    const commits = await api.get(
      `repos/${input.repo}/commits?sha=${input.baseSha}&path=${folder}&per_page=1`,
    );
    if (!Array.isArray(commits)) {
      throw new Error(`the history of ${folder} could not be read`);
    }
    const [last] = commits as {
      parents?: { sha?: unknown }[];
      commit?: { committer?: { date?: unknown } };
    }[];
    if (last === undefined) continue;
    const at = Date.parse(String(last.commit?.committer?.date));
    if (Number.isNaN(at)) {
      throw new Error(`the date of the last commit of ${folder} is unreadable`);
    }
    if (latest !== undefined && at <= latest.at) continue;
    const parent = check("commit", last.parents?.[0]?.sha, "parent commit");
    latest = { folder, parent, at };
  }
  if (latest === undefined) return undefined;
  const text = await readAt(
    api,
    input.repo,
    `${latest.folder}/${REGISTRATION_FILE}`,
    latest.parent,
  );
  if (text && lists(asSourceRegistration(text), author)) return undefined;
  if (await canWrite(api, input.repo, author.login)) return undefined;
  return `${oneLine(author.login, 40)} is not in maintainers of the last ${REGISTRATION_FILE} of ${node}, which was deleted from ${input.defaultBranch}, so only one of them or a repository writer can register it again`;
}

const CONNECTOR_ID_PART = /^[a-z0-9]+$/;
const MAX_CONNECTOR_ID_PARTS = 70;

export function connectorIdProblem(
  publisher: string,
  name: string,
): string | undefined {
  if (!CONNECTOR_ID_PART.test(publisher) || !CONNECTOR_ID_PART.test(name)) {
    return `A connector node id holds lowercase letters and digits only, so ${oneLine(`${publisher}/${name}`, 80)} cannot be a connector`;
  }
  if (publisher.length + name.length > MAX_CONNECTOR_ID_PARTS) {
    return `A connector node id holds at most ${MAX_CONNECTOR_ID_PARTS} characters without its slash`;
  }
  return undefined;
}

export function connectorVersionProblem(
  version: string,
  current: SourceRegistration | undefined,
): string | undefined {
  if (!current || current.approved.some((entry) => entry.version === version)) {
    return undefined;
  }
  const approved = current.approved.map((entry) => entry.version);
  const unreadable = [version, ...approved].find((item) => !isVersion(item));
  if (unreadable !== undefined) {
    return `Version ${oneLine(unreadable, 80)} holds a number too large to compare, so the connector version ${oneLine(version, 80)} cannot be checked against the approved ones`;
  }
  const notLower = approved.filter(
    (earlier) => compareVersions(version, earlier) <= 0,
  );
  return notLower.length === 0
    ? undefined
    : `Version ${version} must be higher than every approved version of a connector, and ${notLower.slice(0, 5).join(", ")} is not lower`;
}

async function confirmNewNode(
  api: GhApi,
  input: SelectInput,
  node: NodeLocation,
  listing: PublisherListing | undefined,
): Promise<Exclude<NodeAtBase, { kind: "registered" }>> {
  const { publisher, name } = node;
  if (listing === undefined) {
    const publishers = await listAt(api, input, "nodes", input.baseSha);
    if (publishers === undefined) {
      throw new Error(
        `nodes/ cannot be listed at the base commit, so ${publisher}/${name} cannot be called new`,
      );
    }
    if (publishers.some((entry) => entry.name === publisher)) {
      throw new Error(
        `nodes/${publisher} is listed at the base commit but cannot be read, so ${publisher}/${name} cannot be called new`,
      );
    }
    return { kind: "new-publisher" };
  }
  if (
    listing.slots.some((slot) => slot.name === name) ||
    listing.flats.includes(flatPathOf(node))
  ) {
    throw new Error(
      `${publisher}/${name} is listed at the base commit but its registration could not be read, so it cannot be called new`,
    );
  }
  return {
    kind: "new-in-publisher",
    registrations: registrationPaths(listing),
  };
}

type ApprovedEntry = SourceRegistration["approved"][number];

const withoutStatus = ({
  status: _status,
  status_reason: _reason,
  status_date: _date,
  ...kept
}: ApprovedEntry) => kept;

function onlyMovesStatus(
  head: SourceRegistration,
  base: SourceRegistration,
): boolean {
  const { approved: now, ...headRest } = head;
  const { approved: was, ...baseRest } = base;
  if (now.length !== was.length || !isDeepStrictEqual(headRest, baseRest)) {
    return false;
  }
  let moved = false;
  for (const [index, entry] of now.entries()) {
    const earlier = was[index] as ApprovedEntry;
    if (entry.status === earlier.status) {
      if (!isDeepStrictEqual(entry, earlier)) return false;
      continue;
    }
    moved = true;
    if (!isDeepStrictEqual(withoutStatus(entry), withoutStatus(earlier))) {
      return false;
    }
  }
  return moved;
}

const alreadyApproved = (version: string, twin: string): string =>
  twin === version
    ? `Version ${version} is already approved`
    : `Version ${version} is already approved as ${twin}, which differs only in case or build metadata`;

async function selectSource(
  api: GhApi,
  input: SelectInput,
  base: { pr: number; headSha: string },
  author: PullRequest["user"],
  files: ChangedFile[],
  folder: string,
): Promise<Selection> {
  const invalid = (reason: string): Selection => ({
    kind: "invalid",
    ...base,
    reason,
  });
  const located = parseNodeFolder(folder);
  if (!located) return invalid(`${oneLine(folder, 100)} is not a node folder`);
  const { publisher, name } = located;
  const node = nodeIdOf(located);
  const flat = flatPathOf(located);
  const atHead = await listPublisher(api, input, publisher, input.headSha);
  if (atHead?.flats.includes(flat)) {
    return invalid(
      `A node uses ${flat} or ${folder}/, never both at the head commit`,
    );
  }
  const homes = atHead?.slots.filter((slot) => slot.name === name) ?? [];
  const dir = homes.find((slot) => slot.folder === folder);
  if (dir?.type !== "dir") {
    return invalid(
      `${folder}/ is missing at the head commit or is not a folder`,
    );
  }
  const twin = homes.find((slot) => slot !== dir);
  if (twin) {
    return invalid(
      `${node} is at ${folder}/ and at ${twin.folder} at the head commit, and a node has one folder`,
    );
  }
  if (input.queueSha !== undefined) {
    const queued = await listPublisher(api, input, publisher, input.queueSha);
    const [home, ...others] =
      queued?.slots.filter((slot) => slot.name === name) ?? [];
    if (others.length > 0 || queued?.flats.includes(flat)) {
      return invalid(
        `${node} has more than one folder on the merge queue commit, and a node has one. Update the branch and queue the pull request again`,
      );
    }
    if (
      home?.folder !== folder ||
      home.type !== "dir" ||
      home.sha !== dir.sha
    ) {
      return invalid(
        `${folder}/ on the merge queue commit differs from the head commit of the pull request. Update the branch and queue the pull request again`,
      );
    }
  }
  const entries = await folderTree(api, input.repo, dir.sha);
  if (!entries) {
    return invalid(`The tree of ${folder}/ could not be read in full`);
  }
  const problems = treeProblems(entries);
  const [first] = problems;
  if (first) {
    return invalid(
      problems.length > 1
        ? `${first} (and ${problems.length - 1} more)`
        : first,
    );
  }

  const sizes = new Map(entries.map((entry) => [entry.path, entry.size ?? 0]));
  const readSmall = async (file: string) =>
    (sizes.get(file) ?? 0) > MAX_REGISTRATION_BYTES
      ? null
      : readAt(api, input.repo, `${folder}/${file}`, input.headSha);
  const text = await readSmall(REGISTRATION_FILE);
  if (text === undefined || text === null) {
    return invalid(`${REGISTRATION_FILE} is missing or larger than 64 KiB`);
  }
  const schemaProblems = validateRegistration(text, "folder");
  if (schemaProblems.length > 0) {
    return invalid(`${REGISTRATION_FILE} is invalid: ${schemaProblems[0]}`);
  }
  const head = asSourceRegistration(text);
  if (head.id !== node) {
    return invalid(`The registration id "${head.id}" differs from its folder`);
  }
  const wrongKind = wrongKindFolder(located, entries, head.kind);
  if (wrongKind) return invalid(wrongKind);
  if (
    located.kindFolder !== KIND_FOLDERS.function &&
    head.approved.some((entry) => entry.surface_hash !== undefined)
  ) {
    return invalid("Only a function can record surface_hash");
  }

  const connector = sizes.has(CONNECTOR_ELEMENT) && !sizes.has("package.json");
  if (connector) {
    const problem = connectorIdProblem(publisher, name);
    if (problem) return invalid(problem);
  }
  const manifest = connector
    ? CONNECTOR_METADATA
    : entries.some((entry) => entry.path === "package.json")
      ? "package.json"
      : "pyproject.toml";
  const versionField = connector ? "latestVersion" : "version";
  const manifestText = await readSmall(manifest);
  if (manifestText === undefined || manifestText === null) {
    return invalid(`${manifest} is missing or larger than 64 KiB`);
  }
  let version: unknown;
  if (manifest === "pyproject.toml") {
    version = pyprojectVersion(manifestText);
  } else {
    try {
      version = (JSON.parse(manifestText) as Record<string, unknown>)[
        versionField
      ];
    } catch {
      return invalid(`${manifest} is not valid JSON`);
    }
  }
  if (manifest === "pyproject.toml" && version === undefined) {
    return invalid(
      `pyproject.toml needs valid TOML with a [project] table that holds a version = "x.y.z" string`,
    );
  }
  if (
    typeof version !== "string" ||
    !PATTERNS.version.test(version) ||
    (manifest === "pyproject.toml" && !/^\d+\.\d+\.\d+$/.test(version))
  ) {
    return invalid(`${manifest} needs a semver ${versionField}`);
  }
  if (!isVersion(version))
    return invalid(`version "${version}" is out of range`);
  if (!head.approved.some((entry) => entry.version === version)) {
    return invalid(
      `${REGISTRATION_FILE} has no approved entry for version ${version}, the version in ${manifest}`,
    );
  }

  const folderBase = await readAt(
    api,
    input.repo,
    `${folder}/${REGISTRATION_FILE}`,
    input.baseSha,
  );
  const baseListing = await listPublisher(api, input, publisher, input.baseSha);
  const elsewhere = baseListing?.slots.find(
    (slot) => slot.name === name && slot.folder !== folder,
  );
  if (elsewhere) {
    return invalid(
      `${node} is at ${elsewhere.folder} on ${input.defaultBranch}. Change it there, because a pull request cannot give a node a second folder`,
    );
  }
  const baseText =
    folderBase ?? (await readAt(api, input.repo, flat, input.baseSha));
  const atBase: NodeAtBase =
    baseText === undefined
      ? await confirmNewNode(api, input, located, baseListing)
      : { kind: "registered", current: asSourceRegistration(baseText) };
  const current = atBase.kind === "registered" ? atBase.current : undefined;
  if (current === undefined && (head.maintainers ?? []).length === 0) {
    return invalid(
      `A first registration needs a maintainers list in ${REGISTRATION_FILE}. List the people who may submit versions, each with a lowercase GitHub login and the numeric user id`,
    );
  }
  const registrationOnly = files.every(
    (file) =>
      file.filename === `${folder}/${REGISTRATION_FILE}` &&
      file.status === "modified",
  );
  const statusOnly =
    registrationOnly &&
    folderBase !== undefined &&
    current !== undefined &&
    onlyMovesStatus(head, current);
  const verdict = await publisherVerdict(
    api,
    input,
    author,
    publisher,
    statusOnly ? "status" : "source",
  );
  if (verdict.kind === "refused") return invalid(verdict.reason);
  if (verdict.kind === "no-file") {
    if (current === undefined) {
      const retired = await retiredProblem(api, input, author, node);
      if (retired) return invalid(retired);
    }
    const notAuthorized = await authorProblem(
      api,
      input,
      author,
      atBase,
      folder,
    );
    if (notAuthorized) return invalid(notAuthorized);
  }
  const sourceChanged = files.some((file) =>
    namesOf(file).some(
      (changed) =>
        changed.startsWith(`${folder}/`) &&
        changed !== `${folder}/${REGISTRATION_FILE}`,
    ),
  );
  // Every entry the pull request adds is held to the rule, not only the one the metadata names.
  const goesDown = connector
    ? [version, ...head.approved.map((entry) => entry.version)]
        .map((added) => connectorVersionProblem(added, current))
        .find((problem) => problem !== undefined)
    : undefined;
  if (goesDown) return invalid(goesDown);
  const approved = sourceChanged ? approvedTwin(current, version) : undefined;
  if (approved !== undefined) {
    return invalid(
      `${alreadyApproved(version, approved)}. Change the ${versionField} in ${manifest} to change the source`,
    );
  }
  const locked = sourceLockProblems(
    head,
    current,
    folderBase === undefined ? "flat" : "folder",
  );
  if (locked.length > 0) return invalid(locked.join("; "));
  const added = head.approved
    .slice(current?.approved.length ?? 0)
    .map((entry) => entry.version);
  if (added.some((entry) => entry !== version)) {
    return invalid(
      `A pull request adds one approved entry, for version ${version} in ${manifest}, and this one adds ${oneLine(added.join(", "), 100)}`,
    );
  }
  // sourceLockProblems has already refused any move back toward listed.
  if (statusOnly) return { kind: "none", ...base };
  return { kind: "source", ...base, node, version };
}

/**
 * A pull request that deletes whole node folders. The node's released packages
 * stay, so the only checks are that every version is yanked and that the author
 * may change each node. Nothing is packed or gated. A node with a blocked version
 * keeps its folder: the registration can be the only record of that block until
 * the index build publishes it.
 */
async function selectRemoval(
  api: GhApi,
  input: SelectInput,
  base: { pr: number; headSha: string },
  author: PullRequest["user"],
  files: ChangedFile[],
  folders: string[],
): Promise<Selection> {
  const invalid = (reason: string): Selection => ({
    kind: "invalid",
    ...base,
    reason,
  });
  const kept: string[] = [];
  for (const folder of folders) {
    if ((await listAt(api, input, folder)) !== undefined) kept.push(folder);
  }
  const [only] = folders;
  if (kept.length > 0 && folders.length === 1 && only) {
    // Files were deleted and the folder stays, which is a change to that node.
    const source = classifySource(files, new Set(folders));
    return source.kind === "invalid"
      ? invalid(source.reason)
      : selectSource(api, input, base, author, files, only);
  }
  if (kept.length > 0) {
    return invalid(
      `A pull request that deletes nodes deletes each whole folder, and ${oneLine(kept.join(", "), 200)} still exists`,
    );
  }
  for (const folder of folders) {
    const text = await readAt(
      api,
      input.repo,
      `${folder}/${REGISTRATION_FILE}`,
      input.baseSha,
    );
    if (text === undefined) {
      return invalid(
        `${folder}/ has no ${REGISTRATION_FILE} on ${input.defaultBranch}, so its versions cannot be checked`,
      );
    }
    const current = asSourceRegistration(text);
    const versions = (status: string) =>
      oneLine(
        current.approved
          .filter((entry) => entry.status === status)
          .map((entry) => entry.version)
          .join(", "),
        100,
      );
    const listed = versions("listed");
    if (listed) {
      return invalid(
        `${folder}/ still lists version ${listed}. Yank every version in an earlier pull request, then delete the node`,
      );
    }
    const blocked = versions("blocked");
    if (blocked) {
      return invalid(
        `${folder}/ holds the block of version ${blocked} in its ${REGISTRATION_FILE}, so the folder stays`,
      );
    }
    const [, publisher = ""] = folder.split("/");
    const verdict = await publisherVerdict(
      api,
      input,
      author,
      publisher,
      "removal",
    );
    if (verdict.kind === "refused") return invalid(verdict.reason);
    if (verdict.kind === "allowed") continue;
    const notAuthorized = await authorProblem(
      api,
      input,
      author,
      { kind: "registered", current },
      folder,
    );
    if (notAuthorized) return invalid(notAuthorized);
  }
  return { kind: "none", ...base };
}

const MAX_PULL_REQUEST_FILES = 1000;

async function changedFileCount(
  api: GhApi,
  input: SelectInput,
  pr: number,
): Promise<number | string> {
  const {
    changed_files: changed,
    head,
    base,
  } = (await api.get(`repos/${input.repo}/pulls/${pr}`)) as {
    changed_files?: unknown;
    head?: { sha?: unknown };
    base?: { ref?: unknown };
  };
  if (head?.sha !== input.headSha) {
    return `The head of the pull request moved to ${oneLine(String(head?.sha), 40)} while select ran`;
  }
  if (base?.ref !== input.defaultBranch) {
    return `The base of the pull request moved to ${oneLine(String(base?.ref), 100)} while select ran`;
  }
  if (typeof changed !== "number" || !Number.isInteger(changed)) {
    return `The pull request reports no count of changed files (found ${oneLine(String(changed), 20)})`;
  }
  return changed > MAX_PULL_REQUEST_FILES
    ? `A pull request changes ${MAX_PULL_REQUEST_FILES} files at most, and this one changes ${changed}`
    : changed;
}

export async function selectPullRequest(
  api: GhApi,
  input: SelectInput,
): Promise<Selection> {
  check("repo", input.repo);
  check("commit", input.headSha, "head sha");
  check("commit", input.baseSha, "base sha");
  const pr = await findPullRequest(api, input);
  const base = { pr: pr.number, headSha: input.headSha };
  const changed = await changedFileCount(api, input, pr.number);
  if (typeof changed === "string") {
    return { kind: "invalid", ...base, reason: changed };
  }
  const files = (await api.getAll(
    `repos/${input.repo}/pulls/${pr.number}/files?per_page=100`,
  )) as ChangedFile[];
  const recheck = await changedFileCount(api, input, pr.number);
  if (typeof recheck === "string") {
    return { kind: "invalid", ...base, reason: recheck };
  }
  if (recheck !== changed) {
    return {
      kind: "invalid",
      ...base,
      reason: `The count of changed files moved from ${changed} to ${recheck} while select ran`,
    };
  }
  if (files.length !== changed) {
    return {
      kind: "invalid",
      ...base,
      reason: `The file list of the pull request is incomplete (listed ${files.length}, changed ${changed})`,
    };
  }
  const classified = classifyFiles(files);
  if (classified.kind === "none") return { kind: "none", ...base };
  if (classified.kind === "invalid") {
    return { kind: "invalid", ...base, reason: classified.reason };
  }
  if (classified.kind === "removal") {
    return selectRemoval(api, input, base, pr.user, files, classified.folders);
  }
  return selectSource(api, input, base, pr.user, files, classified.folder);
}

export async function selectEvent(
  api: GhApi,
  event: string,
  input: Omit<SelectInput, "queueSha" | "prNumber">,
): Promise<Selection> {
  if (event === "pull_request") return selectPullRequest(api, input);
  if (event !== "merge_group") {
    throw new Error(`select does not handle the event ${oneLine(event, 40)}`);
  }
  const { headSha, pr } = await queuedHead(api, input, input.headSha);
  return selectPullRequest(api, {
    ...input,
    headSha,
    queueSha: input.headSha,
    prNumber: pr,
  });
}

export function outputsOf(selection: Selection): Record<string, string> {
  const outputs: Record<string, string> = {
    kind: selection.kind,
    pr: String(selection.pr),
    head_sha: selection.headSha,
  };
  if (selection.kind === "invalid") outputs.reason = selection.reason;
  if (selection.kind === "source") {
    Object.assign(outputs, {
      node: selection.node,
      version: selection.version,
    });
  }
  return Object.fromEntries(
    Object.entries(outputs).map(([key, value]) => [key, oneLine(value, 400)]),
  );
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const selection = await selectEvent(createApi(run), requireEnv("EVENT"), {
      repo: requireEnv("REPO"),
      defaultBranch: requireEnv("DEFAULT_BRANCH"),
      baseSha: requireEnv("BASE_SHA"),
      headSha: requireEnv("HEAD_SHA"),
      headRepo: requireEnv("HEAD_REPO"),
      headBranch: requireEnv("HEAD_BRANCH"),
    }).catch((error: unknown) => {
      throw new Error(`select failed: ${errorLine(error)}`);
    });
    setOutputs(outputsOf(selection));
  });
}
