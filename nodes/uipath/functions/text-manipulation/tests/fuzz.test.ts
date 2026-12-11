import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { run } from "../functions/_ops.ts";

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const PATTERN_PARTS = ["a", "b", "c", ".", "\\d", "\\w", "\\s", "[ab]", "[^a]", "(", ")", "(?:", "|", "*", "+", "?", "{1,2}", "^", "$", "\\b", "(?=a)", "(?<n>b)"];
const TEXT_PARTS = ["a", "b", "c", "1", " ", "\n", "😀", "é", "ab", "aab"];

function pick<T>(next: () => number, list: readonly T[]): T {
  return list[Math.floor(next() * list.length)] as T;
}

function make(next: () => number, parts: readonly string[], max: number): string {
  let out = "";
  const length = Math.floor(next() * max) + 1;
  for (let i = 0; i < length; i += 1) out += pick(next, parts);
  return out;
}

function validPattern(pattern: string): boolean {
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

describe("random patterns against the native engine", () => {
  test("accepted patterns give the same result as String.prototype.replace, match and split", () => {
    const next = random(20261204);
    let accepted = 0;
    let refused = 0;
    for (let i = 0; i < 4000; i += 1) {
      const pattern = make(next, PATTERN_PARTS, 7);
      if (!validPattern(pattern)) continue;
      const text = make(next, TEXT_PARTS, 12);
      let out: ReturnType<typeof run>;
      try {
        out = run({ operation: "regexReplace", text, pattern, replacement: "[$&|$1]" });
      } catch (error) {
        const code = (error as { errorCode?: string }).errorCode;
        assert.ok(code === "UNSAFE_REGEX" || code === "INPUT_TOO_LARGE" || code === "TOO_MANY_MATCHES", `${pattern}: ${String(error)}`);
        refused += 1;
        continue;
      }
      accepted += 1;
      const native = new RegExp(pattern, "gu");
      assert.equal(out.text, text.replace(native, "[$&|$1]"), `replace ${JSON.stringify(pattern)} on ${JSON.stringify(text)}`);

      const first = run({ operation: "regexExtract", text, pattern });
      const found = new RegExp(pattern, "u").exec(text);
      assert.equal(first.matched, found !== null, `matched ${JSON.stringify(pattern)} on ${JSON.stringify(text)}`);
      assert.equal(first.text, found?.[0] ?? "", `first ${JSON.stringify(pattern)} on ${JSON.stringify(text)}`);

      const all = run({ operation: "regexExtract", text, pattern, extractAll: true });
      assert.deepEqual(all.items, Array.from(text.matchAll(native), (m) => m[0]), `all ${JSON.stringify(pattern)} on ${JSON.stringify(text)}`);
    }
    assert.ok(accepted > 500, `only ${accepted} patterns were accepted`);
    assert.ok(refused > 0);
  });

  test("a regex split equals String.prototype.split for patterns without capture groups", () => {
    const next = random(7);
    let compared = 0;
    for (let i = 0; i < 3000; i += 1) {
      const pattern = make(next, ["a", "b", ".", "\\d", "\\s", "[ab]", "|", "*", "+", "?", "(?:", ")"], 5);
      if (!validPattern(pattern)) continue;
      const text = make(next, TEXT_PARTS, 12);
      let items: string[] | undefined;
      try {
        items = run({ operation: "split", text, separator: pattern, useRegex: true }).items;
      } catch {
        continue;
      }
      const hasCapture = /(?<!\\)\((?!\?)/.test(pattern);
      if (hasCapture || !validPattern(pattern)) continue;
      assert.deepEqual(items, text.split(new RegExp(pattern, "u")), `split ${JSON.stringify(pattern)} on ${JSON.stringify(text)}`);
      compared += 1;
    }
    assert.ok(compared > 300, `only ${compared} splits were compared`);
  });

  test("the pattern analysis never throws anything but a FunctionError and returns quickly", () => {
    const next = random(99);
    const started = Date.now();
    for (let i = 0; i < 6000; i += 1) {
      const pattern = make(next, PATTERN_PARTS, 14);
      try {
        run({ operation: "regexExtract", text: "ab", pattern });
      } catch (error) {
        assert.equal((error as { name?: string }).name, "FunctionError", `${pattern}: ${String(error)}`);
      }
    }
    assert.ok(Date.now() - started < 20_000);
  });
});

describe("random text against invariants", () => {
  test("encode then decode returns the text for every format", () => {
    const next = random(5);
    for (let i = 0; i < 400; i += 1) {
      const text = make(next, [...TEXT_PARTS, "<", ">", "&", "'", '"', "中", "%", "+", "🇺🇸"], 20);
      for (const format of ["base64", "base64url", "hex", "url", "html", "xml"] as const) {
        if (format === "xml" && /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) continue;
        const encoded = run({ operation: "encode", text, format }).text as string;
        assert.equal(run({ operation: "decode", text: encoded, format }).text, text, `${format} ${JSON.stringify(text)}`);
      }
    }
  });

  test("pad, truncate and substring never split a grapheme or a surrogate pair", () => {
    const next = random(11);
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const whole = (value: string) => value.isWellFormed();
    for (let i = 0; i < 500; i += 1) {
      const text = make(next, [...TEXT_PARTS, "é", "👨‍👩‍👧", "🇺🇸"], 10);
      const graphemes = Array.from(segmenter.segment(text), (part) => part.segment);
      const n = Math.floor(next() * (graphemes.length + 2));
      const cut = run({ operation: "substring", text, start: 0, length: n }).text as string;
      assert.equal(cut, graphemes.slice(0, n).join(""));
      assert.ok(whole(cut));
      const shortened = run({ operation: "truncate", text, maxLength: n, ellipsis: "" }).text as string;
      assert.equal(shortened, graphemes.slice(0, n).join(""));
      const padded = run({ operation: "pad", text, targetLength: graphemes.length + 3, padString: "😀-" }).text as string;
      assert.ok(whole(padded));
      assert.equal(Array.from(segmenter.segment(padded)).length >= graphemes.length + 3 - 1, true);
    }
  });

  test("sorting, de-duplication and reversal keep the multiset of lines", () => {
    const next = random(3);
    for (let i = 0; i < 300; i += 1) {
      const lines = Array.from({ length: Math.floor(next() * 8) + 1 }, () => make(next, ["a", "B", "c", "é", "1", "😀"], 3));
      const text = lines.join("\n");
      const sorted = (run({ operation: "sortLines", text }).text as string).split("\n");
      assert.deepEqual([...sorted].sort(), [...lines].sort());
      const reversed = (run({ operation: "reverseLines", text }).text as string).split("\n");
      assert.deepEqual(reversed, [...lines].reverse());
      const unique = (run({ operation: "uniqueLines", text }).text as string).split("\n");
      assert.deepEqual(unique, [...new Set(lines)]);
    }
  });
});
