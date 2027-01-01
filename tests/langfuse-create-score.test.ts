import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(
  "nodes/uipath/connectors/langfuse/app/element/v4/scripts/createScore.js",
  "utf8",
);

function invoke(dataType: string, categories: string[] = [], omitName = false) {
  const http = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: { id: "config-id", name: "quality", dataType, categories },
      headers: {},
    })
    .mockResolvedValueOnce({ ok: true, status: 202, body: {}, headers: {} });
  const response = runInNewContext(`${source}\nexecute(context)`, {
    context: {
      request: {
        body: {
          ...(omitName ? {} : { name: "ignored" }),
          value: "1",
          traceId: "trace-id",
          configId: "config-id",
        },
      },
    },
    intsvc: { http },
  });
  return { http, response };
}

describe("Langfuse Create Score config response", () => {
  it.each([
    ["NUMERIC", 1],
    ["BOOLEAN", 1],
  ])(
    "reads a direct %s config response and converts its value",
    async (dataType, value) => {
      const { http, response } = invoke(dataType);
      await expect(response).resolves.toMatchObject({
        ok: true,
        body: { dataType, value },
      });
      expect(http).toHaveBeenNthCalledWith(1, {
        method: "GET",
        url: "/api/public/score-configs/config-id",
      });
    },
  );

  it("matches categorical text against categories", async () => {
    const { response } = invoke("CATEGORICAL", ["1"]);
    await expect(response).resolves.toMatchObject({
      ok: true,
      body: { dataType: "CATEGORICAL", value: "1", name: "quality" },
    });
  });

  it("uses the config name when the caller omits name", async () => {
    const { response } = invoke("NUMERIC", [], true);
    await expect(response).resolves.toMatchObject({
      ok: true,
      body: { dataType: "NUMERIC", value: 1, name: "quality" },
    });
  });

  it("rejects text that is not a category label", async () => {
    const { http, response } = invoke("CATEGORICAL", ["good"]);
    await expect(response).resolves.toMatchObject({ ok: false, status: 400 });
    expect(http).toHaveBeenCalledTimes(1);
  });
});
