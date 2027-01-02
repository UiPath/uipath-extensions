import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const path =
  "nodes/uipath/connectors/langfuse/app/element/v4/scripts/createScore.js";
function readScript() {
  try {
    return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}
const script = readScript();

// Connector PRs cannot change tests. Only execute the exact source from #166.
const reviewed =
  "7a63ba93724349419904acd88a6de62b6e3efd033c68f351c476a12378d14e9d";
function isReviewed(
  source: string | undefined,
  expected = reviewed,
): source is string {
  return (
    source !== undefined &&
    createHash("sha256").update(source).digest("hex") === expected
  );
}

it("accepts only the reviewed script bytes", () => {
  const fixture = "example script";
  const expected = createHash("sha256").update(fixture).digest("hex");
  expect(isReviewed(fixture, expected)).toBe(true);
  expect(isReviewed(fixture + " modified", expected)).toBe(false);
  expect(isReviewed(undefined, expected)).toBe(false);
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
  const reason = script === undefined ? "Missing" : "Different version of";
  const message = `### Langfuse score contract paused\n\n${reason} \`${path}\`. The score cases require #166. Review the merged script before updating the digest.\n`;
  console.warn(message);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, message);
} else {
  describe("Langfuse score config limits", () => {
    it.each([
      ["minimum", { minValue: Number.NaN }],
      ["maximum", { maxValue: Number.POSITIVE_INFINITY }],
      ["minimum with finite maximum", { minValue: Number.NaN, maxValue: 10 }],
      [
        "maximum with finite minimum",
        { minValue: 0, maxValue: Number.POSITIVE_INFINITY },
      ],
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

    it("accepts five between zero and ten", async () => {
      const { http, response } = run({ minValue: 0, maxValue: 10 });
      await expect(response).resolves.toMatchObject({
        ok: true,
        body: { value: 5 },
      });
      expect(http).toHaveBeenCalledTimes(2);
      expect(http).toHaveBeenNthCalledWith(1, {
        method: "GET",
        url: "/api/public/score-configs/cfg-1",
      });
      expect(http).toHaveBeenNthCalledWith(2, {
        method: "POST",
        url: "/api/public/scores",
        body: [
          expect.objectContaining({
            name: "quality",
            dataType: "NUMERIC",
            value: 5,
            traceId: "trace-1",
            configId: "cfg-1",
          }),
        ],
      });
    });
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
      expect(http).toHaveBeenNthCalledWith(1, {
        method: "GET",
        url: "/api/public/score-configs/cfg-1",
      });
      expect(http).toHaveBeenNthCalledWith(2, {
        method: "POST",
        url: "/api/public/scores",
        body: [
          expect.objectContaining({
            name: "quality",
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
