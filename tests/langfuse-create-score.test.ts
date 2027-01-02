import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(
  "nodes/uipath/connectors/langfuse/app/element/v4/scripts/createScore.js",
  "utf8",
);

function run(config: Record<string, unknown>, value: unknown = 5) {
  const http = vi.fn(async ({ method }: { method: string }) =>
    method === "GET"
      ? {
          ok: true,
          status: 200,
          body: { name: "quality", dataType: "NUMERIC", ...config },
          headers: {},
        }
      : { ok: true, status: 202, body: {}, headers: {} },
  );
  const response = runInNewContext(
    `${script}\nexecute(context)`,
    {
      context: {
        request: { body: { configId: "cfg-1", value, traceId: "trace-1" } },
      },
      intsvc: { http },
      Number,
      String,
      Math,
      JSON,
    },
    { timeout: 1000 },
  ) as Promise<{ ok: boolean; status: number; body: { message: string } }>;
  return { http, response };
}

describe("Langfuse score config limits", () => {
  it.each([
    ["minimum", { minValue: Number.NaN }],
    ["maximum", { maxValue: Number.POSITIVE_INFINITY }],
  ])(
    "rejects a non-finite %s bound before creating a score",
    async (_label, bound) => {
      const { http, response } = run(bound);
      await expect(response).resolves.toMatchObject({
        ok: false,
        status: 400,
        body: {
          message: "Langfuse returned invalid limits for score config 'cfg-1'.",
        },
      });
      expect(http).toHaveBeenCalledTimes(1);
      expect(http).toHaveBeenCalledWith({
        method: "GET",
        url: "/api/public/score-configs/cfg-1",
      });
    },
  );

  it("accepts a categorical value from the string categories returned by Langfuse", async () => {
    const { http, response } = run(
      { dataType: "CATEGORICAL", categories: ["good", "bad"] },
      "good",
    );
    await expect(response).resolves.toMatchObject({
      ok: true,
      body: { value: "good", dataType: "CATEGORICAL" },
    });
    expect(http).toHaveBeenCalledTimes(2);
  });
});
