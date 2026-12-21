import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { UnreadableNupkgError } from "../scripts/display.ts";
import {
  isKind,
  KINDS,
  kindFromOperate,
  readNupkgRuntime,
  resolveNodeKind,
  runtimeProblem,
} from "../scripts/kind.ts";
import { zipOf } from "./helpers/nupkg.ts";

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
  const dirs: string[] = [];
  afterAll(() =>
    Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))),
  );

  async function nupkgWith(operate: string | undefined): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "kind-"));
    dirs.push(dir);
    const path = join(dir, "x.nupkg");
    await writeFile(
      path,
      zipOf(
        operate === undefined
          ? { "a.nuspec": "<package/>" }
          : { "a.nuspec": "<package/>", "content/operate.json": operate },
      ),
    );
    return path;
  }

  it("returns undefined when the nupkg has no operate.json", async () => {
    expect(await readNupkgRuntime(await nupkgWith(undefined))).toBeUndefined();
  });

  it("reads the kind and a string targetRuntime", async () => {
    const operate = JSON.stringify({
      contentType: "function",
      targetRuntime: "python",
    });
    expect(await readNupkgRuntime(await nupkgWith(operate))).toEqual({
      kind: "function",
      targetRuntime: "python",
    });
  });

  it("throws UnreadableNupkgError for an archive the gate library refuses", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kind-"));
    dirs.push(dir);
    const path = join(dir, "x.nupkg");
    await writeFile(
      path,
      zipOf({
        "a.nuspec": "<package/>",
        "readme.txt": "a",
        "content/readme.txt": "b",
        "content/operate.json": JSON.stringify({ contentType: "function" }),
      }),
    );
    const read = readNupkgRuntime(path);
    await expect(read).rejects.toBeInstanceOf(UnreadableNupkgError);
    await expect(read).rejects.toThrow(
      'cannot read the nupkg, entry "content/readme.txt" collides with another entry once the content/ prefix is removed',
    );
  });

  it("drops a targetRuntime that is not a string", async () => {
    const operate = JSON.stringify({
      contentType: "function",
      targetRuntime: 3,
    });
    expect(await readNupkgRuntime(await nupkgWith(operate))).toEqual({
      kind: "function",
    });
  });
});
