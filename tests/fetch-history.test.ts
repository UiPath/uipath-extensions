import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { type Run, run as realRun } from "../scripts/exec.ts";
import { DEPTHS, docMarkers, fetchHistory } from "../scripts/fetch-history.ts";
import { commit, gitIn } from "./helpers/git-fixture.ts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MERGE = "c".repeat(40);
const MARKER = "d".repeat(40);

type Reply = { code: number; stdout?: string; stderr?: string };

function fake(
  reply: (verb: string, args: string[], fetches: number) => Reply,
): { run: Run; calls: string[][] } {
  const calls: string[][] = [];
  let fetches = 0;
  const run: Run = async (_command, args) => {
    const rest = args.slice(2);
    const git = rest[0] === "-c" ? rest.slice(2) : rest;
    calls.push(git);
    if (git[0] === "fetch") fetches += 1;
    const {
      code,
      stdout = "",
      stderr = "",
    } = reply(git[0] ?? "", git, fetches);
    return { code, stdout, stderr };
  };
  return { run, calls };
}

const answer =
  (found: (fetches: number) => boolean) =>
  (verb: string, _args: string[], fetches: number): Reply => {
    if (verb === "rev-parse") return { code: 0, stdout: `${MERGE}\n` };
    if (verb === "fetch") return { code: 0 };
    return { code: found(fetches) ? 0 : 1 };
  };

describe("fetchHistory", () => {
  it("fetches the base, the head and the checked out commit at the first depth", async () => {
    const { run, calls } = fake(answer(() => true));
    await fetchHistory(run, "/w", { base: BASE, head: HEAD });
    const fetched = calls.filter((call) => call[0] === "fetch");
    expect(fetched).toEqual([
      [
        "fetch",
        "--no-tags",
        `--depth=${DEPTHS[0]}`,
        "origin",
        BASE,
        HEAD,
        MERGE,
      ],
    ]);
  });

  it("fetches a commit once when the checked out commit is the head", async () => {
    const { run, calls } = fake((verb) =>
      verb === "rev-parse" ? { code: 0, stdout: `${HEAD}\n` } : { code: 0 },
    );
    await fetchHistory(run, "/w", { base: BASE, head: HEAD });
    expect(calls.find((call) => call[0] === "fetch")?.slice(4)).toEqual([
      BASE,
      HEAD,
    ]);
  });

  it("deepens until the merge base is present", async () => {
    const { run, calls } = fake(answer((fetches) => fetches >= 3));
    await fetchHistory(run, "/w", { base: BASE, head: HEAD });
    expect(
      calls.filter((call) => call[0] === "fetch").map((call) => call[2]),
    ).toEqual([
      `--depth=${DEPTHS[0]}`,
      `--depth=${DEPTHS[1]}`,
      `--depth=${DEPTHS[2]}`,
    ]);
  });

  it("fails when the merge base is never found", async () => {
    const { run, calls } = fake(answer(() => false));
    await expect(
      fetchHistory(run, "/w", { base: BASE, head: HEAD }),
    ).rejects.toThrow(`not found within ${DEPTHS[DEPTHS.length - 1]} commits`);
    expect(calls.filter((call) => call[0] === "fetch")).toHaveLength(
      DEPTHS.length,
    );
  });

  it("fails when a marker commit is never found", async () => {
    const { run } = fake((verb, args) => {
      if (verb === "rev-parse") return { code: 0, stdout: `${MERGE}\n` };
      if (verb === "cat-file")
        return { code: args.includes(`${MARKER}^{commit}`) ? 1 : 0 };
      return { code: 0 };
    });
    await expect(
      fetchHistory(run, "/w", { base: BASE, head: HEAD }, [MARKER]),
    ).rejects.toThrow("the commit ddddddd not found");
  });

  it("fails when a fetch fails", async () => {
    const { run } = fake((verb) =>
      verb === "fetch"
        ? { code: 128, stderr: "fatal: not our ref" }
        : { code: 0, stdout: `${MERGE}\n` },
    );
    await expect(
      fetchHistory(run, "/w", { base: BASE, head: HEAD }),
    ).rejects.toThrow("git fetch failed: fatal: not our ref");
  });

  it.each([
    ["a branch name as the base", { base: "main", head: HEAD }],
    ["an option as the head", { base: BASE, head: "--upload-pack=x" }],
    ["an empty head", { base: BASE, head: "" }],
  ])("rejects %s before it runs git", async (_name, range) => {
    const { run, calls } = fake(() => ({ code: 0 }));
    await expect(fetchHistory(run, "/w", range)).rejects.toThrow("invalid");
    expect(calls).toEqual([]);
  });
});

describe("fetchHistory with a token", () => {
  const TOKEN = "ghs_secretvalue123";
  const HEADER = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;

  it("passes the token only through -c on the fetch command", async () => {
    const all: string[][] = [];
    const run: Run = async (_command, args) => {
      all.push(args);
      return { code: 0, stdout: `${MERGE}\n`, stderr: "" };
    };
    await fetchHistory(run, "/w", { base: BASE, head: HEAD }, [], TOKEN);
    const withHeader = all.filter((args) => args.join(" ").includes(HEADER));
    expect(withHeader).toHaveLength(1);
    expect(withHeader[0]?.slice(2, 4)).toEqual([
      "-c",
      `http.https://github.com/.extraheader=${HEADER}`,
    ]);
    expect(withHeader[0]?.[4]).toBe("fetch");
    expect(all.join(" ")).not.toContain(`x-access-token:${TOKEN}`);
  });

  it("keeps the token and the header out of a thrown message", async () => {
    const run: Run = async (_command, args) =>
      args.includes("fetch")
        ? {
            code: 128,
            stdout: "",
            stderr: `fatal: bad ${HEADER} and ${TOKEN} and ${HEADER.split(" ")[2]}`,
          }
        : { code: 0, stdout: `${MERGE}\n`, stderr: "" };
    const failure = await fetchHistory(
      run,
      "/w",
      { base: BASE, head: HEAD },
      [],
      TOKEN,
    ).catch((error: Error) => error.message);
    expect(failure).toContain("git fetch failed");
    expect(failure).not.toContain(TOKEN);
    expect(failure).not.toContain(HEADER.split(" ")[2] as string);
  });

  it("fetches without a header when there is no token", async () => {
    const all: string[][] = [];
    const run: Run = async (_command, args) => {
      all.push(args);
      return { code: 0, stdout: `${MERGE}\n`, stderr: "" };
    };
    await fetchHistory(run, "/w", { base: BASE, head: HEAD });
    expect(all.some((args) => args.includes("-c"))).toBe(false);
  });
});

describe("docMarkers", () => {
  it("lists the distinct verified-at markers of the docs", () => {
    const markers = docMarkers(`${import.meta.dirname}/..`);
    expect(markers.length).toBeGreaterThan(0);
    expect(new Set(markers).size).toBe(markers.length);
    for (const marker of markers) expect(marker).toMatch(/^[0-9a-f]{40}$/);
  });
});

const SMALL_DEPTHS = [4, 8, 16, 32, 64];

describe("fetchHistory on a real shallow clone", { timeout: 60_000 }, () => {
  let dir: string | undefined;

  // A finished `git fetch` can leave a detached `maintenance --auto` writing
  // into the clone while afterEach deletes it, which fails with ENOTEMPTY.
  beforeAll(() => {
    vi.stubEnv("GIT_CONFIG_COUNT", "2");
    vi.stubEnv("GIT_CONFIG_KEY_0", "maintenance.auto");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "false");
    vi.stubEnv("GIT_CONFIG_KEY_1", "gc.auto");
    vi.stubEnv("GIT_CONFIG_VALUE_1", "0");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const source = (): string => {
    dir = mkdtempSync(join(tmpdir(), "fetch-history-"));
    const repo = join(dir, "source");
    gitIn(dir, "init", "-q", "-b", "main", repo);
    gitIn(repo, "config", "uploadpack.allowAnySHA1InWant", "true");
    return repo;
  };

  const chain = (repo: string, name: string, count: number): string => {
    let tip = "";
    for (let i = 1; i <= count; i += 1) tip = commit(repo, `${name}${i}`);
    return tip;
  };

  const shallowClone = (repo: string, head: string): string => {
    const clone = join(dir ?? "", "clone");
    gitIn(dir ?? "", "init", "-q", clone);
    gitIn(clone, "remote", "add", "origin", `file://${repo}`);
    gitIn(clone, "fetch", "-q", "--no-tags", "--depth=1", "origin", head);
    gitIn(clone, "checkout", "-q", head);
    return clone;
  };

  const view = (cwd: string, base: string, head: string) => ({
    range: gitIn(cwd, "rev-list", `${base}..${head}`).split("\n").sort(),
    mergeBases: gitIn(cwd, "merge-base", "--all", base, head)
      .split("\n")
      .sort(),
    files: gitIn(cwd, "diff", "--name-only", `${base}...${head}`),
  });

  it("keeps every base..head commit of a branch that merged the base", async () => {
    const repo = source();
    chain(repo, "m", 3);
    gitIn(repo, "checkout", "-q", "-b", "feature");
    chain(repo, "f", 12);
    gitIn(repo, "checkout", "-q", "main");
    const base = chain(repo, "n", 2);
    gitIn(repo, "checkout", "-q", "feature");
    gitIn(repo, "merge", "-q", "--no-ff", "-m", "merge main", "main");
    const head = gitIn(repo, "rev-parse", "HEAD");
    const clone = shallowClone(repo, head);

    const result = await fetchHistory(
      realRun,
      clone,
      { base, head },
      [],
      undefined,
      undefined,
      SMALL_DEPTHS,
    );
    expect(result).toBeUndefined();
    const shallow = view(clone, base, head);
    expect(shallow).toEqual(view(repo, base, head));
    expect(shallow.range).toHaveLength(13);
  });

  it("keeps the merge base of a branch whose base moved on", async () => {
    const repo = source();
    chain(repo, "m", 5);
    gitIn(repo, "checkout", "-q", "-b", "feature");
    chain(repo, "f", 10);
    gitIn(repo, "checkout", "-q", "main");
    const base = chain(repo, "n", 20);
    const head = gitIn(repo, "rev-parse", "feature");
    const clone = shallowClone(repo, head);

    await fetchHistory(
      realRun,
      clone,
      { base, head },
      [],
      undefined,
      undefined,
      SMALL_DEPTHS,
    );
    expect(view(clone, base, head)).toEqual(view(repo, base, head));
  });

  it("finds both merge bases of a criss-cross history", async () => {
    const repo = source();
    chain(repo, "r", 3);
    gitIn(repo, "checkout", "-q", "-b", "left");
    const left1 = chain(repo, "l", 10);
    gitIn(repo, "checkout", "-q", "-b", "right", "main");
    const right1 = chain(repo, "q", 10);
    gitIn(repo, "checkout", "-q", "left");
    gitIn(repo, "merge", "-q", "--no-ff", "-m", "left takes right", right1);
    const base = gitIn(repo, "rev-parse", "HEAD");
    gitIn(repo, "checkout", "-q", "right");
    gitIn(repo, "merge", "-q", "--no-ff", "-m", "right takes left", left1);
    chain(repo, "z", 2);
    const head = gitIn(repo, "rev-parse", "HEAD");
    const clone = shallowClone(repo, head);

    await fetchHistory(
      realRun,
      clone,
      { base, head },
      [],
      undefined,
      undefined,
      SMALL_DEPTHS,
    );
    const expected = view(repo, base, head);
    expect(expected.mergeBases).toHaveLength(2);
    expect(view(clone, base, head)).toEqual(expected);
  });
});

describe("fetchHistory secrets", () => {
  it("redacts a token that straddles the cut of the message", async () => {
    const token = "ghs_straddle0123456789";
    const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    const b64 = header.split(" ")[2] as string;
    const text = `${"x".repeat(300 - 6)}${b64} ${token} ${header}`;
    const run: Run = async (_command, args) =>
      args.includes("fetch")
        ? { code: 128, stdout: "", stderr: text }
        : { code: 0, stdout: `${MERGE}\n`, stderr: "" };
    const message = await fetchHistory(
      run,
      "/w",
      { base: BASE, head: HEAD },
      [],
      token,
    ).catch((error: Error) => error.message);
    expect(message).toContain("***");
    for (const part of [token, b64.slice(0, 6), token.slice(0, 8)]) {
      expect(message).not.toContain(part);
    }
  });
});
