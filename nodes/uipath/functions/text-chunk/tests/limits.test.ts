import assert from "node:assert/strict";
import { test } from "node:test";
import { FunctionError } from "@uipath/coded-functions-js-sdk";
import textChunk, * as module from "../functions/text-chunk.ts";

const ctx = {} as never;

async function failure(input: { text: string; maxChars?: number; overlap?: number }): Promise<FunctionError> {
  try {
    await textChunk.handler(input, ctx);
  } catch (error) {
    assert.ok(error instanceof FunctionError, `expected a FunctionError, got ${String(error)}`);
    return error;
  }
  assert.fail("expected the handler to throw");
}

test("rejects an overlap equal to maxChars and names both values", async () => {
  const error = await failure({ text: "x".repeat(200), maxChars: 50, overlap: 50 });
  assert.equal(error.errorCode, "OVERLAP_TOO_LARGE");
  assert.match(error.message, /overlap \(50\)/);
  assert.match(error.message, /maxChars \(50\)/);
});

test("rejects an overlap larger than maxChars and names both values", async () => {
  const error = await failure({ text: "x".repeat(200), maxChars: 60, overlap: 500 });
  assert.equal(error.errorCode, "OVERLAP_TOO_LARGE");
  assert.match(error.message, /overlap \(500\)/);
  assert.match(error.message, /maxChars \(60\)/);
});

test("rejects a bad overlap even when the text is empty", async () => {
  const error = await failure({ text: "", maxChars: 50, overlap: 50 });
  assert.equal(error.errorCode, "OVERLAP_TOO_LARGE");
});

test("still accepts an overlap one below maxChars", async () => {
  const output = (await textChunk.handler({ text: "x".repeat(120), maxChars: 50, overlap: 49 }, ctx)) as {
    count: number;
  };
  assert.ok(output.count > 1);
});

test("exports the output cap as a named constant", () => {
  assert.equal((module as Record<string, unknown>).MAX_OUTPUT_CHARS, 1_000_000);
});

test("accepts output that holds exactly the cap", async () => {
  const output = (await textChunk.handler({ text: "a".repeat(1_000_000), maxChars: 1000 }, ctx)) as {
    count: number;
  };
  assert.equal(output.count, 1000);
});

test("rejects output over the cap and names the limit and the size", async () => {
  const error = await failure({ text: "a".repeat(501_000), maxChars: 1000, overlap: 500 });
  assert.equal(error.errorCode, "OUTPUT_TOO_LARGE");
  assert.match(error.message, /1000000/);
  assert.match(error.message, /\(1001000 so far\)/);
});

test("rejects overlap that multiplies a modest text past the cap", async () => {
  const error = await failure({ text: "a".repeat(30_000), maxChars: 50, overlap: 49 });
  assert.equal(error.errorCode, "OUTPUT_TOO_LARGE");
});

test("stops a whitespace-only text with a large overlap instead of scanning it for hours", async () => {
  const begin = performance.now();
  const error = await failure({ text: " ".repeat(1_000_000), maxChars: 100_000, overlap: 99_999 });
  assert.equal(error.errorCode, "INPUT_TOO_LARGE");
  assert.match(error.message, /smaller overlap/);
  assert.ok(performance.now() - begin < 2_000);
});

test("stops a whitespace-only text at the default chunk size with the largest overlap", async () => {
  const begin = performance.now();
  const error = await failure({ text: " ".repeat(200_000), maxChars: 1000, overlap: 999 });
  assert.equal(error.errorCode, "INPUT_TOO_LARGE");
  assert.ok(performance.now() - begin < 2_000);
});

test("still splits a text with whitespace between words at the largest overlap", async () => {
  const output = (await textChunk.handler({ text: "word ".repeat(2_000), maxChars: 50, overlap: 49 }, ctx)) as {
    count: number;
  };
  assert.ok(output.count > 1);
});

test("rejects a text over the input cap and names the limit", async () => {
  const error = await failure({ text: " ".repeat(1_000_001), maxChars: 1000 });
  assert.equal(error.errorCode, "INPUT_TOO_LARGE");
  assert.match(error.message, /1000000/);
});

test("the input schema caps the text and the chunk size", () => {
  const schema = textChunk.input as unknown as { properties: Record<string, Record<string, unknown>> };
  const properties = schema.properties;
  assert.equal(properties.text?.maxLength, 1_000_000);
  assert.equal(properties.maxChars?.maximum, 100_000);
  assert.equal(properties.overlap?.maximum, 99_999);
  assert.equal((module as Record<string, unknown>).MAX_SCAN_CHARS, 4_000_000);
});
