import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const extensions = "nodes/uipath/connectors";
const tables = "airtable/app/element/v4/scripts/listTables.js";
const records = "airtable/app/element/v4/objects/records/metadata.json";
const upsert = "airtable/app/element/v4/objects/upsertRecords/metadata.json";
const project = "langfuse/app/element/v4/scripts/getProject.js";
const script = (connector: string, name: string) =>
  `${connector}/app/element/v4/scripts/${name}.js`;

const reviewed = {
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
  "langfuse scores": {
    [script("langfuse", "createScore")]:
      "d18f7b4be90cd1eb6b4625c8aec34e32ee5dc542a8cb7d180a1ca6ca70e8e57f",
  },
  notion: {
    [script("notion", "createPage")]:
      "1e5314b7de9403341e1aedc11d23b4e5bbee108434a00e9b3a07c2abbc5f5476",
    [script("notion", "createRow")]:
      "84f3988c5a9c2a8816c64858b99d4b00f8d37f1b845f4df1387f0a7f7167836e",
    [script("notion", "getDataSource")]:
      "ff1d3197a3611f4bbb92b86b2726f4486f2f7e846b9b725be9476b2cba99ab7a",
    [script("notion", "getPageContent")]:
      "e13bb6d099a59c36cf39aca9e4e7bf605c4a06540e3682333fe55f142412f464",
    [script("notion", "getRow")]:
      "bbad41f2e32b53db5cc311f3512a0b3887fe9489f152df0e42c91ec251a76f9a",
    [script("notion", "listRows")]:
      "25b9b241d29afbde705166b25e442923e212a8100f46fddca006c61d415cacaf",
    [script("notion", "updatePageContent")]:
      "1b38001d0d17c22f470b1809ba9cde90e634c77bfbd7679da0ffa377fcdebe3b",
    [script("notion", "updateRow")]:
      "fa049d010994bb8a9b7eaabf688516957b4627430b64c318d27f18f68cd7449c",
  },
  qdrant: {
    [script("qdrant", "deletePoints")]:
      "afe268bebd7618a561aa0513f851314c533daff60576b5d1f640c2da4dd0bbfd",
    [script("qdrant", "upsertPoints")]:
      "5582b69409a0c20cb5367395262b35cd58d07bd43c3d2d687595cb5a4fd57a43",
  },
};

const read = (path: string) =>
  readFileSync(`${extensions}/${path}`, "utf8").replaceAll("\r\n", "\n");

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function changed(
  files: Record<string, string>,
  readFile: (path: string) => string = (path) =>
    existsSync(`${extensions}/${path}`) ? read(path) : "",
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

// Only a reviewed script can run. Never evaluate changed publisher code on a node PR.
function reviewedSource(path: string): string {
  const source = read(path);
  const digests: Record<string, string>[] = Object.values(reviewed);
  if (!digests.some((files) => files[path] === digest(source))) {
    throw new Error(`Review ${path} before updating its contract digest`);
  }
  return source;
}

type Call = { method: string; url: string; body?: unknown };
type Reply = { status?: number; body?: unknown };
type Result = { ok: boolean; status: number; body: { message: string } };

async function run(
  path: string,
  request: { query?: object; body?: object },
  reply: (call: Call) => Reply = () => ({}),
) {
  const http = vi.fn(async (call: Call) => {
    const { status = 200, body = {} } = reply(call);
    return { ok: status < 400, status, headers: {}, body };
  });
  const result: Result = await runInNewContext(
    `${reviewedSource(path)}\nexecute(context)`,
    {
      context: { request },
      intsvc: {
        http,
        decodePageToken: () => null,
        setPaginationHeaders: () => {},
      },
    },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
  );
  return { result, http };
}

function invoke(
  path: typeof tables | typeof project,
  query: Record<string, string>,
  body: unknown,
  status = 200,
) {
  const source = reviewedSource(path);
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
    expect(changed({ "gone.js": digest("reviewed") })).toEqual(["gone.js"]);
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

contract("qdrant", () => {
  const leaf = { key: "city", match: { value: "Berlin" } };
  const unsafe = Number("9007199254740993");
  const remove = (body: object) =>
    run(script("qdrant", "deletePoints"), {
      query: { collectionName: "c" },
      body,
    });
  const upsert = (id: unknown) =>
    run(script("qdrant", "upsertPoints"), {
      query: { collectionName: "c" },
      body: { points: [{ id, vector: [1] }] },
    });

  it.each([
    {},
    { must: [] },
    { must: null },
    { must: [null] },
    { must: {} },
    { must: [{}] },
    { must: [{ must: [] }] },
    { should: [], must_not: [{ should: [{}] }] },
    { min_should: null },
    { min_should: { conditions: [], min_count: 1 } },
    { must: [{ min_should: { conditions: [{}], min_count: 1 } }] },
    { should: [leaf, { must: [] }] },
    { must: [leaf, {}] },
    { must: [{ nested: { key: "items", filter: {} } }] },
    { must: { nested: { key: "items", filter: { must: [] } } } },
    { min_should: { conditions: [leaf], min_count: 0 } },
    { must: [{ key: "age", range: {} }] },
    { must: [{ key: "age", range: { gte: null, lt: null } }] },
    { must: [{ key: "age", range: { min: 10 } }] },
    { must: [{ key: "tags", values_count: { gt: null } }] },
  ])(
    "Delete Points refuses the filter %j, which holds no condition",
    async (filter) => {
      const { result, http } = await remove({ filter });
      expect(result).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining("Filter") },
      });
      expect(http).not.toHaveBeenCalled();
    },
  );

  it.each([
    { must: leaf },
    { must: [leaf], should: [] },
    { must: null, should: [leaf] },
    { must_not: [{ is_empty: { key: "city" } }] },
    { must: [{ should: [{ must_not: leaf }] }] },
    { min_should: { conditions: [leaf], min_count: 1 } },
    { must: [{ nested: { key: "items", filter: { must: [leaf] } } }] },
    { must: [{ key: "age", range: { gte: 0, lt: null } }] },
    { must: [{ key: "seen", range: { lt: "2026-01-01T00:00:00Z" } }] },
    { must: [{ key: "tags", values_count: { gt: 2 } }] },
    { must: [{ has_id: [0, 1, "1f2e3d4c-5b6a-7988-0011-223344556677"] }] },
  ])("Delete Points sends the filter %j unchanged", async (filter) => {
    const { result, http } = await remove({ filter });
    expect(result.ok).toBe(true);
    expect(http.mock.calls[0]?.[0].body).toEqual({ filter });
  });

  it.each([["city = Berlin"], [[leaf]], [[]], [5]])(
    "Delete Points refuses the filter %j next to Ids",
    async (filter) => {
      const { result, http } = await remove({ ids: [1], filter });
      expect(result).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining("Filter must be an object") },
      });
      expect(http).not.toHaveBeenCalled();
    },
  );

  it.each(["[1, 2]", { id: 1 }, 5])(
    "Delete Points refuses the Ids %j next to a filter",
    async (ids) => {
      const { result, http } = await remove({ ids, filter: { must: leaf } });
      expect(result).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining("Ids must be an array") },
      });
      expect(http).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, "", {}])(
    "Delete Points takes Ids next to the empty filter %j",
    async (filter) => {
      const ids = [0, Number.MAX_SAFE_INTEGER, "9007199254740993"];
      const { http } = await remove({ ids, filter });
      expect(http.mock.calls[0]?.[0].body).toEqual({ points: ids });
    },
  );

  it.each([unsafe, -1, 1.5])("refuses the point id %d", async (id) => {
    for (const { result, http } of [
      await remove({ ids: [1, id] }),
      await remove({ filter: { must: [{ has_id: [1, id] }] } }),
      await remove({ filter: { must_not: { must: { has_id: id } } } }),
      await upsert(id),
    ]) {
      expect(result).toMatchObject({
        status: 400,
        body: {
          message: expect.stringContaining(
            "is not a point id this connector can send exactly. Use a UUID or a whole number up to 9007199254740991.",
          ),
        },
      });
      expect(http).not.toHaveBeenCalled();
    }
  });

  it.each([0, Number.MAX_SAFE_INTEGER, "9007199254740993"])(
    "Upsert Points sends the point id %j unchanged",
    async (id) => {
      const { http } = await upsert(id);
      expect(http.mock.calls[0]?.[0].body).toEqual({
        points: [{ id, vector: [1] }],
      });
    },
  );
});

contract("langfuse scores", () => {
  const create = (body: object, config: Reply = {}) =>
    run(
      script("langfuse", "createScore"),
      { body: { name: "quality", traceId: "t1", ...body } },
      ({ method }) => (method === "GET" ? config : { status: 202 }),
    );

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
      { body: { dataType } },
    );
    expect(result.ok).toBe(true);
    expect(http).toHaveBeenCalledTimes(2);
    expect(http.mock.calls[0]?.[0]).toEqual({
      method: "GET",
      url: "/api/public/score-configs/a%2Fb",
    });
    const scores = http.mock.calls[1]?.[0].body;
    expect(scores).toMatchObject([{ value: sent, configId: "a/b" }]);
    expect(scores).not.toHaveProperty("[0].dataType");
  });

  it.each([
    ["good", { body: { dataType: "NUMERIC" } }, 400, "value is not a number"],
    ["1e999", { body: { dataType: "NUMERIC" } }, 400, "value is not a number"],
    ["2", { body: { dataType: "BOOLEAN" } }, 400, "value must be 1 or 0"],
    ["1", { status: 404 }, 404, "read the score config"],
    ["1", { status: 503 }, 503, "read the score config"],
    ["1", { body: "<html>" }, 400, "data type"],
    ["1", { body: null }, 400, "data type"],
    ["1", { body: { dataType: "NEW" } }, 400, "data type"],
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

contract("notion", () => {
  const id = "1f2e3d4c5b6a79880011223344556677";
  const dashed = "1f2e3d4c-5b6a-7988-0011-223344556677";
  const peek = "aaaaaaaabbbbccccddddeeeeeeeeeeee";
  const page = [
    ["getPageContent", "id"],
    ["updatePageContent", "id"],
    ["getRow", "id"],
    ["updateRow", "id"],
    ["createPage", "parentPageId"],
  ] as const;
  const data = [
    ["getDataSource", "id"],
    ["listRows", "dataSourceId"],
    ["createRow", "dataSourceId"],
  ] as const;

  async function target(
    [name, field]: readonly [string, string],
    value: string,
  ) {
    const input = { [field]: value };
    const { http } = await run(script("notion", name), {
      query: input,
      body: { ...input, title: "T", markdown: "M", inTrash: true },
    });
    return JSON.stringify(http.mock.calls);
  }

  it.each([...page, ...data])("%s reads the id in %s", async (...input) => {
    for (const [value, expected] of [
      [id, id],
      [dashed, dashed],
      [`https://www.notion.so/ws/Weekly-note-20261220-${id}`, id],
      [
        `https://www.notion.so/ws/Weekly-note-20261220-${dashed}//?v=${peek}`,
        dashed,
      ],
      [`https://www.notion.so/${id}?pvs=4#${peek}`, id],
      [`https://www.notion.so/${peek}/${id}`, id],
      [`collection://${id}`, id],
      [`${id} (Weekly note)`, id],
    ] as const) {
      const sent = await target(input, value);
      expect(sent, value).toContain(expected);
      expect(sent, value).not.toContain(peek);
    }
  });

  it.each(page)(
    "%s takes the page that is open in a peek",
    async (...input) => {
      for (const url of [
        `https://www.notion.so/ws/Tasks-${id}?v=${id}&p=${peek}&pm=s`,
        `https://www.notion.so/ws?p=${peek}#${id}`,
      ]) {
        const sent = await target(input, url);
        expect(sent).toContain(peek);
        expect(sent).not.toContain(id);
      }
      const other = `https://www.notion.so/${id}?p=12&xp=${peek}#?p=${peek}`;
      expect(await target(input, other)).toContain(id);
    },
  );

  it.each(data)(
    "%s ignores the page that is open in a peek",
    async (...input) => {
      const sent = await target(
        input,
        `https://www.notion.so/${id}?p=${peek}&pm=s`,
      );
      expect(sent).toContain(id);
      expect(sent).not.toContain(peek);
    },
  );
});
