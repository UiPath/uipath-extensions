import { describe, expect, it } from "vitest";
import type { Run } from "../scripts/exec.ts";
import {
  isKind,
  KINDS,
  kindFromOperate,
  readNupkgRuntime,
  resolveNodeKind,
  runtimeProblem,
} from "../scripts/kind.ts";

describe("kindFromOperate", () => {
  it.each(KINDS)("reads the %s content type", (kind) => {
    expect(kindFromOperate({ contentType: kind })).toBe(kind);
  });

  it.each([["Function"], ["process"], [""], [undefined], [7]])(
    "refuses the content type %j",
    (contentType) => {
      expect(() => kindFromOperate({ contentType })).toThrow(
        "is not one of function, agent",
      );
    },
  );

  it("accepts only the listed kinds in isKind", () => {
    expect(isKind("function")).toBe(true);
    expect(isKind("connector")).toBe(false);
    expect(isKind("package")).toBe(false);
  });
});

describe("resolveNodeKind", () => {
  it("declared function with pyproject resolves python", () => {
    expect(resolveNodeKind(["pyproject.toml"], "function")).toEqual({
      kind: "function",
      language: "python",
    });
  });

  it("undeclared pyproject stays agent", () => {
    expect(resolveNodeKind(["pyproject.toml"], undefined)).toEqual({
      kind: "agent",
      language: "python",
    });
    expect(resolveNodeKind(["package.json"], undefined)).toEqual({
      kind: "function",
      language: "node",
    });
  });

  it("both package.json and pyproject.toml throws", () => {
    for (const declared of [undefined, "function", "agent"] as const) {
      expect(() =>
        resolveNodeKind(["package.json", "pyproject.toml"], declared),
      ).toThrow("only one");
    }
  });

  it("refuses an agent on package.json and a connector without its element", () => {
    expect(() => resolveNodeKind(["package.json"], "agent")).toThrow("agent");
    expect(() => resolveNodeKind(["package.json"], "connector")).toThrow(
      "connector",
    );
    expect(resolveNodeKind(["app/element/element.json"], "connector")).toEqual({
      kind: "connector",
    });
  });
});

describe("runtimeProblem", () => {
  const py = { kind: "function", language: "python" } as const;
  const js = { kind: "function", language: "node" } as const;

  it("stops on kind mismatch", () => {
    expect(runtimeProblem(js, { kind: "agent" })).toContain("agent");
    expect(
      runtimeProblem(
        { kind: "agent", language: "python" },
        { kind: "function" },
      ),
    ).toContain("function");
  });

  it("python function needs targetRuntime python", () => {
    expect(
      runtimeProblem(py, { kind: "function", targetRuntime: "python" }),
    ).toBeUndefined();
    expect(
      runtimeProblem(py, { kind: "function", targetRuntime: "javascript" }),
    ).toContain("python");
    expect(runtimeProblem(py, undefined)).toContain("python");
  });

  it("node function needs javascript or no operate.json", () => {
    expect(runtimeProblem(js, undefined)).toBeUndefined();
    expect(
      runtimeProblem(js, { kind: "function", targetRuntime: "javascript" }),
    ).toBeUndefined();
    expect(
      runtimeProblem(js, { kind: "function", targetRuntime: "python" }),
    ).toContain("javascript");
  });

  it("agent needs an agent nupkg", () => {
    expect(
      runtimeProblem({ kind: "agent", language: "python" }, { kind: "agent" }),
    ).toBeUndefined();
  });
});

describe("readNupkgRuntime", () => {
  const runWith =
    (operate: string | undefined): Run =>
    async (_command, args) =>
      args[0] === "-Z1"
        ? {
            code: 0,
            stdout:
              operate === undefined ? "a.nuspec\n" : "content/operate.json\n",
            stderr: "",
          }
        : { code: 0, stdout: operate ?? "", stderr: "" };

  it("returns undefined when the nupkg has no operate.json", async () => {
    expect(
      await readNupkgRuntime(runWith(undefined), "x.nupkg"),
    ).toBeUndefined();
  });

  it("reads the kind and a string targetRuntime", async () => {
    const operate = JSON.stringify({
      contentType: "function",
      targetRuntime: "python",
    });
    expect(await readNupkgRuntime(runWith(operate), "x.nupkg")).toEqual({
      kind: "function",
      targetRuntime: "python",
    });
  });

  it("drops a targetRuntime that is not a string", async () => {
    const operate = JSON.stringify({
      contentType: "function",
      targetRuntime: 3,
    });
    expect(await readNupkgRuntime(runWith(operate), "x.nupkg")).toEqual({
      kind: "function",
    });
  });
});
