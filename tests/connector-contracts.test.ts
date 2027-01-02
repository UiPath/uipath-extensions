import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const extensions = "nodes/uipath/connectors";
const tables = "airtable/app/element/v4/scripts/listTables.js";
const records = "airtable/app/element/v4/objects/records/metadata.json";
const upsert = "airtable/app/element/v4/objects/upsertRecords/metadata.json";
const project = "langfuse/app/element/v4/scripts/getProject.js";

const scoreScript = "langfuse/app/element/v4/scripts/createScore.js";

const reviewed = {
  "langfuse scores": {
    [scoreScript]:
      "910b0fb6c418a25a82228541e0abe3e0caaec9e584200fa521fd87c67a93d553",
  },
  airtable: {
    [tables]:
      "5f0160123b502a2c6f8e0f91002b91c802fd2a638d53be51ca19fcabba24c1ad",
    [records]:
      "c3164ad9f928d096eadcbeec5b6a9c435f6895c4ad999bdd895a4d044d941efd",
    [upsert]:
      "1677ef01a88471067be2a6c3368b1ae6223e0001feb208e93c40d0e42b9ed365",
  },
  langfuse: {
    [project]:
      "ec1b30f97476bc1e0d68726381a0dc2467daf6970b16f1f696db8a4fb94b657b",
  },
};

const read = (path: string) =>
  readFileSync(`${extensions}/${path}`, "utf8").replaceAll("\r\n", "\n");

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function changed(
  files: Record<string, string>,
  readFile: (path: string) => string = read,
): string[] {
  return Object.entries(files)
    .filter(([path, sha]) => digest(readFile(path)) !== sha)
    .map(([path]) => path);
}

// classifySource in scripts/select.ts lets a node pull request touch only its
// own folder, so it cannot update a digest here. Failing on a changed file would
// block every pull request until a maintainer updates the digest.
function contract(name: keyof typeof reviewed, body: () => void) {
  const pending = changed(reviewed[name]);
  if (pending.length === 0) {
    describe(`${name} contract`, body);
    return;
  }
  const message = pauseMessage(name, pending);
  console.warn(message);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, message);
}

function pauseMessage(name: keyof typeof reviewed, pending: string[]): string {
  const files = pending.map((path) => `- \`${extensions}/${path}\``);
  return [
    `### Connector contract paused for ${name}`,
    "",
    "Behavioral tests did not run. Review the changed files, then update the contract and digests in a separate PR.",
    "",
    ...files,
    "",
    "",
  ].join("\n");
}

function invoke(
  path: typeof tables | typeof project,
  query: Record<string, string>,
  body: unknown,
  status = 200,
) {
  const source = read(path);
  const sha =
    path === tables ? reviewed.airtable[tables] : reviewed.langfuse[project];
  // Only the two reviewed scripts can run. Never evaluate changed publisher code on a node PR.
  if (digest(source) !== sha) {
    throw new Error(`Review ${path} before updating its contract digest`);
  }
  const http = vi.fn(async () => ({
    ok: status < 400,
    status,
    body,
    headers: { "retry-after": "30" },
  }));
  const response: Promise<unknown> = runInNewContext(
    `${source}\nexecute(context)`,
    {
      context: { request: { query } },
      intsvc: { http },
    },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
  );
  return { http, response };
}

function preservesProviderStatus(path: typeof tables | typeof project) {
  it.each([401, 403, 429])(
    `${path} preserves provider status %i`,
    async (status) => {
      const { response } = invoke(path, { baseId: "appEast" }, {}, status);
      await expect(response).resolves.toMatchObject({
        ok: false,
        status,
        body: { message: expect.any(String) },
        ...(status === 429 ? { headers: { "retry-after": "30" } } : {}),
      });
    },
  );
}

describe("reviewed digests", () => {
  it("names the paused contract and only the files that need review", () => {
    const pending = changed(
      { [tables]: digest("original"), [records]: digest("same") },
      (path) => (path === tables ? "changed" : "same"),
    );
    const message = pauseMessage("airtable", pending);
    expect(message).toContain("Connector contract paused for airtable");
    expect(message).toContain(`${extensions}/${tables}`);
    expect(message).not.toContain(records);
  });

  it("lists only the files whose bytes differ from their reviewed digest", () => {
    const files = { "a.js": digest("reviewed"), "b.js": digest("reviewed") };
    const edited = (path: string) => (path === "b.js" ? "edited" : "reviewed");
    expect(changed(files, () => "reviewed")).toEqual([]);
    expect(changed(files, edited)).toEqual(["b.js"]);
  });
});

contract("langfuse scores", () => {
  type Call = { method: string; url: string; body?: unknown };
  async function create(
    body: object,
    config: { status?: number; body?: unknown } = {},
  ) {
    const source = read(scoreScript);
    expect(digest(source)).toBe(reviewed["langfuse scores"][scoreScript]);
    const http = vi.fn(async ({ method }: Call) => {
      const { status = 200, body = {} } =
        method === "GET" ? config : { status: 202 };
      return { ok: status < 400, status, headers: {}, body };
    });
    const result: { ok: boolean; status: number; body: unknown } =
      await runInNewContext(
        `${source}\nexecute(context)`,
        {
          context: {
            request: { body: { name: "quality", traceId: "t1", ...body } },
          },
          intsvc: { http },
        },
        {
          timeout: 1000,
          contextCodeGeneration: { strings: false, wasm: false },
        },
      );
    return { result, http };
  }

  it("uses the configured name and bounds for numeric scores", async () => {
    const config = {
      body: {
        id: "cfg",
        name: "Quality",
        dataType: "NUMERIC",
        minValue: 0,
        maxValue: 1,
      },
    };
    const body = { configId: "cfg", name: "old name", traceId: "trace" };
    const { result, http } = await create({ ...body, value: "0.8" }, config);
    const expected = { name: "Quality", value: 0.8, dataType: "NUMERIC" };
    expect(result).toMatchObject({ ok: true, body: expected });
    expect(http).toHaveBeenCalledTimes(2);
    expect(http).toHaveBeenLastCalledWith({
      method: "POST",
      url: "/api/public/scores",
      body: [expect.objectContaining({ ...expected, configId: "cfg" })],
    });
    for (const value of ["2", "-1"]) {
      const failed = await create({ ...body, value }, config);
      expect(failed.result).toMatchObject({ ok: false, status: 400 });
      expect(failed.http).toHaveBeenCalledTimes(1);
    }
  });

  it("uses the config name when the caller omits name", async () => {
    const { result } = await create(
      { name: undefined, value: "1", configId: "cfg" },
      { body: { name: "Quality", dataType: "NUMERIC" } },
    );
    expect(result).toMatchObject({ ok: true, body: { name: "Quality" } });
  });

  it.each([
    ["NUMERIC", "0.8", 0.8],
    ["NUMERIC", 3, 3],
    ["BOOLEAN", "true", 1],
    ["BOOLEAN", "false", 0],
    ["BOOLEAN", "0", 0],
    ["BOOLEAN", false, 0],
    ["CATEGORICAL", "1", "1"],
    ["CATEGORICAL", 1, "1"],
    ["TEXT", "true", "true"],
  ])("sends a %s config score %j as %j", async (dataType, value, sent) => {
    const { result, http } = await create(
      { value, configId: "a/b" },
      {
        body: {
          name: "quality",
          dataType,
          categories: [{ label: "1", value: 1 }],
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(http).toHaveBeenCalledTimes(2);
    expect(http.mock.calls[0]?.[0]).toEqual({
      method: "GET",
      url: "/api/public/score-configs/a%2Fb",
    });
    const scores = http.mock.calls[1]?.[0].body;
    expect(scores).toMatchObject([{ value: sent, configId: "a/b" }]);
    expect(scores).toHaveProperty("[0].dataType", dataType);
  });

  it.each([
    [
      "good",
      { body: { name: "quality", dataType: "NUMERIC" } },
      400,
      "value is not a number",
    ],
    [
      "1e999",
      { body: { name: "quality", dataType: "NUMERIC" } },
      400,
      "value is not a number",
    ],
    [
      "2",
      { body: { name: "quality", dataType: "BOOLEAN" } },
      400,
      "value must be 1 or 0",
    ],
    ["1", { status: 404 }, 404, "no score config"],
    ["1", { status: 503 }, 503, "read the score config"],
    [
      "unknown",
      {
        body: {
          name: "quality",
          dataType: "CATEGORICAL",
          categories: [{ label: "good", value: 1 }],
        },
      },
      400,
      "value must match a category",
    ],
    ["1", { body: "<html>" }, 400, "no name"],
    ["1", { body: null }, 400, "no name"],
    ["1", { body: { name: "quality", dataType: "NEW" } }, 400, "data type"],
  ])(
    "writes no score for %j with the config answer %j",
    async (value, config, status, message) => {
      const { result, http } = await create({ value, configId: "c1" }, config);
      expect(result).toMatchObject({
        ok: false,
        status,
        body: { message: expect.stringContaining(message) },
      });
      expect(http).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [{ value: "0.8", configId: "c1", dataType: "NUMERIC" }, 0.8],
    [{ value: "1", configId: "c1", dataType: "CATEGORICAL" }, "1"],
    [{ value: "0.8" }, 0.8],
    [{ value: "true" }, 1],
    [{ value: "good" }, "good"],
  ])("reads no config for %j", async (body, value) => {
    const { http } = await create(body);
    expect(http).toHaveBeenCalledTimes(1);
    expect(http.mock.calls[0]?.[0].body).toMatchObject([{ value }]);
  });
});

contract("airtable", () => {
  it.each([records, upsert])(
    "binds the selected base and its tables to the pickers of each %s operation",
    (path) => {
      const methods = Object.values<{ parameters: { name: string }[] }>(
        JSON.parse(read(path)).metadata.method,
      );
      expect(methods.length).toBeGreaterThan(0);
      for (const { parameters } of methods) {
        expect(parameters.find((p) => p.name === "baseId")).toMatchObject({
          reference: {
            scriptRef: "listBases",
            lookupValue: "value",
            lookupNames: ["name"],
          },
        });
        expect(parameters.find((p) => p.name === "tableId")).toMatchObject({
          reference: {
            scriptRef: "listTables",
            lookupValue: "value",
            lookupNames: ["name"],
            query: { baseId: "{baseId}" },
          },
        });
      }
    },
  );

  it.each(["appEast", "appWest"])(
    "maps tables from %s to independent picker options",
    async (baseId) => {
      const id = `tbl${baseId}`;
      const { http, response } = invoke(
        tables,
        { baseId },
        { tables: [{ id, name: "Orders" }] },
      );
      await expect(response).resolves.toMatchObject({
        status: 200,
        body: [{ value: id, name: `Orders (${id})` }],
      });
      expect(http).toHaveBeenCalledExactlyOnceWith({
        method: "GET",
        url: `/meta/bases/${baseId}/tables`,
      });
    },
  );

  it("rejects an empty base before making a request", async () => {
    const { http, response } = invoke(tables, {}, {});
    await expect(response).resolves.toMatchObject({
      status: 400,
      body: { message: "Base is required." },
    });
    expect(http).not.toHaveBeenCalled();
  });

  preservesProviderStatus(tables);
});

contract("langfuse", () => {
  it("returns a Langfuse project object for downstream field access", async () => {
    const item = { id: "p1", name: "QA" };
    const { http, response } = invoke(project, {}, { data: [item] });
    await expect(response).resolves.toMatchObject({ status: 200, body: item });
    expect(http).toHaveBeenCalledExactlyOnceWith({
      method: "GET",
      url: "/api/public/projects",
    });
  });

  it("reports an empty Langfuse project list", async () => {
    await expect(
      invoke(project, {}, { data: [] }).response,
    ).resolves.toMatchObject({ status: 404, ok: false });
  });

  preservesProviderStatus(project);
});
