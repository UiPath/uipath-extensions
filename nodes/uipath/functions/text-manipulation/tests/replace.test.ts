import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, textOf } from "./helpers.ts";

describe("replace", () => {
  test("replaces every match by default and reports the count", () => {
    const out = call({ operation: "replace", text: "a.b.c", search: ".", replacement: "-" });
    assert.deepEqual(out, { operation: "replace", text: "a-b-c", changed: true, count: 2 });
  });

  test("replaceAll false replaces only the first match", () => {
    const out = call({ operation: "replace", text: "aaa", search: "a", replacement: "b", replaceAll: false });
    assert.equal(out.text, "baa");
    assert.equal(out.count, 1);
  });

  test("an empty replacement deletes the match", () => {
    assert.equal(textOf({ operation: "replace", text: "a-b-c", search: "-" }), "abc");
  });

  test("the search text is literal, not a regex", () => {
    assert.equal(textOf({ operation: "replace", text: "1+1=2 (1+1)", search: "(1+1)", replacement: "X" }), "1+1=2 X");
  });

  test("the replacement is literal, so $ sequences stay as typed", () => {
    assert.equal(textOf({ operation: "replace", text: "price", search: "price", replacement: "$& $1 $$" }), "$& $1 $$");
  });

  test("case insensitive search matches other cases and keeps the replacement as typed", () => {
    const out = call({ operation: "replace", text: "Foo foo FOO", search: "foo", replacement: "bar", caseSensitive: false });
    assert.equal(out.text, "bar bar bar");
    assert.equal(out.count, 3);
  });

  test("case sensitive search leaves other cases alone", () => {
    assert.equal(textOf({ operation: "replace", text: "Foo foo", search: "foo", replacement: "x" }), "Foo x");
  });

  test("overlapping occurrences are not counted twice", () => {
    const out = call({ operation: "replace", text: "aaaa", search: "aa", replacement: "b" });
    assert.equal(out.text, "bb");
    assert.equal(out.count, 2);
  });

  test("works with astral characters and emoji", () => {
    assert.equal(textOf({ operation: "replace", text: "a😀b😀c", search: "😀", replacement: ":)" }), "a:)b:)c");
  });

  test("a no-op reports changed false and count 0", () => {
    const out = call({ operation: "replace", text: "abc", search: "z", replacement: "y" });
    assert.equal(out.changed, false);
    assert.equal(out.count, 0);
  });

  test("interpretEscapes turns \\n and \\t in search and replacement into characters", () => {
    assert.equal(
      textOf({ operation: "replace", text: "a\nb", search: "\\n", replacement: "\\t|", interpretEscapes: true }),
      "a\t|b",
    );
    assert.equal(textOf({ operation: "replace", text: "a\\nb", search: "\\n", replacement: "-" }), "a-b");
  });

  test("an empty search is refused", () => {
    fails({ operation: "replace", text: "abc", search: "" }, "INVALID_INPUT", "must not be empty");
  });

  test("a missing search is named in the error", () => {
    fails({ operation: "replace", text: "abc" }, "INVALID_INPUT", '"search" is required');
  });

  test("a missing text is named in the error", () => {
    fails({ operation: "replace", search: "a" }, "INVALID_INPUT", '"text" is required');
  });

  test("a result that would be too large is refused before it is built", () => {
    fails(
      { operation: "replace", text: "a".repeat(900_000), search: "a", replacement: "b".repeat(100) },
      "OUTPUT_TOO_LARGE",
    );
  });

  test("the size check counts the result, not the removed search text", () => {
    const out = textOf({ operation: "replace", text: "a".repeat(1_000_000), search: "a", replacement: "bbbb" });
    assert.equal(out.length, 4_000_000);
    fails({ operation: "replace", text: "a".repeat(1_000_000), search: "a", replacement: "bbbbb" }, "OUTPUT_TOO_LARGE", "5000000");
  });

  test("a text above the size limit is refused", () => {
    fails({ operation: "replace", text: "a".repeat(1_000_001), search: "a" }, "INPUT_TOO_LARGE", "limit is 1000000");
  });

  test("a bad escape in search is reported with the escape named", () => {
    fails({ operation: "replace", text: "a", search: "\\q", interpretEscapes: true }, "INVALID_ESCAPE", "\\q");
  });
});

describe("escape sequences", () => {
  const read = (value: string) => textOf({ operation: "concat", text: "", prefix: value, interpretEscapes: true });

  test("simple escapes", () => {
    assert.equal(read("\\n\\r\\t\\b\\f\\v\\0\\\\"), "\n\r\t\b\f\v\0\\");
  });

  test("hex and unicode escapes", () => {
    assert.equal(read("\\x41\\u00e9\\u{1F600}"), "Aé😀");
  });

  test("a lone trailing backslash is refused", () => {
    fails({ operation: "concat", text: "", prefix: "abc\\", interpretEscapes: true }, "INVALID_ESCAPE", "single backslash");
  });

  test("short hex escapes are refused", () => {
    fails({ operation: "concat", text: "", prefix: "\\x4", interpretEscapes: true }, "INVALID_ESCAPE");
    fails({ operation: "concat", text: "", prefix: "\\u12", interpretEscapes: true }, "INVALID_ESCAPE");
    fails({ operation: "concat", text: "", prefix: "\\u{zz}", interpretEscapes: true }, "INVALID_ESCAPE");
  });

  test("a code point above U+10FFFF is refused", () => {
    fails({ operation: "concat", text: "", prefix: "\\u{110000}", interpretEscapes: true }, "INVALID_ESCAPE", "U+10FFFF");
  });

  test("escapes are left alone when interpretEscapes is off", () => {
    assert.equal(textOf({ operation: "concat", text: "", prefix: "\\n" }), "\\n");
  });
});
