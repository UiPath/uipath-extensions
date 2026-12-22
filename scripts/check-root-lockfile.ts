import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntryPoint } from "./exec.ts";
import { runMain } from "./gh-api.ts";
import {
  checkLockfileSha512,
  checkLockfileTarballs,
  checkLockfileUrls,
} from "./lockfile.ts";
import { oneLine } from "./patterns.ts";

export function rootLockfileProblems(root: string): string[] {
  const problems: string[] = [];
  if (existsSync(join(root, "npm-shrinkwrap.json"))) {
    problems.push(
      "npm-shrinkwrap.json is not allowed, npm would install from it and not from package-lock.json",
    );
  }
  if (existsSync(join(root, ".npmrc"))) {
    problems.push(
      ".npmrc is not allowed, npm would read registry settings from it and not the URLs in package-lock.json",
    );
  }
  let lockfile: unknown;
  try {
    lockfile = JSON.parse(
      readFileSync(join(root, "package-lock.json"), "utf8"),
    );
  } catch {
    return [...problems, "package-lock.json is missing or not valid JSON"];
  }
  return [
    ...problems,
    ...checkLockfileUrls(lockfile),
    ...checkLockfileTarballs(lockfile),
    ...checkLockfileSha512(lockfile),
  ].map((problem) => oneLine(problem, 400));
}

export const LOCKFILE_DIRS = [".", "scripts/commit-tooling", "starter"];

export function lockfileProblems(root: string): string[] {
  return LOCKFILE_DIRS.flatMap((dir) => {
    const problems = rootLockfileProblems(join(root, dir));
    return dir === "." ? problems : problems.map((p) => `${dir}: ${p}`);
  });
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const problems = lockfileProblems(process.cwd());
    if (problems.length > 0) throw new Error(problems.join("\n"));
    console.log(
      `the lockfiles in ${LOCKFILE_DIRS.join(" and ")} take every package from npmjs`,
    );
  });
}
