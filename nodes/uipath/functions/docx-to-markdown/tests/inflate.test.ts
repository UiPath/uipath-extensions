import assert from "node:assert/strict";
import { test } from "node:test";
import { constants, deflateRawSync } from "node:zlib";
import { InflateError, inflateRaw } from "../functions/_inflate.ts";

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

function samples(): [string, Buffer][] {
  const next = lcg(42);
  const random = Buffer.alloc(70_000);
  for (let i = 0; i < random.length; i++) random[i] = next() >>> 24;
  const words = ["alpha", "beta", "gamma", "delta", "<w:p>", "</w:p>", "<w:r>", "hello", "world", " ", "\n"];
  let text = "";
  for (let i = 0; i < 40_000; i++) text += words[next() % words.length];
  const skewed = Buffer.alloc(100_000);
  for (let i = 0; i < skewed.length; i++) skewed[i] = next() % 7 === 0 ? next() >>> 24 : 0x61 + (next() % 3);
  return [
    ["empty", Buffer.alloc(0)],
    ["one byte", Buffer.from("a")],
    ["zeros", Buffer.alloc(300_000)],
    ["random", random],
    ["text", Buffer.from(text)],
    ["skewed", skewed],
    ["repeating pattern", Buffer.from("abcabcabcabd".repeat(5000))],
    ["all byte values", Buffer.from(Array.from({ length: 256 }, (_, i) => i))],
  ];
}

const strategies: [string, number][] = [
  ["default", constants.Z_DEFAULT_STRATEGY],
  ["huffman only", constants.Z_HUFFMAN_ONLY],
  ["run length", constants.Z_RLE],
  ["fixed codes", constants.Z_FIXED],
  ["filtered", constants.Z_FILTERED],
];

for (const [name, data] of samples()) {
  for (const [strategyName, strategy] of strategies) {
    test(`inflates ${name} compressed with ${strategyName} like zlib does`, () => {
      for (const level of [0, 1, 6, 9]) {
        const packed = deflateRawSync(data, { level, strategy });
        assert.ok(inflateRaw(packed, data.length).equals(data), `level ${level}`);
      }
    });
  }
}

test("inflates a stream of many small blocks and a stored block at the 65535 byte limit", () => {
  const data = Buffer.alloc(200_000, 0x5a);
  assert.ok(inflateRaw(deflateRawSync(data, { level: 0 }), data.length).equals(data));
  assert.ok(inflateRaw(deflateRawSync(data, { chunkSize: 64, level: 6 }), data.length).equals(data));
});

test("a stream that is longer than declared is an overflow", () => {
  const packed = deflateRawSync(Buffer.alloc(1000, 1));
  assert.throws(() => inflateRaw(packed, 999), (error: unknown) => error instanceof InflateError && error.overflow);
  const stored = deflateRawSync(Buffer.alloc(1000, 1), { level: 0 });
  assert.throws(() => inflateRaw(stored, 10), (error: unknown) => error instanceof InflateError && error.overflow);
});

test("a stream that is shorter than declared is refused", () => {
  assert.throws(() => inflateRaw(deflateRawSync(Buffer.from("abc")), 4), { message: /shorter/ });
});

test("a truncated stream is refused at every cut point", () => {
  const data = Buffer.from("The quick brown fox jumps over the lazy dog. ".repeat(40));
  const packed = deflateRawSync(data);
  for (let cut = 0; cut < packed.length; cut++) {
    assert.throws(() => inflateRaw(packed.subarray(0, cut), data.length), InflateError, `cut at ${cut}`);
  }
});

const invalid: [string, number[]][] = [
  ["block type 3", [0x07]],
  ["a stored block with a bad length check", [0x01, 0x05, 0x00, 0x00, 0x00]],
  ["a distance before the start", [0x4b, 0x04, 0x02, 0x00]],
  ["a dynamic block with too many length codes", [0xfd, 0xff, 0xff]],
  ["an empty stream", []],
];
for (const [name, bytes] of invalid) {
  test(`refuses ${name}`, () => {
    assert.throws(() => inflateRaw(Uint8Array.from(bytes), 10), InflateError);
  });
}

test("random garbage never throws anything but InflateError and never hangs", () => {
  const next = lcg(7);
  const started = performance.now();
  for (let round = 0; round < 3000; round++) {
    const garbage = new Uint8Array(1 + (next() % 200));
    for (let i = 0; i < garbage.length; i++) garbage[i] = next() >>> 24;
    try {
      inflateRaw(garbage, 4096);
    } catch (error) {
      assert.ok(error instanceof InflateError, String(error));
    }
  }
  assert.ok(performance.now() - started < 5000);
});

test("a mutated valid stream either decodes to the declared size or throws InflateError", () => {
  const data = Buffer.from("mutation target text ".repeat(100));
  const packed = deflateRawSync(data);
  const next = lcg(99);
  for (let round = 0; round < 2000; round++) {
    const copy = Uint8Array.from(packed);
    copy[next() % copy.length] ^= 1 << (next() % 8);
    try {
      assert.equal(inflateRaw(copy, data.length).length, data.length);
    } catch (error) {
      assert.ok(error instanceof InflateError, String(error));
    }
  }
});

test("inflating 30 MiB of text-like data takes under a few seconds", () => {
  const unit = Buffer.from("<w:r><w:t>some repeated paragraph text, with variety 0123456789</w:t></w:r>\n");
  const data = Buffer.alloc(30 * 1024 * 1024);
  for (let i = 0; i < data.length; i += unit.length) unit.copy(data, i, 0, Math.min(unit.length, data.length - i));
  const packed = deflateRawSync(data);
  const started = performance.now();
  assert.ok(inflateRaw(packed, data.length).equals(data));
  const ms = performance.now() - started;
  console.log(`# inflate 30 MiB: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 8000, `took ${ms} ms`);
});
