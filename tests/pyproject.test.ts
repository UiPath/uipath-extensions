import { describe, expect, it } from "vitest";
import {
  pyprojectVersion,
  uvLockSourceProblems,
} from "../scripts/pyproject.ts";

describe("pyprojectVersion", () => {
  it("reads the project version", () => {
    expect(pyprojectVersion('[project]\nname = "x"\nversion = "0.1.0"\n')).toBe(
      "0.1.0",
    );
  });
  it("ignores a version in another table", () => {
    expect(
      pyprojectVersion('[tool.x]\nversion = "9.9.9"\n[project]\nname = "x"\n'),
    ).toBeUndefined();
  });
  it("gives undefined for a dynamic version", () => {
    expect(
      pyprojectVersion('[project]\nname = "x"\ndynamic = ["version"]\n'),
    ).toBeUndefined();
  });
  it("gives undefined for a version that is not a string", () => {
    expect(pyprojectVersion("[project]\nversion = 1\n")).toBeUndefined();
  });
  it("reads a single-quoted version", () => {
    expect(pyprojectVersion("[project]\nversion = '1.2.3'\n")).toBe("1.2.3");
  });
  it("reads a dotted key and an inline table", () => {
    expect(pyprojectVersion('project.version = "1.2.3"\n')).toBe("1.2.3");
    expect(pyprojectVersion('project = { version = "1.2.3" }\n')).toBe("1.2.3");
  });
  it("reads the project table that follows a multi-line string", () => {
    expect(
      pyprojectVersion(
        '[tool.x]\nnote = """\n[project]\nversion = "0.1.0"\n"""\n[project]\nversion = "9.9.9"\n',
      ),
    ).toBe("9.9.9");
  });
  it("reads a version next to a literal multi-line string", () => {
    expect(
      pyprojectVersion(`[project]\nversion = "1.0.0"\nx = '''a'''\n`),
    ).toBe("1.0.0");
  });
  it("ends the project table at an array-of-tables header", () => {
    expect(
      pyprojectVersion(
        '[project]\ndynamic = ["version"]\n[[tool.a]]\nversion = "0.1.0"\n',
      ),
    ).toBeUndefined();
  });
  it("ends the project table at a header whose quoted key holds a bracket", () => {
    const tool = '[tool."a]b"]\nversion = "9.9.9"\n';
    expect(pyprojectVersion(`[project]\nversion = "0.1.0"\n${tool}`)).toBe(
      "0.1.0",
    );
    expect(
      pyprojectVersion(`[project]\ndynamic = ["version"]\n${tool}`),
    ).toBeUndefined();
  });
  it("gives undefined for a repeated project header", () => {
    expect(
      pyprojectVersion(
        '[project]\nversion = "0.1.0"\n[tool.a]\n[project]\nname = "x"\n',
      ),
    ).toBeUndefined();
  });
  it("gives undefined for a repeated version key", () => {
    expect(
      pyprojectVersion('[project]\nversion = "0.1.0"\nversion = "9.9.9"\n'),
    ).toBeUndefined();
  });
  it("gives undefined for text that is not TOML", () => {
    expect(pyprojectVersion('[project]\nversion = "0.1.0\n')).toBeUndefined();
  });
  it("reads past a trailing comment", () => {
    expect(pyprojectVersion('[project]\nversion = "1.2.3" # pinned\n')).toBe(
      "1.2.3",
    );
  });
});

describe("uvLockSourceProblems", () => {
  const WHEEL =
    "https://files.pythonhosted.org/packages/ab/cd/x-1.0.0-py3-none-any.whl";
  const lockWith = (pkg: string) =>
    `version = 1\n\n[[package]]\nname = "x"\nversion = "1.0.0"\n${pkg}\n`;

  it.each([
    [
      "a PyPI package",
      `source = { registry = "https://pypi.org/simple" }\nwheels = [{ url = "${WHEEL}" }]`,
    ],
    ["the node itself", 'source = { virtual = "." }'],
  ])("passes %s", (_name, pkg) => {
    expect(uvLockSourceProblems(lockWith(pkg))).toEqual([]);
  });

  it("refuses a lock with no packages", () => {
    expect(uvLockSourceProblems("version = 1\n")).toEqual([
      "uv.lock has no packages",
    ]);
  });

  it("refuses the old distribution table and any other unknown key", () => {
    const lock =
      'version = 1\n\n[[distribution]]\nname = "x"\nversion = "1.0.0"\nsource = { git = "https://example.com/x.git" }\n';
    expect(uvLockSourceProblems(lock)).toEqual([
      "uv.lock has an unknown key distribution",
      "uv.lock has no packages",
    ]);
  });

  it.each([
    ["git", '{ git = "https://example.com/x.git" }'],
    ["url", '{ url = "https://example.com/x-1.0.0.tar.gz" }'],
    ["path", '{ path = "../x" }'],
    ["directory", '{ directory = "vendor/x" }'],
    ["editable", '{ editable = "../x" }'],
    ["editable node", '{ editable = "." }'],
    ["registry", '{ registry = "https://example.com/simple" }'],
  ])("refuses a %s source", (_name, source) => {
    expect(uvLockSourceProblems(lockWith(`source = ${source}`))).toEqual([
      expect.stringMatching(
        /^x@1\.0\.0: source must be https:\/\/pypi\.org\/simple, found /,
      ),
    ]);
  });

  it("refuses a package with no source", () => {
    expect(uvLockSourceProblems(lockWith(""))).toEqual([
      "x@1.0.0: source must be https://pypi.org/simple, found {}",
    ]);
  });

  it.each([
    ["sdist", 'sdist = { url = "https://example.com/x-1.0.0.tar.gz" }'],
    [
      "wheel",
      'wheels = [{ url = "https://example.com/x-1.0.0-py3-none-any.whl" }]',
    ],
  ])(
    "refuses a PyPI package whose %s is off PyPI's file host",
    (_name, files) => {
      const lock = lockWith(
        `source = { registry = "https://pypi.org/simple" }\n${files}`,
      );
      expect(uvLockSourceProblems(lock)).toEqual([
        expect.stringMatching(
          /^x@1\.0\.0: file https:\/\/example\.com\/.* is not under https:\/\/files\.pythonhosted\.org\/$/,
        ),
      ]);
    },
  );

  it("refuses a lock that is not TOML", () => {
    expect(uvLockSourceProblems("[[package]\n")).toEqual([
      "uv.lock is not valid TOML",
    ]);
  });
});
