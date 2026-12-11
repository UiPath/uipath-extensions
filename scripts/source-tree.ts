import { createHash } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { GhApi } from "./gh-api.ts";
import { KIND_FOLDER_NAMES } from "./node-path.ts";
import {
  type Failure,
  type FilesResult,
  fail,
  shown,
} from "./pack-artifact.ts";
import type { SourceFile } from "./pack-node.ts";
import { check, PATTERNS } from "./patterns.ts";
import { type TreeEntry, treeProblems } from "./select.ts";

export interface SourceRef {
  repo: string;
  headSha: string;
  node: string;
}

type BlobEntry = TreeEntry & { sha?: string };

const gitBlobSha1 = (bytes: Buffer): string =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

async function readTree(
  api: GhApi,
  repo: string,
  sha: string,
  recursive: boolean,
): Promise<BlobEntry[] | undefined> {
  const tree = (await api.get(
    `repos/${repo}/git/trees/${sha}${recursive ? "?recursive=1" : ""}`,
  )) as { tree?: BlobEntry[]; truncated?: boolean };
  return Array.isArray(tree.tree) && tree.truncated === false
    ? tree.tree
    : undefined;
}

async function folderEntries(
  api: GhApi,
  ref: SourceRef,
): Promise<{ ok: true; entries: BlobEntry[] } | Failure> {
  const [publisher = "", name = ""] = ref.node.split("/");
  const shown = `the folder of ${ref.node}`;
  const unreadable = fail([
    `the tree above ${shown} could not be read in full`,
  ]);
  const subtree = (entries: BlobEntry[], part: string): string | undefined => {
    const next = entries.find((entry) => entry.path === part);
    return next?.type === "tree" && PATTERNS.commit.test(next.sha ?? "")
      ? next.sha
      : undefined;
  };
  let entries = await readTree(api, ref.repo, ref.headSha, false);
  for (const part of ["nodes", publisher]) {
    if (!entries) return unreadable;
    const sha = subtree(entries, part);
    entries =
      sha === undefined ? [] : await readTree(api, ref.repo, sha, false);
  }
  if (!entries) return unreadable;
  const found: string[] = [];
  for (const kind of KIND_FOLDER_NAMES) {
    const sha = subtree(entries, kind);
    if (sha === undefined) continue;
    const inside = await readTree(api, ref.repo, sha, false);
    if (!inside) return unreadable;
    const node = subtree(inside, name);
    if (node !== undefined) found.push(node);
  }
  const [sha] = found;
  if (sha === undefined) {
    return fail([`${shown} is missing at the head commit or is not a folder`]);
  }
  if (found.length > 1) {
    return fail([`${ref.node} has more than one folder at the head commit`]);
  }
  const files = await readTree(api, ref.repo, sha, true);
  if (!files) return fail([`the tree of ${shown} could not be read in full`]);
  return { ok: true, entries: files };
}

export async function materializeSource(
  api: GhApi,
  ref: SourceRef,
  dir: string,
): Promise<FilesResult> {
  check("repo", ref.repo);
  check("commit", ref.headSha, "head sha");
  check("node", ref.node);
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).length > 0) {
    throw new Error("the source work folder is not empty");
  }
  const found = await folderEntries(api, ref);
  if (!found.ok) return found;
  const problems = treeProblems(found.entries);
  const blobs = found.entries.filter((entry) => entry.type === "blob");
  for (const entry of blobs) {
    if (!PATTERNS.commit.test(entry.sha ?? "")) {
      problems.push(`${shown(entry.path)} has no blob sha`);
    }
  }
  if (problems.length > 0) return fail(problems);

  const verified: { path: string; bytes: Buffer }[] = [];
  for (const entry of blobs) {
    const blob = (await api.get(
      `repos/${ref.repo}/git/blobs/${entry.sha}`,
    )) as { content?: string; encoding?: string };
    if (blob.encoding !== "base64" || typeof blob.content !== "string") {
      problems.push(`${shown(entry.path)} came back without base64 content`);
      continue;
    }
    const bytes = Buffer.from(blob.content, "base64");
    if (gitBlobSha1(bytes) !== entry.sha) {
      problems.push(`${shown(entry.path)} does not match its git blob sha`);
      continue;
    }
    verified.push({ path: entry.path, bytes });
  }
  if (problems.length > 0) return fail(problems);

  const files: SourceFile[] = [];
  for (const { path, bytes } of verified) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: "wx" });
    files.push({
      path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return { ok: true, files };
}

export function compareHashes(
  source: SourceFile[],
  listed: SourceFile[],
): string[] {
  const inListing = new Map(listed.map((file) => [file.path, file]));
  return source
    .filter((file) => {
      const other = inListing.get(file.path);
      return (
        other !== undefined &&
        other.size === file.size &&
        other.sha256 !== file.sha256
      );
    })
    .map(
      (file) =>
        `${shown(file.path)} has another sha-256 in the pack listing than in the source`,
    );
}

export function compareListing(
  source: SourceFile[],
  listed: SourceFile[],
): string[] {
  const inSource = new Map(source.map((file) => [file.path, file]));
  const inListing = new Map(listed.map((file) => [file.path, file]));
  const added = listed.filter((file) => !inSource.has(file.path));
  const missing = source.filter((file) => !inListing.has(file.path));
  const wrongSize = source.filter((file) => {
    const other = inListing.get(file.path);
    return other !== undefined && other.size !== file.size;
  });
  return [
    ...added.map(
      (file) =>
        `the pack listing adds ${shown(file.path)}, which the source does not have`,
    ),
    ...missing.map(
      (file) =>
        `the pack listing misses ${shown(file.path)}, which the source has`,
    ),
    ...wrongSize.map(
      (file) =>
        `${shown(file.path)} is ${file.size} bytes in the source and ${inListing.get(file.path)?.size} in the pack listing`,
    ),
  ];
}
