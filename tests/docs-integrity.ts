import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ReadFile = (path: string) => string | undefined;

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SHA = /^[0-9a-f]{40}$/;
const MARKER = /<!-- verified-at: (\S+) -->/;
const LINK = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
const LINE_CITATION =
  /(?:([\w.\-/]+\.(?:ts|yml|yaml|md|json|mjs))|(?<=`)):(\d+)(?:-(\d+))?/g;
const SYMBOL_CITATION =
  /([\w.\-/]+\.(?:ts|yml|yaml|md|json|mjs))::([A-Za-z_$][\w$]*|"[^"\n]+")/g;
const BARE_URL = /https?:\/\/[^\s)`]+/g;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|#)/i;

export interface Git {
  hasHistory(sha?: string): boolean;
  isAncestor(sha: string): boolean;
  changedSince(sha: string, path: string): boolean;
}

export const GIT_TIMEOUT_MS = 10_000;

export function repoGit(
  cwd: string = ROOT,
  timeoutMs: number = GIT_TIMEOUT_MS,
): Git {
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    if (
      (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
    )
      throw new Error(`git ${args[0]} timed out after ${timeoutMs}ms`);
    return { code: result.status ?? 1, stdout: result.stdout ?? "" };
  };
  return {
    hasHistory: (sha) => {
      const result = git("rev-parse", "--is-shallow-repository");
      if (result.code === 0 && result.stdout.trim() === "false") return true;
      return (
        sha !== undefined && git("cat-file", "-e", `${sha}^{commit}`).code === 0
      );
    },
    isAncestor: (sha) =>
      git("merge-base", "--is-ancestor", sha, "HEAD").code === 0,
    changedSince: (sha, path) =>
      git(
        "log",
        "-1",
        "--format=%H",
        `${sha}..HEAD`,
        "--",
        path,
      ).stdout.trim() !== "",
  };
}

export function readRepoFile(path: string): string | undefined {
  const full = resolve(ROOT, path);
  if (relative(ROOT, full).startsWith("..")) return undefined;
  try {
    return readFileSync(full, "utf8");
  } catch {
    return undefined;
  }
}

const markdownIn = (dir: string): string[] =>
  readdirSync(resolve(ROOT, dir))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `${dir}/${name}`);

export function docFiles(): string[] {
  return ["README.md", "schemas/README.md", ...markdownIn("docs")];
}

const holdsSymbol = (text: string, symbol: string): boolean =>
  symbol.startsWith('"')
    ? text.includes(symbol.slice(1, -1))
    : new RegExp(`(?<![\\w$])${symbol.replaceAll("$", "\\$")}(?![\\w$])`).test(
        text,
      );

function markerProblems(file: string, text: string, git?: Git): string[] {
  const marker = MARKER.exec(text)?.[1];
  if (marker === undefined) return [`${file} has no verified-at marker`];
  if (!SHA.test(marker)) {
    return [`${file} has a verified-at marker that is not a 40 character SHA`];
  }
  if (git?.hasHistory(marker) && !git.isAncestor(marker)) {
    return [`${file} has a verified-at marker that is not an ancestor of HEAD`];
  }
  return [];
}

export function docProblems(file: string, read: ReadFile, git?: Git): string[] {
  const text = read(file);
  if (text === undefined) return [`${file} cannot be read`];
  const problems = file.startsWith("docs/")
    ? markerProblems(file, text, git)
    : [];
  text.split("\n").forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    for (const link of line.matchAll(LINK)) {
      const target = (link[1] ?? "").split("#")[0] ?? "";
      if (target === "" || EXTERNAL.test(target)) continue;
      const path = posix.join(posix.dirname(file), target);
      if (read(path) === undefined) {
        problems.push(`${where}: the link target ${target} does not exist`);
      }
    }
    for (const [cite, path, symbol = ""] of line.matchAll(SYMBOL_CITATION)) {
      const citedText = read(path ?? "");
      if (citedText === undefined) {
        problems.push(`${where}: ${cite} cites a file that does not exist`);
      } else if (!holdsSymbol(citedText, symbol)) {
        problems.push(`${where}: ${cite} is not in ${path}`);
      }
    }
    let cited: string | undefined;
    const rest = line.replace(SYMBOL_CITATION, "").replace(BARE_URL, "");
    for (const citation of rest.matchAll(LINE_CITATION)) {
      cited = citation[1] ?? cited;
      if (cited === undefined) continue;
      const range = citation[3] ? `${citation[2]}-${citation[3]}` : citation[2];
      problems.push(
        `${where}: cite a symbol (path::symbol), not a line number (${cited}:${range})`,
      );
    }
  });
  return problems;
}

export function docWarnings(file: string, read: ReadFile, git: Git): string[] {
  const text = read(file);
  const marker = file.startsWith("docs/")
    ? MARKER.exec(text ?? "")?.[1]
    : undefined;
  if (text === undefined || marker === undefined || !SHA.test(marker))
    return [];
  if (!git.hasHistory(marker)) {
    return [
      `${file}: the history is shallow or missing, so the verified-at marker was not checked`,
    ];
  }
  if (!git.isAncestor(marker)) return [];
  const cited = new Set(
    [...text.matchAll(SYMBOL_CITATION)].map((match) => match[1] ?? ""),
  );
  return [...cited]
    .filter((path) => git.changedSince(marker, path))
    .map(
      (path) =>
        `${file}: ${path} changed after the verified-at marker ${marker.slice(0, 7)}`,
    );
}
