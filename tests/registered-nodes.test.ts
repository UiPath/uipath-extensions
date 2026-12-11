import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { asSourceRegistration } from "../scripts/registration.ts";
import { validateRegistration } from "../scripts/validate-registration.ts";
import { gitIn } from "./helpers/git-fixture.ts";
import {
  foldersWithoutRegistration,
  listNodeFolders,
} from "./helpers/node-folders.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const folders = listNodeFolders(ROOT);

const unregistered = new Set(foldersWithoutRegistration(folders));
const registered = folders
  .filter((folder) => !unregistered.has(folder))
  .map((folder) => {
    const text = readFileSync(join(folder, "registration.yaml"), "utf8");
    return { folder, text, registration: asSourceRegistration(text) };
  });

describe("the registered nodes", () => {
  it("holds at least one node", () => {
    expect(registered.length).toBeGreaterThan(0);
  });

  it("has a registration.yaml in every tracked node folder", () => {
    expect(foldersWithoutRegistration(folders)).toEqual([]);
  });

  it.each(registered.map((node) => [node.registration.id, node] as const))(
    "%s is valid and lists a maintainer",
    (_id, { text, registration }) => {
      expect(validateRegistration(text, "folder")).toEqual([]);
      expect(registration.maintainers?.length ?? 0).toBeGreaterThan(0);
    },
  );
});

describe("listing node folders", () => {
  const repos: string[] = [];
  afterEach(() => {
    for (const repo of repos.splice(0)) {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  const makeRepo = (files: string[], { git = true } = {}): string => {
    const repo = mkdtempSync(join(tmpdir(), "registered-nodes-"));
    repos.push(repo);
    if (git) gitIn(repo, "init", "-q");
    for (const file of files) {
      mkdirSync(join(repo, file, ".."), { recursive: true });
      writeFileSync(join(repo, file), "x\n");
    }
    return repo;
  };
  const track = (repo: string, ...files: string[]) => {
    gitIn(repo, "add", "--", ...files);
    gitIn(repo, "commit", "-q", "-m", "fixture");
  };
  const names = (repo: string, list: string[]) =>
    list.map((folder) => folder.slice(repo.length + 1));

  it("fails a tracked folder that has no registration.yaml", () => {
    const repo = makeRepo([
      "nodes/acme/functions/good/registration.yaml",
      "nodes/acme/functions/half/main.py",
    ]);
    track(repo, "nodes");
    const listed = listNodeFolders(repo);
    expect(names(repo, listed)).toEqual([
      "nodes/acme/functions/good",
      "nodes/acme/functions/half",
    ]);
    expect(names(repo, foldersWithoutRegistration(listed))).toEqual([
      "nodes/acme/functions/half",
    ]);
  });

  it("ignores an untracked folder", () => {
    const repo = makeRepo(["nodes/acme/functions/good/registration.yaml"]);
    track(repo, "nodes");
    mkdirSync(join(repo, "nodes/acme/functions/draft"), { recursive: true });
    writeFileSync(join(repo, "nodes/acme/functions/draft/main.py"), "x\n");
    mkdirSync(join(repo, "nodes/acme/functions/empty"), { recursive: true });
    const listed = listNodeFolders(repo);
    expect(names(repo, listed)).toEqual(["nodes/acme/functions/good"]);
    expect(foldersWithoutRegistration(listed)).toEqual([]);
  });

  it("counts a folder that is staged but not yet committed", () => {
    const repo = makeRepo(["nodes/acme/functions/new/main.py"]);
    gitIn(repo, "add", "--", "nodes");
    expect(names(repo, listNodeFolders(repo))).toEqual([
      "nodes/acme/functions/new",
    ]);
  });

  it("skips the nodes/.gitkeep placeholder and loose files", () => {
    const repo = makeRepo([
      "nodes/.gitkeep",
      "nodes/acme/flat.yaml",
      "nodes/acme/functions/good/registration.yaml",
    ]);
    track(repo, "nodes");
    expect(names(repo, listNodeFolders(repo))).toEqual([
      "nodes/acme/functions/good",
    ]);
  });

  it("lists a node in each kind folder and skips a loose file and a folder outside a kind folder", () => {
    const repo = makeRepo([
      "nodes/acme/functions/good/registration.yaml",
      "nodes/acme/connectors/crm/app/element/element.json",
      "nodes/acme/functions/notes.md",
      "nodes/acme/old/registration.yaml",
    ]);
    track(repo, "nodes");
    expect(names(repo, listNodeFolders(repo))).toEqual([
      "nodes/acme/connectors/crm",
      "nodes/acme/functions/good",
    ]);
  });

  it("walks an archive inside an unrelated git checkout", () => {
    const parent = makeRepo([]);
    const archive = join(parent, "archive");
    mkdirSync(join(archive, "nodes/acme/functions/echo"), { recursive: true });
    writeFileSync(
      join(archive, "nodes/acme/functions/echo/registration.yaml"),
      "x\n",
    );
    expect(names(archive, listNodeFolders(archive))).toEqual([
      "nodes/acme/functions/echo",
    ]);
  });

  it("walks the disk when the tree has no git metadata", () => {
    const repo = makeRepo(
      [
        "nodes/acme/functions/good/registration.yaml",
        "nodes/acme/functions/half/main.py",
      ],
      { git: false },
    );
    expect(names(repo, listNodeFolders(repo))).toEqual([
      "nodes/acme/functions/good",
      "nodes/acme/functions/half",
    ]);
  });

  it("walks into each kind folder on disk and no other folder", () => {
    const repo = makeRepo(
      [
        "nodes/acme/agents/helper/registration.yaml",
        "nodes/acme/functions/good/registration.yaml",
        "nodes/acme/old/registration.yaml",
      ],
      { git: false },
    );
    expect(names(repo, listNodeFolders(repo)).sort()).toEqual([
      "nodes/acme/agents/helper",
      "nodes/acme/functions/good",
    ]);
  });
});
