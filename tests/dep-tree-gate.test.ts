import { stat } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRegistryClient,
  fetchJson,
  packumentUrl,
  versionUrl,
} from "../scripts/dep-tree-gate.ts";
import type { ExecResult, Run } from "../scripts/exec.ts";

const unusedRun: Run = async () => {
  throw new Error("run must not be called");
};

function fakeJson(docs: Record<string, unknown>) {
  const urls: string[] = [];
  return {
    urls,
    getJson: async (url: string) => {
      urls.push(url);
      return docs[url];
    },
  };
}

describe("urls", () => {
  it("encodes the slash of a scoped package", () => {
    expect(packumentUrl("@uipath/sdk")).toBe(
      "https://registry.npmjs.org/@uipath%2fsdk",
    );
    expect(versionUrl("left-pad", "1.3.0")).toBe(
      "https://registry.npmjs.org/left-pad/1.3.0",
    );
  });

  it("accepts a legacy package name with capital letters", () => {
    expect(packumentUrl("JSONStream")).toBe(
      "https://registry.npmjs.org/JSONStream",
    );
    expect(packumentUrl("@Scope/Select2")).toBe(
      "https://registry.npmjs.org/@Scope%2fSelect2",
    );
  });

  it("refuses names and versions that could change the URL", () => {
    for (const name of ["Up Per", "../x", "a/b", "x?y"]) {
      expect(() => packumentUrl(name)).toThrow("invalid package name");
    }
    for (const version of ["1.0.0/../x", "1.0.0?x"]) {
      expect(() => versionUrl("left-pad", version)).toThrow("invalid version");
    }
  });
});

describe("registry lookups", () => {
  const url = "https://registry.npmjs.org/left-pad/1.3.0";

  it("reads the published integrity", async () => {
    const { getJson } = fakeJson({
      [url]: { dist: { integrity: "sha512-x" } },
    });
    expect(
      await createRegistryClient(unusedRun, getJson).integrity(
        "left-pad",
        "1.3.0",
      ),
    ).toBe("sha512-x");
  });

  it("answers undefined for a version the registry does not know", async () => {
    const { getJson } = fakeJson({});
    const client = createRegistryClient(unusedRun, getJson);
    expect(await client.integrity("left-pad", "9.9.9")).toBeUndefined();
    expect(await client.installScripts("left-pad", "9.9.9")).toBeUndefined();
  });

  it("reads the publish time and fetches each packument once", async () => {
    const { getJson, urls } = fakeJson({
      "https://registry.npmjs.org/left-pad": {
        time: {
          "1.3.0": "2026-01-01T00:00:00.000Z",
          "1.2.0": "2025-01-01T00:00:00.000Z",
        },
      },
    });
    const client = createRegistryClient(unusedRun, getJson);
    expect(await client.publishedAt("left-pad", "1.3.0")).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    expect(await client.publishedAt("left-pad", "1.2.0")).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(await client.publishedAt("left-pad", "0.0.1")).toBeUndefined();
    expect(urls).toEqual(["https://registry.npmjs.org/left-pad"]);
  });

  it.each([
    ["hasInstallScript", { hasInstallScript: true }, true],
    ["a postinstall script", { scripts: { postinstall: "node x.js" } }, true],
    ["a preinstall script", { scripts: { preinstall: "x" } }, true],
    ["an install script", { scripts: { install: "x" } }, true],
    [
      "only build and test scripts",
      { scripts: { build: "tsc", test: "vitest" } },
      false,
    ],
    ["no scripts", {}, false],
  ])("reports install scripts for %s", async (_label, doc, expected) => {
    const { getJson } = fakeJson({ [url]: doc });
    expect(
      await createRegistryClient(unusedRun, getJson).installScripts(
        "left-pad",
        "1.3.0",
      ),
    ).toBe(expected);
  });
});

describe("auditSignatures", () => {
  const audit = (result: ExecResult) => {
    const calls: { argv: string[]; cwd: string | undefined }[] = [];
    const run: Run = async (_command, argv, options) => {
      calls.push({ argv, cwd: options?.cwd });
      return result;
    };
    return { run, calls };
  };

  it("passes on a zero exit", async () => {
    const { run, calls } = audit({ code: 0, stdout: "", stderr: "" });
    expect(
      await createRegistryClient(run).auditSignatures("/work/pkg"),
    ).toEqual({ ok: true, problems: [] });
    expect(calls).toEqual([
      { argv: ["audit", "signatures"], cwd: "/work/pkg" },
    ]);
  });

  it("returns at most ten non-empty lines as problems", async () => {
    const lines = Array.from({ length: 14 }, (_, i) => `  problem ${i}  `).join(
      "\n\n",
    );
    const { run } = audit({ code: 1, stdout: lines, stderr: "extra" });
    const verdict =
      await createRegistryClient(run).auditSignatures("/work/pkg");
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toHaveLength(10);
    expect(verdict.problems[0]).toBe("problem 0");
  });
});

describe("tarballDiff", () => {
  it("runs npm diff for the two versions in a scratch directory", async () => {
    let seen: { argv: string[]; cwd: string | undefined } | undefined;
    const run: Run = async (_command, argv, options) => {
      seen = { argv, cwd: options?.cwd };
      return { code: 0, stdout: "diff text", stderr: "" };
    };
    expect(
      await createRegistryClient(run).tarballDiff("left-pad", "1.2.0", "1.3.0"),
    ).toBe("diff text");
    expect(seen?.argv).toEqual([
      "diff",
      "--no-color",
      "--diff=left-pad@1.2.0",
      "--diff=left-pad@1.3.0",
    ]);
    await expect(stat(seen?.cwd ?? "")).rejects.toThrow();
  });

  it("throws the last stderr line when npm diff fails", async () => {
    const run: Run = async () => ({
      code: 1,
      stdout: "",
      stderr: "first\nE404 not found\n",
    });
    await expect(
      createRegistryClient(run).tarballDiff("left-pad", "1.2.0", "1.3.0"),
    ).rejects.toThrow("E404 not found");
  });
});

describe("input validation", () => {
  const idle = () => {
    const run = vi.fn();
    const getJson = vi.fn();
    return { run, getJson, client: createRegistryClient(run, getJson) };
  };

  it.each(["..", ".", "-1", "1.0.0 --foo", "1/../x"])(
    "refuses version %j before any request or command",
    async (version) => {
      const { run, getJson, client } = idle();
      expect(() => versionUrl("left-pad", version)).toThrow("invalid version");
      await expect(client.integrity("left-pad", version)).rejects.toThrow(
        "invalid version",
      );
      await expect(
        client.tarballDiff("left-pad", "1.0.0", version),
      ).rejects.toThrow("invalid version");
      expect(run).not.toHaveBeenCalled();
      expect(getJson).not.toHaveBeenCalled();
    },
  );

  it.each(["a/b", "..", "../x"])(
    "tarballDiff refuses name %j before any command",
    async (name) => {
      const { run, getJson, client } = idle();
      await expect(client.tarballDiff(name, "1.0.0", "1.0.1")).rejects.toThrow(
        "invalid package name",
      );
      expect(run).not.toHaveBeenCalled();
      expect(getJson).not.toHaveBeenCalled();
    },
  );
});

describe("fetchJson", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const reply = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status });

  function stubFetch(...steps: (Response | Error)[]) {
    const fetchStub = vi.fn(async () => {
      const step = steps.shift();
      if (step instanceof Error) throw step;
      return step ?? reply(200);
    });
    vi.stubGlobal("fetch", fetchStub);
    return fetchStub;
  }

  it("retries 429, 5xx and network errors with a growing delay", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const fetchStub = stubFetch(
      reply(503),
      new TypeError("fetch failed"),
      reply(429),
      reply(200, { ok: true }),
    );
    const result = fetchJson("https://registry.npmjs.org/x");
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchStub).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchStub).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchStub).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4000);
    await expect(result).resolves.toEqual({ ok: true });
    expect(fetchStub).toHaveBeenCalledTimes(4);
  });

  const brokenBody = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("terminated"));
        },
      }),
      { status: 200 },
    );

  it("retries when the body disconnects after the headers arrive", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const fetchStub = stubFetch(brokenBody(), reply(200, { ok: true }));
    const result = fetchJson("https://registry.npmjs.org/x");
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toEqual({ ok: true });
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("gives up when the body keeps failing and reports the body error", async () => {
    vi.useFakeTimers();
    const fetchStub = stubFetch(brokenBody(), brokenBody(), brokenBody());
    const result = fetchJson("https://registry.npmjs.org/x", { retries: 2 });
    const settled = expect(result).rejects.toThrow("terminated");
    await vi.advanceTimersByTimeAsync(5000);
    await settled;
    expect(fetchStub).toHaveBeenCalledTimes(3);
  });

  it("gives up after the retry count and reports the last status", async () => {
    vi.useFakeTimers();
    const fetchStub = stubFetch(reply(500), reply(502), reply(503));
    const result = fetchJson("https://registry.npmjs.org/x", { retries: 2 });
    const settled = expect(result).rejects.toThrow("answered 503");
    await vi.advanceTimersByTimeAsync(5000);
    await settled;
    expect(fetchStub).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 404 or a client error", async () => {
    const missing = stubFetch(reply(404));
    await expect(fetchJson("https://registry.npmjs.org/x")).resolves.toBe(
      undefined,
    );
    expect(missing).toHaveBeenCalledTimes(1);
    const denied = stubFetch(reply(403));
    await expect(fetchJson("https://registry.npmjs.org/x")).rejects.toThrow(
      "answered 403",
    );
    expect(denied).toHaveBeenCalledTimes(1);
  });
});
