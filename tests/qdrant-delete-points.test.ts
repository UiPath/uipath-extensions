import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(
  "nodes/uipath/connectors/qdrant/app/element/v4/scripts/deletePoints.js",
  "utf8",
);

function invoke(filter: unknown) {
  const http = vi.fn(async () => ({ status: 200, body: { result: {} } }));
  const response = runInNewContext(
    `${script}\nexecute(context)`,
    {
      context: { request: { query: { collectionName: "items" }, body: { filter } } },
      intsvc: { http },
    },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
  );
  return { http, response };
}

describe("Qdrant Delete Points filter validation", () => {
  it.each([
    ["empty except", { must: [{ key: "city", match: { except: [] } }] }],
    ["empty text", { must: [{ key: "city", match: { text: "" } }] }],
    ["empty phrase", { must: [{ key: "city", match: { phrase: "" } }] }],
  ])("rejects %s without making a request", async (_name, filter) => {
    const { http, response } = invoke(filter);
    await expect(response).resolves.toMatchObject({ status: 400 });
    expect(http).not.toHaveBeenCalled();
  });

  it("allows a non-empty match condition", async () => {
    const filter = { must: [{ key: "city", match: { text: "Paris" } }] };
    const { http, response } = invoke(filter);
    await expect(response).resolves.toMatchObject({ status: 200 });
    expect(http).toHaveBeenCalledOnce();
  });
});
