import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_LISTING,
  ARTIFACT_NUPKG,
  compareNames,
  NUPKG_MAX_BYTES,
  type SourceFile,
} from "./pack-node.ts";
import { oneLine, SOURCE_LIMITS } from "./patterns.ts";

const LISTING_MAX_BYTES = 1024 * 1024;
const LISTING_LINE = /^([0-9a-f]{64}) {2}(0|[1-9][0-9]{0,14}) {2}([^\n]+)$/;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export interface PackedNupkg {
  path: string;
  size: number;
  sha256: string;
}

export type Failure = { ok: false; problems: string[] };
export type FilesResult = { ok: true; files: SourceFile[] } | Failure;
export type ArtifactResult =
  | { ok: true; nupkg: PackedNupkg; files: SourceFile[]; optional: string[] }
  | Failure;

export const fail = (problems: string[]): Failure => ({ ok: false, problems });
export const shown = (text: string): string =>
  JSON.stringify(oneLine(text, 80));

function comparePaths(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = compareNames(left[i] as string, right[i] as string);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

function pathProblem(path: string): string | undefined {
  if (CONTROL.test(path) || path.includes("\\")) {
    return `${shown(path)} has a control or backslash character`;
  }
  if (
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return `${shown(path)} is not a path inside the node folder`;
  }
  return undefined;
}

export function parseListing(text: string): FilesResult {
  const problems: string[] = [];
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  if (text === "") return fail([`${ARTIFACT_LISTING} is empty`]);
  const endsWithNewline = text.endsWith("\n");
  if (!endsWithNewline) {
    problems.push(`${ARTIFACT_LISTING} does not end with a newline`);
  }
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split("\n");
  if (lines.length > SOURCE_LIMITS.files) {
    return fail([
      `${ARTIFACT_LISTING} lists more than ${SOURCE_LIMITS.files} files`,
    ]);
  }
  lines.forEach((line, index) => {
    const found = LISTING_LINE.exec(line);
    if (!found) {
      problems.push(
        `${ARTIFACT_LISTING} line ${index + 1} is not "<sha256>  <size>  <path>"`,
      );
      return;
    }
    const [, sha256 = "", digits = "", path = ""] = found;
    const size = Number(digits);
    const bad = pathProblem(path);
    if (bad) problems.push(`${ARTIFACT_LISTING} line ${index + 1}: ${bad}`);
    if (seen.has(path)) {
      problems.push(`${ARTIFACT_LISTING} lists ${shown(path)} twice`);
    }
    seen.add(path);
    const before = files.at(-1);
    if (before && comparePaths(before.path, path) > 0) {
      problems.push(
        `${ARTIFACT_LISTING} is not sorted by path at line ${index + 1}, ${shown(path)}`,
      );
    }
    files.push({ path, size, sha256 });
  });
  return problems.length > 0 ? fail(problems) : { ok: true, files };
}

const kindOf = (info: Stats): string =>
  info.isSymbolicLink() ? "a symlink" : "not a regular file";

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function readPackArtifact(
  dir: string,
  options: { optional?: string[] } = {},
): Promise<ArtifactResult> {
  const root = await lstat(dir).catch(() => undefined);
  if (!root?.isDirectory()) {
    return fail(["the artifact folder is missing or is not a plain folder"]);
  }
  const problems: string[] = [];
  const names = await readdir(dir);
  const packageName =
    names.includes(ARTIFACT_CONNECTOR) && !names.includes(ARTIFACT_NUPKG)
      ? ARTIFACT_CONNECTOR
      : ARTIFACT_NUPKG;
  const expected = [packageName, ARTIFACT_LISTING];
  const optional = options.optional ?? [];
  for (const name of names) {
    if (!expected.includes(name) && !optional.includes(name)) {
      problems.push(`${shown(name)} is not part of the artifact`);
    }
  }
  const present = optional.filter((name) => names.includes(name));
  const stats = new Map<string, Stats>();
  for (const name of [...expected, ...present]) {
    const info = await lstat(join(dir, name)).catch(() => undefined);
    if (!info) problems.push(`${name} is missing`);
    else if (!info.isFile()) problems.push(`${name} is ${kindOf(info)}`);
    else stats.set(name, info);
  }
  const nupkgInfo = stats.get(packageName);
  if (nupkgInfo && (nupkgInfo.size === 0 || nupkgInfo.size > NUPKG_MAX_BYTES)) {
    problems.push(
      `${packageName} is ${nupkgInfo.size} bytes, empty or over ${NUPKG_MAX_BYTES}`,
    );
  }
  const listingInfo = stats.get(ARTIFACT_LISTING);
  let files: SourceFile[] = [];
  if (listingInfo && listingInfo.size > LISTING_MAX_BYTES) {
    problems.push(
      `${ARTIFACT_LISTING} is larger than ${LISTING_MAX_BYTES} bytes`,
    );
  } else if (listingInfo) {
    const parsed = parseListing(
      await readFile(join(dir, ARTIFACT_LISTING), "utf8"),
    );
    if (parsed.ok) files = parsed.files;
    else problems.push(...parsed.problems);
  }
  const nupkgPath = join(dir, packageName);
  if (problems.length > 0 || !nupkgInfo) return fail(problems);
  return {
    ok: true,
    nupkg: {
      path: nupkgPath,
      size: nupkgInfo.size,
      sha256: await sha256Of(nupkgPath),
    },
    files,
    optional: present,
  };
}
