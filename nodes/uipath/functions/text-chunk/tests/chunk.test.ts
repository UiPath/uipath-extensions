import assert from "node:assert/strict";
import { test } from "node:test";
import textChunk, { chunkText } from "../functions/text-chunk.ts";

const EMOJI = "\u{1F600}";

function uniqueText(length: number): string {
  return Array.from({ length }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");
}

test("returns no chunks for empty or whitespace-only text", () => {
  assert.deepEqual(chunkText("", 50, 0), []);
  assert.deepEqual(chunkText(" \n\t \n\n ", 50, 0), []);
});

test("returns one trimmed chunk when the text fits", () => {
  assert.deepEqual(chunkText("  Short text.  ", 50, 0), ["Short text."]);
});

test("splits at a hard boundary when the text has no separator", () => {
  const chunks = chunkText("a".repeat(120), 50, 0);
  assert.deepEqual(
    chunks.map((chunk) => chunk.length),
    [50, 50, 20],
  );
});

test("prefers a paragraph break over a later line break", () => {
  const text = `${"x".repeat(30)}\n\n${"y".repeat(12)}\n${"z".repeat(20)}`;
  assert.deepEqual(chunkText(text, 50, 0), ["x".repeat(30), `${"y".repeat(12)}\n${"z".repeat(20)}`]);
});

test("falls back from a paragraph break to a line break, a sentence end and a space", () => {
  const line = `${"x".repeat(30)}\n${"y".repeat(30)}`;
  assert.deepEqual(chunkText(line, 50, 0), ["x".repeat(30), "y".repeat(30)]);
  const sentence = `${"x".repeat(30)}. ${"y".repeat(30)}`;
  assert.deepEqual(chunkText(sentence, 50, 0), [`${"x".repeat(30)}.`, "y".repeat(30)]);
  const space = `${"x".repeat(30)} ${"y".repeat(30)}`;
  assert.deepEqual(chunkText(space, 50, 0), ["x".repeat(30), "y".repeat(30)]);
});

test("ignores a separator in the first half of the window", () => {
  const chunks = chunkText(`a ${"b".repeat(100)}`, 50, 0);
  assert.deepEqual(
    chunks.map((chunk) => chunk.length),
    [50, 50, 2],
  );
});

test("repeats the tail of each chunk at the start of the next one", () => {
  const text = uniqueText(120);
  assert.deepEqual(chunkText(text, 50, 10), [text.slice(0, 50), text.slice(40, 90), text.slice(80, 120)]);
});

test("trims whitespace at the split, so an overlap that covers only whitespace repeats nothing", () => {
  const text = `${"x".repeat(40)} ${"y".repeat(40)}`;
  assert.deepEqual(chunkText(text, 50, 0), ["x".repeat(40), "y".repeat(40)]);
  assert.deepEqual(chunkText(text, 50, 1), ["x".repeat(40), "y".repeat(40)]);
  assert.deepEqual(chunkText(text, 50, 2), ["x".repeat(40), `x ${"y".repeat(40)}`]);
});

test("never returns a chunk longer than maxChars", () => {
  const text = `${"word ".repeat(60)}${"x".repeat(80)}${"\n\n".repeat(3)}${"tail. ".repeat(20)}`;
  for (const overlap of [0, 7, 49]) {
    for (const chunk of chunkText(text, 50, overlap)) {
      assert.ok(chunk.length <= 50, `overlap ${overlap} gave a chunk of ${chunk.length} characters`);
    }
  }
});

test("keeps a surrogate pair together at a hard boundary", () => {
  const text = `${"a".repeat(49)}${EMOJI}${"b".repeat(49)}`;
  const chunks = chunkText(text, 50, 0);
  assert.deepEqual(chunks, ["a".repeat(49), `${EMOJI}${"b".repeat(48)}`, "b"]);
  for (const chunk of chunks) {
    assert.ok(chunk.isWellFormed());
    assert.ok(chunk.length <= 50);
  }
});

test("keeps a surrogate pair together when the overlap start lands inside it", () => {
  const text = `${"a".repeat(48)}${EMOJI.repeat(5)}${"b".repeat(60)}`;
  const chunks = chunkText(text, 50, 1);
  assert.ok(chunks.length > 1);
  assert.ok(chunks[1]?.startsWith(EMOJI));
  for (const chunk of chunks) {
    assert.ok(chunk.isWellFormed());
    assert.ok(chunk.length <= 50);
  }
});

test("returns well-formed chunks of emoji-only text at every overlap", () => {
  const text = EMOJI.repeat(120);
  for (let overlap = 0; overlap < 50; overlap += 1) {
    for (const chunk of chunkText(text, 50, overlap)) {
      assert.ok(chunk.isWellFormed(), `overlap ${overlap} split a pair`);
      assert.ok(chunk.length <= 50);
    }
  }
});

test("handler uses the defaults for maxChars and overlap", async () => {
  const output = await textChunk.handler({ text: "Short." }, {} as never);
  assert.deepEqual(output, { chunks: ["Short."], count: 1 });
});
