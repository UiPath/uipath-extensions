import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { assetsProblem, sourceFileProblem } from "../scripts/patterns.ts";

const SCAFFOLD_LIST = new URL(
  "./fixtures/source/new-scaffold-files.txt",
  import.meta.url,
);
const SCAFFOLD_ONLY_REFUSED = [".gitignore"];

const readList = async (): Promise<string[]> =>
  (await readFile(SCAFFOLD_LIST, "utf8")).split("\n").filter(Boolean).sort();

describe("sourceFileProblem", () => {
  it.each([
    "registration.yaml",
    "package.json",
    "package-lock.json",
    "uipath.json",
    "project.uiproj",
    "tsconfig.json",
    "tsconfig.typecheck.json",
    "README.md",
    "LICENSE",
    ".env.example",
    "assets/icon.png",
    "assets/coins.png",
    "assets/Coin_2-b.png",
    `assets/${"a".repeat(64)}.png`,
    "uipath-extensions.json",
    "functions/hello.ts",
    "functions/_maestro/helpers.ts",
    "maestro/connection.ts",
    "tests/node.test.ts",
    "tests/helpers/fake.ts",
    "fixtures/ok.json",
    "fixtures/nested/blank.fault.json",
    "pyproject.toml",
    "uv.lock",
    "entry-points.json",
    "bindings.json",
    "langgraph.json",
    "main.py",
    "maestro/connection.py",
    "maestro/credential.py",
    "maestro/attachment.py",
    "src/agent/graph.py",
  ])("allows %s", (path) => {
    expect(sourceFileProblem(path)).toBeUndefined();
  });

  it.each([
    [".github/workflows/ci.yml", "cannot carry workflows"],
    [".GitHub/workflows/ci.yml", "cannot carry workflows"],
    [".gitignore", "cannot carry ignore rules"],
    [".npmrc", "may not ship an .npmrc"],
    [".NPMRC", "may not ship an .npmrc"],
    ["src/.npmrc", "may not ship an .npmrc"],
    ["node_modules/x/index.ts", "cannot carry node_modules"],
    ["src/node_modules/x.ts", "cannot carry node_modules"],
    ["biome.json", "tooling"],
    ["commitlint.config.mjs", "tooling"],
    ["AGENTS.md", "agent instruction"],
    ["agents.md", "agent instruction"],
    ["CLAUDE.md", "agent instruction"],
    ["docs/ARCHITECTURE.md", "cannot carry docs/"],
  ])("refuses %s by name", (path, reason) => {
    expect(sourceFileProblem(path)).toContain(reason);
  });

  it.each([
    "",
    "/etc/passwd",
    "src/node.ts",
    "src/_maestro/connection.ts",
    "src/deep/er/types.d.ts",
    "src/",
    "src//node.ts",
    "src/../package.json",
    "../package.json",
    "./package.json",
    "src/./node.ts",
    "src/.../node.ts",
    "src/.hidden/node.ts",
    "tests/.claude/x.ts",
    "fixtures/.claude/settings.json",
    "fixtures/.claude/settings.local.json",
    "fixtures/.vscode/tasks.json",
    "fixtures/.cursor/mcp.json",
    "fixtures/nested/.claude/settings.json",
    "src\\node.ts",
    "src/node.ts\n",
    "src/node\u0000.ts",
    "src/nöde.ts",
    "src/node.TS",
    "src/node.ts.exe",
    "src/node.mts",
    "src/.ts",
    "src/node.js",
    "tests/data.json",
    "fixtures/x.ts",
    "fixtures/x.yaml",
    "assets/icon.PNG",
    "assets/nested/icon.png",
    "assets/nested/coins.png",
    "assets/coins.PNG",
    "assets/coins.jpg",
    "assets/coins.png.exe",
    "assets/.png",
    "assets/a.b.png",
    "assets/co ins.png",
    "assets/coins\u0000.png",
    `assets/${"a".repeat(65)}.png`,
    "assets/README.md",
    "assets/icon.svg",
    "assets/",
    "Assets/icon.png",
    "src/assets/icon.png",
    "Package.json",
    "Project.uiproj",
    "PROJECT.UIPROJ",
    "src/project.uiproj",
    "project.uiproj/x",
    "functions/project.uiproj",
    "readme.md",
    "scripts/run.sh",
    "nodes/other/registration.yaml",
    "src/registration.yaml",
    "registration.yml",
    "registration.YAML",
    ".env",
    ".env.local",
    "package.json/x",
    "uipath-extensions.json/x",
    "uipath-extensions.JSON",
    "Uipath-Extensions.json",
    "uipath-extensions.json.bak",
    "uipath-extensions.yaml",
    "functions/uipath-extensions.json",
    "src/uipath-extensions.json",
    "maestro/node.ts",
    "maestro/connection.js",
    "maestro/nested/connection.ts",
    "functions/hello.js",
    "functions/data.json",
    "main.PY",
    "main.pyc",
    "maestro/node.py",
    "functions/hello.py",
    "tests/test_agent.py",
    "requirements.txt",
    "poetry.lock",
    "uv.toml",
    "src/uv.lock",
    "__pycache__/main.cpython-311.pyc",
  ])("refuses %j as not on the allow list", (path) => {
    expect(sourceFileProblem(path)).toBeDefined();
  });

  it("accepts every file of a source folder that uses the JSON template", () => {
    const folder = [
      "registration.yaml",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "uipath.json",
      "uipath-extensions.json",
      "functions/hello.ts",
      "maestro/connection.ts",
      "assets/icon.png",
      "README.md",
      "LICENSE",
    ];
    expect(
      folder.filter((path) => sourceFileProblem(path) !== undefined),
    ).toEqual([]);
  });

  it("accepts every file of a coded agent that uipath init writes", () => {
    const folder = [
      "registration.yaml",
      "pyproject.toml",
      "uv.lock",
      "uipath.json",
      "entry-points.json",
      "bindings.json",
      "langgraph.json",
      "uipath-extensions.json",
      "main.py",
      "maestro/connection.py",
      "assets/icon.png",
    ];
    expect(
      folder.filter((path) => sourceFileProblem(path) !== undefined),
    ).toEqual([]);
  });

  it("accepts a folder whose one icon is named by display.icon", () => {
    const folder = [
      "registration.yaml",
      "package.json",
      "uipath-extensions.json",
      "functions/hello.ts",
      "assets/coins.png",
    ];
    expect(
      folder.filter((path) => sourceFileProblem(path) !== undefined),
    ).toEqual([]);
    expect(assetsProblem(folder)).toBeUndefined();
  });

  it("names the refused path without raw control characters", () => {
    expect(sourceFileProblem("src/a\nb.sh")).toBe(
      '"src/a b.sh" is not on the source file allow list',
    );
  });
});

describe("assetsProblem", () => {
  it.each([
    [[]],
    [["package.json", "src/node.ts"]],
    [["assets/icon.png"]],
    [["assets/coins.png", "src/node.ts"]],
  ])("allows %j", (paths) => {
    expect(assetsProblem(paths)).toBeUndefined();
  });

  it.each([
    [["assets/icon.png", "assets/coins.png"], 2],
    [["assets/coins.png", "assets/other.png", "assets/third.png"], 3],
    [["assets/coins.png", "assets/README.md"], 2],
  ])(
    "refuses %j because it holds more than one file under assets/",
    (paths, found) => {
      expect(assetsProblem(paths)).toBe(
        `only one file may sit under assets/, found ${found}`,
      );
    },
  );

  it("does not count a file outside the top-level assets/ folder", () => {
    expect(
      assetsProblem(["assets/coins.png", "src/assets/other.png"]),
    ).toBeUndefined();
  });
});

describe("files that uipath-extensions new writes", () => {
  it("matches the allow list, except files that publish must leave out", async () => {
    const written = await readList();
    const outside = written.filter(
      (path) => sourceFileProblem(path) !== undefined,
    );
    expect(outside).toEqual(SCAFFOLD_ONLY_REFUSED);
  });

  it("keeps each scaffold-only file refused", () => {
    for (const path of SCAFFOLD_ONLY_REFUSED) {
      expect(sourceFileProblem(path)).toContain("is refused");
    }
  });
});
