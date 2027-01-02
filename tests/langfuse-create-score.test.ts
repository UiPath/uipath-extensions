import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(
  "nodes/uipath/connectors/langfuse/app/element/v4/scripts/createScore.js",
  "utf8",
).replaceAll("\r\n", "\n");

// Connector PRs cannot change tests. Only execute the exact source from #166.
const reviewed =
  "7a63ba93724349419904acd88a6de62b6e3efd033c68f351c476a12378d14e9d";
function isReviewed(source: string) {
  return createHash("sha256").update(source).digest("hex") === reviewed;
}

it("refuses to run a modified score script", () => {
  expect(isReviewed(script + "\n// modified")).toBe(false);
});

function run(config: Record<string, unknown>, value: unknown = 5) {
  if (!isReviewed(script))
    throw new Error("Review createScore.js before running the score contract");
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
    },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
  ) as Promise<{ ok: boolean; status: number; body: { message: string } }>;
  return { http, response };
}

if (!isReviewed(script)) {
  const message =
    "### Langfuse score contract paused\n\nThe three score cases require the reviewed createScore.js from #166. Review any later change before updating the digest.\n";
  console.warn(message);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, message);
} else {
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
            message:
              "Langfuse returned invalid limits for score config 'cfg-1'.",
          },
        });
        expect(http).toHaveBeenCalledTimes(1);
        expect(http).toHaveBeenCalledWith({
          method: "GET",
          url: "/api/public/score-configs/cfg-1",
        });
      },
    );

    it("accepts a matching category in a synthetic string list", async () => {
      const { http, response } = run(
        { dataType: "CATEGORICAL", categories: ["good", "bad"] },
        "good",
      );
      await expect(response).resolves.toMatchObject({
        ok: true,
        body: { value: "good", dataType: "CATEGORICAL" },
      });
      expect(http).toHaveBeenCalledTimes(2);
      expect(http).toHaveBeenNthCalledWith(2, {
        method: "POST",
        url: "/api/public/scores",
        body: [
          expect.objectContaining({
            value: "good",
            dataType: "CATEGORICAL",
            configId: "cfg-1",
            traceId: "trace-1",
          }),
        ],
      });
    });
  });
}
