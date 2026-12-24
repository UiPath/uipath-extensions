import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  lockfileProblems,
  rootLockfileProblems,
} from "../scripts/check-root-lockfile.ts";
import {
  checkLockfileTarballs,
  checkLockfileUrls,
} from "../scripts/lockfile.ts";
import { KIND_FOLDERS } from "../scripts/node-path.ts";
import { readAdvisories, readList, readMap } from "../scripts/policy-files.ts";
import { readPublishers } from "../scripts/publishers.ts";

describe("the committed dependency allow list", () => {
  it("lists the runtime SDK that every node depends on", async () => {
    const list = await readList(".", "allowed-dependencies.yaml");

    expect(list).toContain("@uipath/coded-functions-js-sdk");
    expect(list).toContain("@uipath/uipath-typescript");
  });

  it("names neither the UiPath Extensions SDK nor its old scope", async () => {
    const list = await readList(".", "allowed-dependencies.yaml");

    expect(list).not.toContain("@uipath/uipath-extensions-sdk");
    expect(list).not.toContain("@uipath-extensions/sdk");
  });

  it("names neither retired Maestro Extensions SDK package", async () => {
    const list = await readList(".", "allowed-dependencies.yaml");

    expect(list).not.toContain("@uipath/maestro-extensions-sdk");
    expect(list).not.toContain("@maestro-extensions/sdk");
  });
});

describe("the committed python policy", () => {
  it("seeds the lists and the import aliases", async () => {
    const allowed = await readList(".", "python-allowed-dependencies.yaml");
    expect(allowed).toEqual(expect.arrayContaining(["httpx", "pydantic"]));
    expect(allowed).not.toContain("uipath");
    expect(allowed).toEqual(
      [...new Set(allowed.map((name) => name.toLowerCase()))].sort(),
    );
    expect(await readList(".", "python-allowed-stdlib.yaml")).toEqual([]);
    expect(await readList(".", "python-banned-apis.yaml")).toEqual([]);
    expect(await readList(".", "python-license-exempt-packages.yaml")).toEqual(
      [],
    );
    const overrides = await readMap(".", "python-license-overrides.yaml");
    for (const name of [
      "uipath",
      "uipath-core",
      "uipath-platform",
      "uipath-runtime",
    ])
      expect(overrides[name]).toBe("MIT");
    expect(await readMap(".", "python-import-aliases.yaml")).toEqual({
      yaml: "pyyaml",
      PIL: "pillow",
      bs4: "beautifulsoup4",
      dateutil: "python-dateutil",
      markdown_it: "markdown-it-py",
    });
  });
});

describe("the retired trust files", () => {
  it.each(["first-party-packages.yaml", "signer-digests.yaml"])(
    "policy/%s no longer exists",
    (name) => {
      expect(existsSync(new URL(`../policy/${name}`, import.meta.url))).toBe(
        false,
      );
    },
  );
});

describe("the committed install script exemptions", () => {
  it("name only the SFTP client and its optional native helper", async () => {
    const list = await readList(".", "install-script-exempt-packages.yaml");

    expect(list).toEqual(["cpu-features@0.0.10", "ssh2@1.17.0"]);
  });
});

describe("the committed license exemptions", () => {
  it("name only the UiPath package whose license is a file reference", async () => {
    const list = await readList(".", "license-exempt-packages.yaml");

    expect(list).toEqual([
      "@uipath/coded-functions-js-sdk@0.6.11",
      "@uipath/coded-functions-js-sdk@0.7.0",
    ]);
  });
});

describe("the committed accepted advisories", () => {
  it("accept only the four orjson advisories until 2027-01-31", async () => {
    const advisories = await readAdvisories(".", "accepted-advisories.yaml");

    expect(advisories).toEqual(
      [
        "PYSEC-2026-4403",
        "PYSEC-2026-4404",
        "PYSEC-2026-4405",
        "PYSEC-2026-4406",
      ].map((id) => ({
        id,
        package: "orjson",
        expires: "2027-01-31",
        reason:
          "No fixed orjson release; pulled in through uipath -> pysignalr.",
      })),
    );
  });
});

describe("the committed CODEOWNERS", () => {
  // GitHub reads .github/, then the root, then docs/, so .github/CODEOWNERS would replace these rules.
  // docs/CODEOWNERS would be ignored, and the test keeps one file by policy.
  it("is the only CODEOWNERS file", () => {
    for (const path of [".github/CODEOWNERS", "docs/CODEOWNERS"]) {
      expect(existsSync(new URL(`../${path}`, import.meta.url))).toBe(false);
    }
  });

  const rules = readFileSync(new URL("../CODEOWNERS", import.meta.url), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [path = "", ...owners] = line.split(/\s+/);
      return { path, owners };
    });

  // GitHub takes the owners from the last line that matches, so the connector line follows the catch-all.
  it("gives every path to the team, the connector folders to the shield team, and the accepted advisories and the publishers to the security team", () => {
    expect(rules).toEqual([
      { path: "*", owners: ["@UiPath/maestro-dlg-backend"] },
      {
        path: `/nodes/*/${KIND_FOLDERS.connector}/`,
        owners: ["@UiPath/integration-service-shield"],
      },
      {
        path: "/policy/accepted-advisories.yaml",
        owners: ["@UiPath/uipath-extensions-security"],
      },
      {
        path: "/publishers/",
        owners: ["@UiPath/uipath-extensions-security"],
      },
    ]);
  });
});

describe("the committed publishers", () => {
  it("are valid files, and the folder holds nothing else", async () => {
    expect((await readPublishers(".")).problems).toEqual([]);
  });
});

describe("the committed root lockfile", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const read = (): { packages: Record<string, Record<string, unknown>> } =>
    JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const firstPackage = (lock: ReturnType<typeof read>) => {
    const path = Object.keys(lock.packages).find((key) =>
      key.startsWith("node_modules/"),
    );
    if (!path) throw new Error("the root lockfile lists no package");
    const entry = lock.packages[path];
    if (!entry) throw new Error(`the root lockfile has no entry for ${path}`);
    return entry;
  };

  it("takes every package from its own npmjs tarball with an integrity hash, and has no shrinkwrap", () => {
    expect(rootLockfileProblems(root)).toEqual([]);
  });

  it("would fail on a package from another registry", () => {
    const lock = read();
    const entry = firstPackage(lock);
    entry.resolved = String(entry.resolved).replace(
      "https://registry.npmjs.org/",
      "https://npm.pkg.github.com/download/",
    );

    expect(checkLockfileUrls(lock)).toHaveLength(1);
  });

  it("would fail on a package with no integrity hash", () => {
    const lock = read();
    delete firstPackage(lock).integrity;

    expect(checkLockfileUrls(lock)).toHaveLength(1);
  });

  it("would fail on an integrity that holds no digest", () => {
    const lock = read();
    firstPackage(lock).integrity = " ";

    expect(checkLockfileUrls(lock)).toHaveLength(1);
  });

  it("would fail on an npmjs tarball of another package", () => {
    const lock = read();
    firstPackage(lock).resolved =
      "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz";

    expect(checkLockfileUrls(lock)).toEqual([]);
    expect(checkLockfileTarballs(lock)).toHaveLength(1);
  });

  it("reports a lockfile value with a line break on one line", () => {
    const dir = mkdtempSync(join(tmpdir(), "root-lock-"));
    try {
      const lock = read();
      firstPackage(lock).version = "1.0.0\nthe root lockfile is fine";
      writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));

      const problems = rootLockfileProblems(dir);
      expect(problems).toHaveLength(1);
      expect(problems.join("")).not.toContain("\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    "registry=https://evil.example/",
    '"registry"=https://evil.example/',
    "save-exact=true",
  ])("would fail on a root .npmrc, even one with only %s", (line) => {
    const dir = mkdtempSync(join(tmpdir(), "root-lock-"));
    try {
      copyFileSync(
        join(root, "package-lock.json"),
        join(dir, "package-lock.json"),
      );
      writeFileSync(join(dir, ".npmrc"), `${line}\n`);

      expect(rootLockfileProblems(dir)).toEqual([
        ".npmrc is not allowed, npm would read registry settings from it and not the URLs in package-lock.json",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("would fail on a root npm-shrinkwrap.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "root-lock-"));
    try {
      copyFileSync(
        join(root, "package-lock.json"),
        join(dir, "package-lock.json"),
      );
      writeFileSync(join(dir, "npm-shrinkwrap.json"), "{}");

      expect(rootLockfileProblems(dir)).toEqual([
        "npm-shrinkwrap.json is not allowed, npm would install from it and not from package-lock.json",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("would fail on a root lockfile entry that holds hasShrinkwrap", () => {
    const dir = mkdtempSync(join(tmpdir(), "root-lock-"));
    try {
      const lock = read();
      firstPackage(lock).hasShrinkwrap = true;
      writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));

      expect(rootLockfileProblems(dir)).toEqual([
        expect.stringMatching(
          /: hasShrinkwrap makes npm install packages that the lockfile does not list$/,
        ),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the lockfile check of the commit tooling folder", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const TOOLING = "scripts/commit-tooling";
  const STARTER = "starter";
  const SHRINKWRAP =
    "npm-shrinkwrap.json is not allowed, npm would install from it and not from package-lock.json";

  const withRepo = (change: (dir: string) => void): string[] => {
    const dir = mkdtempSync(join(tmpdir(), "commit-tooling-lock-"));
    try {
      mkdirSync(join(dir, TOOLING), { recursive: true });
      mkdirSync(join(dir, STARTER), { recursive: true });
      for (const lock of [
        "package-lock.json",
        `${TOOLING}/package-lock.json`,
        `${STARTER}/package-lock.json`,
      ]) {
        copyFileSync(join(root, lock), join(dir, lock));
      }
      change(dir);
      return lockfileProblems(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("accepts the committed root and commit tooling lockfiles", () => {
    expect(lockfileProblems(root)).toEqual([]);
  });

  it("names the commit tooling folder in a shrinkwrap problem", () => {
    const problems = withRepo((dir) =>
      writeFileSync(join(dir, TOOLING, "npm-shrinkwrap.json"), "{}"),
    );

    expect(problems).toEqual([`${TOOLING}: ${SHRINKWRAP}`]);
  });

  it("names the commit tooling folder in an .npmrc problem", () => {
    const problems = withRepo((dir) =>
      writeFileSync(
        join(dir, TOOLING, ".npmrc"),
        "registry=https://evil.example/\n",
      ),
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${TOOLING}: \\.npmrc is not`));
  });

  it("names the starter folder in a shrinkwrap problem", () => {
    const problems = withRepo((dir) =>
      writeFileSync(join(dir, STARTER, "npm-shrinkwrap.json"), "{}"),
    );

    expect(problems).toEqual([`${STARTER}: ${SHRINKWRAP}`]);
  });

  it("names the starter folder in an .npmrc problem", () => {
    const problems = withRepo((dir) =>
      writeFileSync(
        join(dir, STARTER, ".npmrc"),
        "registry=https://evil.example/\n",
      ),
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${STARTER}: \\.npmrc is not`));
  });

  it("rejects a commit tooling package from another registry", () => {
    const problems = withRepo((dir) => {
      const path = join(dir, TOOLING, "package-lock.json");
      const lock = JSON.parse(readFileSync(path, "utf8"));
      const key = Object.keys(lock.packages).find((k) =>
        k.startsWith("node_modules/"),
      );
      if (!key) throw new Error("the commit tooling lockfile lists no package");
      lock.packages[key].resolved = String(lock.packages[key].resolved).replace(
        "https://registry.npmjs.org/",
        "https://npm.pkg.github.com/download/",
      );
      writeFileSync(path, JSON.stringify(lock));
    });

    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.startsWith(`${TOOLING}: `)).toBe(true);
    }
  });

  it("rejects a missing commit tooling lockfile", () => {
    const problems = withRepo((dir) =>
      rmSync(join(dir, TOOLING, "package-lock.json")),
    );

    expect(problems).toEqual([
      `${TOOLING}: package-lock.json is missing or not valid JSON`,
    ]);
  });

  it("still reports a root problem without a folder prefix", () => {
    const problems = withRepo((dir) =>
      writeFileSync(join(dir, "npm-shrinkwrap.json"), "{}"),
    );

    expect(problems).toEqual([SHRINKWRAP]);
  });
});

describe("policy/allowed-node-imports.yaml", () => {
  const read = (path: string) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const committed = () => readList(".", "allowed-node-imports.yaml");

  it("lists node: modules only, and neither of the two that stay denied", async () => {
    const allowed = await committed();
    expect(allowed.filter((name) => !name.startsWith("node:"))).toEqual([]);
    expect(allowed).not.toContain("node:vm");
    expect(allowed).not.toContain("node:zlib");
  });

  it("holds the modules that CONTRIBUTING lists", async () => {
    const doc = read("docs/CONTRIBUTING.md");
    const section = doc.slice(0, doc.indexOf("Any other `node:` module fails"));
    const listed = [...section.matchAll(/^- `(node:[a-z_]+)`$/gm)].map(
      (match) => match[1],
    );
    expect(listed.sort()).toEqual((await committed()).sort());
  });
});
