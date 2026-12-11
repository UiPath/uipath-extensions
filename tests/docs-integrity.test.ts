import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  docFiles,
  docProblems,
  docWarnings,
  type Git,
  readRepoFile,
  repoGit,
} from "./docs-integrity.ts";
import { commit, gitIn } from "./helpers/git-fixture.ts";

const SHA = "f4fdc8d724ab53fa0306b8611345eec42f49155b";
const MARKER = `<!-- verified-at: ${SHA} -->`;
const SOURCE =
  "export function run() {}\nconst two = 2;\n// the three anchor\n";

const reader = (files: Record<string, string>) => (path: string) => files[path];

const history = (patch: Partial<Git> = {}): Git => ({
  hasHistory: () => true,
  isAncestor: () => true,
  changedSince: () => false,
  ...patch,
});

const filesFor = (file: string, text: string) =>
  reader({
    [file]: text,
    "scripts/tool.ts": SOURCE,
    "docs/OTHER.md": `# Other\n\n${MARKER}\n`,
  });

const problemsOf = (file: string, text: string, git?: Git): string[] =>
  docProblems(file, filesFor(file, text), git);

const warningsOf = (file: string, text: string, git: Git): string[] =>
  docWarnings(file, filesFor(file, text), git);

describe("the committed docs", () => {
  const git = repoGit();

  it("are the README, schemas/README.md and every file in docs/", () => {
    expect(docFiles()).toEqual([
      "README.md",
      "schemas/README.md",
      "docs/CONTRIBUTING.md",
      "docs/ONBOARDING.md",
      "docs/REVIEW.md",
      "docs/TESTABILITY.md",
    ]);
  });

  it.each(docFiles())("%s has no broken link, citation or marker", (file) => {
    for (const warning of docWarnings(file, readRepoFile, git)) {
      console.warn(warning);
    }
    expect(docProblems(file, readRepoFile, git)).toEqual([]);
  });
});

describe("the docs check accepts", () => {
  it("links, symbol citations and a marker that all resolve", () => {
    const text = [
      "# Doc",
      MARKER,
      "[other](OTHER.md#part) and ![img](OTHER.md)",
      'See `scripts/tool.ts::run`, `scripts/tool.ts::two` and `scripts/tool.ts::"the three anchor"`.',
      "[site](https://example.com/a.md:99) and [here](#top)",
    ].join("\n");
    expect(problemsOf("docs/DOC.md", text, history())).toEqual([]);
  });

  it("a quoted anchor that holds a colon and a line number", () => {
    const files = reader({
      "docs/DOC.md": `${MARKER}\nSee \`scripts/tool.ts::"a.ts:12"\`.\n`,
      "scripts/tool.ts": "const x = 'a.ts:12';\n",
    });
    expect(docProblems("docs/DOC.md", files)).toEqual([]);
  });

  it("a README without a marker", () => {
    expect(problemsOf("README.md", "# Readme\n", history())).toEqual([]);
  });

  it("a doc check with no git probe, which skips the marker ancestry", () => {
    expect(problemsOf("docs/DOC.md", `${MARKER}\n`)).toEqual([]);
  });
});

describe("the docs check rejects", () => {
  it("a link to a file that does not exist", () => {
    expect(
      problemsOf("docs/DOC.md", `${MARKER}\n[gone](MISSING.md)\n`),
    ).toEqual(["docs/DOC.md:2: the link target MISSING.md does not exist"]);
  });

  it("an image that does not exist", () => {
    expect(
      problemsOf("docs/DOC.md", `${MARKER}\n![gone](assets/gone.svg)\n`),
    ).toEqual([
      "docs/DOC.md:2: the link target assets/gone.svg does not exist",
    ]);
  });

  it("a link that climbs out of the repo", () => {
    expect(
      problemsOf("docs/DOC.md", `${MARKER}\n[out](../../etc/hosts)\n`),
    ).toEqual([
      "docs/DOC.md:2: the link target ../../etc/hosts does not exist",
    ]);
  });

  it("a citation of a file that does not exist", () => {
    expect(
      problemsOf("docs/DOC.md", `${MARKER}\nSee \`scripts/gone.ts::run\`.\n`),
    ).toEqual([
      "docs/DOC.md:2: scripts/gone.ts::run cites a file that does not exist",
    ]);
  });

  it("a citation of a symbol that the file does not hold", () => {
    expect(
      problemsOf(
        "docs/DOC.md",
        `${MARKER}\nSee \`scripts/tool.ts::missing\`.\n`,
      ),
    ).toEqual([
      "docs/DOC.md:2: scripts/tool.ts::missing is not in scripts/tool.ts",
    ]);
  });

  it("a symbol that is only part of a longer word", () => {
    expect(
      problemsOf("docs/DOC.md", `${MARKER}\nSee \`scripts/tool.ts::ru\`.\n`),
    ).toEqual(["docs/DOC.md:2: scripts/tool.ts::ru is not in scripts/tool.ts"]);
  });

  it("a quoted anchor that the file does not hold", () => {
    expect(
      problemsOf(
        "docs/DOC.md",
        `${MARKER}\nSee \`scripts/tool.ts::"not here"\`.\n`,
      ),
    ).toEqual([
      'docs/DOC.md:2: scripts/tool.ts::"not here" is not in scripts/tool.ts',
    ]);
  });

  it("the stale-anchor fixture, which cites a missing symbol", () => {
    expect(
      docProblems("tests/fixtures/docs/stale-anchor.md", readRepoFile),
    ).toEqual([
      "tests/fixtures/docs/stale-anchor.md:3: scripts/select.ts::noSuchFunction is not in scripts/select.ts",
    ]);
  });

  it.each([
    ["a line", "scripts/tool.ts:2", "scripts/tool.ts:2"],
    ["a line range", "scripts/tool.ts:1-3", "scripts/tool.ts:1-3"],
    [
      "a line past the end of the file",
      "scripts/tool.ts:9",
      "scripts/tool.ts:9",
    ],
    ["a file that does not exist", "scripts/gone.ts:1", "scripts/gone.ts:1"],
    [
      "a second range after a file",
      "scripts/tool.ts:1-2`, `:5-6",
      "scripts/tool.ts:1-2",
    ],
  ])("a line number citation of %s", (_name, written, first) => {
    const problems = problemsOf(
      "docs/DOC.md",
      `${MARKER}\nSee (\`${written}\`).\n`,
    );
    expect(problems[0]).toBe(
      `docs/DOC.md:2: cite a symbol (path::symbol), not a line number (${first})`,
    );
    expect(problems).toHaveLength(written.includes(":5-6") ? 2 : 1);
  });

  it("a doc in docs/ with no verified-at marker", () => {
    expect(problemsOf("docs/DOC.md", "# Doc\n")).toEqual([
      "docs/DOC.md has no verified-at marker",
    ]);
  });

  it("a verified-at marker that is not a full SHA", () => {
    expect(
      problemsOf("docs/DOC.md", "# Doc\n<!-- verified-at: f4fdc8d -->\n"),
    ).toEqual([
      "docs/DOC.md has a verified-at marker that is not a 40 character SHA",
    ]);
  });

  it("a verified-at marker that is not an ancestor of HEAD", () => {
    const git = history({ isAncestor: () => false });
    expect(problemsOf("docs/DOC.md", `${MARKER}\n`, git)).toEqual([
      "docs/DOC.md has a verified-at marker that is not an ancestor of HEAD",
    ]);
  });

  it("a verified-at marker that no commit of this repo has", () => {
    const git = repoGit();
    const text = `# Doc\n<!-- verified-at: ${"a".repeat(40)} -->\n`;
    expect(problemsOf("docs/DOC.md", text, git)).toEqual(
      git.hasHistory("a".repeat(40))
        ? [
            "docs/DOC.md has a verified-at marker that is not an ancestor of HEAD",
          ]
        : [],
    );
  });
});

describe("the docs check warns, and does not fail, when", () => {
  it("a cited file changed after the marker", () => {
    const text = `${MARKER}\nSee \`scripts/tool.ts::run\` and \`scripts/tool.ts::two\`.\n`;
    const git = history({
      changedSince: (_sha, path) => path === "scripts/tool.ts",
    });
    expect(problemsOf("docs/DOC.md", text, git)).toEqual([]);
    expect(warningsOf("docs/DOC.md", text, git)).toEqual([
      "docs/DOC.md: scripts/tool.ts changed after the verified-at marker f4fdc8d",
    ]);
  });

  it("no cited file changed after the marker", () => {
    const text = `${MARKER}\nSee \`scripts/tool.ts::run\`.\n`;
    expect(warningsOf("docs/DOC.md", text, history())).toEqual([]);
  });

  it("the history is shallow, and then the marker ancestry is skipped", () => {
    const git = history({ hasHistory: () => false, isAncestor: () => false });
    expect(problemsOf("docs/DOC.md", `${MARKER}\n`, git)).toEqual([]);
    expect(warningsOf("docs/DOC.md", `${MARKER}\n`, git)).toEqual([
      "docs/DOC.md: the history is shallow or missing, so the verified-at marker was not checked",
    ]);
  });

  it("a README has no marker to check", () => {
    const git = history({ hasHistory: () => false });
    expect(warningsOf("README.md", "# Readme\n", git)).toEqual([]);
  });
});

describe("the git probe", () => {
  let stubDir: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (stubDir) rmSync(stubDir, { recursive: true, force: true });
    stubDir = undefined;
  });

  it("stops a git process that does not return and names the verb", () => {
    stubDir = mkdtempSync(join(tmpdir(), "stalled-git-"));
    const stub = join(stubDir, "git");
    writeFileSync(stub, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(stub, 0o755);
    vi.stubEnv("PATH", `${stubDir}:${process.env.PATH ?? ""}`);

    const started = Date.now();
    expect(() => repoGit(undefined, 200).isAncestor("a".repeat(40))).toThrow(
      "git merge-base timed out after 200ms",
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("counts a shallow history as history only for a commit it holds", () => {
    stubDir = mkdtempSync(join(tmpdir(), "shallow-git-"));
    const source = join(stubDir, "source");
    const clone = join(stubDir, "clone");
    gitIn(stubDir, "init", "-q", source);
    const old = commit(source, "one");
    const tip = commit(source, "two");
    gitIn(stubDir, "clone", "-q", "--depth=1", `file://${source}`, clone);

    const probe = repoGit(clone);
    expect(probe.hasHistory()).toBe(false);
    expect(probe.hasHistory(old)).toBe(false);
    expect(probe.hasHistory(tip)).toBe(true);
    expect(probe.isAncestor(tip)).toBe(true);
  });
});
