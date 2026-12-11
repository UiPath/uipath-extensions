import { describe, expect, it } from "vitest";
import { pyprojectVersion } from "../scripts/pyproject.ts";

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
