import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run as defaultRun, isEntryPoint, type Run } from "./exec.ts";
import { requireEnv, runMain } from "./gh-api.ts";
import { check, oneLine } from "./patterns.ts";

export const DEPTHS = [64, 128, 256, 512, 1024, 2048];
const FETCH_TIMEOUT_MS = 120_000;
const MARKER = /<!-- verified-at: ([0-9a-f]{40}) -->/;

export async function fetchHistory(
  run: Run,
  root: string,
  range: { base: string; head: string },
  markers: string[] = [],
  token?: string,
  readShallow: (path: string) => string = readShallowFile,
  depths: number[] = DEPTHS,
): Promise<void> {
  const base = check("commit", range.base, "base sha");
  const head = check("commit", range.head, "head sha");
  const git = (args: string[], timeout = 60_000) =>
    run("git", ["-C", root, ...args], { timeout });
  const header = token
    ? `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`
    : undefined;
  const secrets: string[] =
    token && header
      ? [
          header,
          Buffer.from(`x-access-token:${token}`).toString("base64"),
          token,
        ]
      : [];
  const scrub = (text: string): string =>
    oneLine(
      secrets.reduce((clean, secret) => clean.split(secret).join("***"), text),
      300,
    );
  const checkedOut = await git(["rev-parse", "HEAD"]);
  if (checkedOut.code !== 0) {
    throw new Error(`git rev-parse failed: ${oneLine(checkedOut.stderr, 300)}`);
  }
  const tips = [
    ...new Set([base, head, check("commit", checkedOut.stdout.trim())]),
  ];
  const missing = async (): Promise<string[]> => {
    const lost: string[] = [];
    const joined = await git(["merge-base", base, head]);
    if (joined.code !== 0) lost.push("the merge base");
    const sides = await git(["rev-list", "--left-right", `${base}...${head}`]);
    if (sides.code !== 0) {
      lost.push("the commits between the base sha and the head sha");
    } else {
      const shallow = await git(["rev-parse", "--git-path", "shallow"]);
      const boundary = new Set(
        shallow.code === 0
          ? readShallow(resolve(root, shallow.stdout.trim()))
              .split("\n")
              .filter((line) => line !== "")
          : [],
      );
      const cut = sides.stdout
        .split("\n")
        .map((line) => line.slice(1))
        .filter((sha) => boundary.has(sha));
      if (shallow.code !== 0 || cut.length > 0) {
        lost.push(
          "the parents of the commits between the base sha and the head sha",
        );
      }
    }
    for (const marker of markers) {
      const found = await git(["cat-file", "-e", `${marker}^{commit}`]);
      if (found.code !== 0) lost.push(`the commit ${marker.slice(0, 7)}`);
    }
    return lost;
  };
  let lost: string[] = [];
  for (const depth of depths) {
    const auth = header
      ? ["-c", `http.https://github.com/.extraheader=${header}`]
      : [];
    const fetched = await git(
      [...auth, "fetch", "--no-tags", `--depth=${depth}`, "origin", ...tips],
      FETCH_TIMEOUT_MS,
    );
    if (fetched.code !== 0) {
      throw new Error(`git fetch failed: ${scrub(fetched.stderr)}`);
    }
    lost = await missing();
    if (lost.length === 0) return;
  }
  throw new Error(
    `${lost.join(" and ")} not found within ${depths[depths.length - 1]} commits of the base sha, the head sha and the checked out commit`,
  );
}

function readShallowFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export function docMarkers(root: string): string[] {
  const dir = join(root, "docs");
  const found = readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => MARKER.exec(readFileSync(join(dir, name), "utf8"))?.[1]);
  return [...new Set(found.filter((sha): sha is string => sha !== undefined))];
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const root = process.cwd();
    await fetchHistory(
      defaultRun,
      root,
      { base: requireEnv("BASE_SHA"), head: requireEnv("HEAD_SHA") },
      process.argv[2] === "--doc-markers" ? docMarkers(root) : [],
      process.env.GH_TOKEN || undefined,
    );
  });
}
