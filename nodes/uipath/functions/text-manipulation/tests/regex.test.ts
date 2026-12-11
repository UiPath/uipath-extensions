import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { expand, normalizeFlags, probe, probeCacheSize } from "../functions/_regex.ts";
import { call, fails, textOf } from "./helpers.ts";

describe("regexReplace", () => {
  test("uses capture groups in the replacement", () => {
    assert.equal(
      textOf({ operation: "regexReplace", text: "John Smith", pattern: "(\\w+) (\\w+)", replacement: "$2, $1" }),
      "Smith, John",
    );
  });

  test("supports named groups, $&, $` and $'", () => {
    assert.equal(
      textOf({ operation: "regexReplace", text: "2026-12-04", pattern: "(?<y>\\d+)-(?<m>\\d+)-(?<d>\\d+)", replacement: "$<d>.$<m>.$<y>" }),
      "04.12.2026",
    );
    assert.equal(textOf({ operation: "regexReplace", text: "abc", pattern: "b", replacement: "[$&|$`|$']" }), "a[b|a|c]c");
  });

  test("matches native String.replace for $ templates", () => {
    const templates = ["$$", "$0", "$1", "$2", "$10", "$01", "$<x>", "$<", "$", "$&$&", "$`", "$'", "a$", "$9", "$00"];
    const subjects = ["abcabc", "aXbXc", "", "xyz"];
    for (const template of templates) {
      for (const subject of subjects) {
        const expected = subject.replace(/(a)(?<x>X)?/gu, template);
        const actual = textOf({ operation: "regexReplace", text: subject, pattern: "(a)(?<x>X)?", replacement: template });
        assert.equal(actual, expected, `template ${JSON.stringify(template)} on ${JSON.stringify(subject)}`);
      }
    }
  });

  test("replaceAll false replaces only the first match", () => {
    const out = call({ operation: "regexReplace", text: "a1b2", pattern: "\\d", replacement: "#", replaceAll: false });
    assert.equal(out.text, "a#b2");
    assert.equal(out.count, 1);
  });

  test("empty matches behave like String.replace", () => {
    for (const subject of ["abc", "", "a😀"]) {
      const expected = subject.replace(/x*/gu, "-");
      assert.equal(textOf({ operation: "regexReplace", text: subject, pattern: "x*", replacement: "-" }), expected);
    }
  });

  test("unicode mode is on by default so . matches a whole emoji", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "😀😀", pattern: ".", replacement: "x" }), "xx");
  });

  test("property escapes work", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "Ünï cödé 123", pattern: "[^\\p{L}\\s]", replacement: "" }), "Ünï cödé ");
  });

  test("the i flag ignores case", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "Foo FOO", pattern: "foo", flags: "i", replacement: "x" }), "x x");
  });

  test("the m flag makes ^ and $ match at every line", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "a\nb", pattern: "^", flags: "m", replacement: "> " }), "> a\n> b");
  });

  test("the s flag lets . match a line break", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "a\nb", pattern: "a.b", flags: "s", replacement: "x" }), "x");
    assert.equal(textOf({ operation: "regexReplace", text: "a\nb", pattern: "a.b", replacement: "x" }), "a\nb");
  });

  test("the v flag works and cannot be combined with u", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "abc123", pattern: "[\\p{L}--[b]]", flags: "v", replacement: "_" }), "_b_123");
    fails({ operation: "regexReplace", text: "a", pattern: "a", flags: "uv" }, "INVALID_REGEX_FLAGS", "cannot be used together");
  });

  test("the count is the number of replacements", () => {
    assert.equal(call({ operation: "regexReplace", text: "a1b2c3", pattern: "\\d", replacement: "" }).count, 3);
  });

  test("a changed flag is false when nothing matched", () => {
    assert.equal(call({ operation: "regexReplace", text: "abc", pattern: "z", replacement: "" }).changed, false);
  });

  test("the replacement may be built from an escape when interpretEscapes is on", () => {
    assert.equal(
      textOf({ operation: "regexReplace", text: "a,b", pattern: ",", replacement: "\\n", interpretEscapes: true }),
      "a\nb",
    );
  });
});

describe("regex flags", () => {
  test("g is accepted and ignored, and u is added when no Unicode flag is given", () => {
    assert.equal(normalizeFlags("g"), "u");
    assert.equal(normalizeFlags(undefined), "u");
    assert.equal(normalizeFlags("im"), "imu");
    assert.equal(normalizeFlags("v"), "v");
  });

  test("an unknown flag is named", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "a", flags: "x" }, "INVALID_REGEX_FLAGS", 'flag "x"');
    fails({ operation: "regexReplace", text: "a", pattern: "a", flags: "y" }, "INVALID_REGEX_FLAGS", 'flag "y"');
    fails({ operation: "regexReplace", text: "a", pattern: "a", flags: "I" }, "INVALID_REGEX_FLAGS", 'flag "I"');
  });

  test("a repeated flag is refused", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "a", flags: "ii" }, "INVALID_REGEX_FLAGS", "repeated");
  });
});

describe("regex pattern checks", () => {
  test("a syntax error carries the engine message", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "(" }, "INVALID_REGEX", /not valid/);
    fails({ operation: "regexReplace", text: "a", pattern: "[z-a]" }, "INVALID_REGEX", /not valid/);
    fails({ operation: "regexExtract", text: "a", pattern: "\\p{Nope}" }, "INVALID_REGEX", /not valid/);
  });

  test("an empty pattern is refused", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "" }, "INVALID_REGEX", "empty");
  });

  test("a missing pattern is named", () => {
    fails({ operation: "regexReplace", text: "a" }, "INVALID_INPUT", '"pattern" is required');
  });

  test("a pattern above 2000 characters is refused", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "a".repeat(2001) }, "INVALID_REGEX", "limit is 2000");
  });

  test("nested unbounded repeats are refused before they run", () => {
    for (const pattern of ["(a+)+$", "(a*)*", "(\\w+\\s?)+$", "(.*)*x", "((a+)b?)+", "(?:\\d+\\.?)*$", "(\\p{L}+\\s?)+"]) {
      fails({ operation: "regexReplace", text: "a".repeat(40), pattern }, "UNSAFE_REGEX", "exponential");
    }
  });

  test("overlapping repeated alternation is refused", () => {
    fails({ operation: "regexReplace", text: "aaaa", pattern: "(a|a)*$" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexReplace", text: "aaaa", pattern: "(a|ab)+c" }, "UNSAFE_REGEX", "alternation");
  });

  test("safe repeated groups are accepted", () => {
    for (const pattern of ["(?:\\d+,)*\\d+", "(?:ab)+", "(a|b)+", "(?:\\w+\\s)+", "(foo|bar)*", "(?:[a-z]+-)+[a-z]+", "(\\d{3})+"]) {
      assert.doesNotThrow(() => call({ operation: "regexReplace", text: "1,2,3 ab abab", pattern, replacement: "x" }), pattern);
    }
  });

  test("the unsafe check sees groups behind a character class or an escape", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "([a-z+]+)+$" }, "UNSAFE_REGEX");
    fails({ operation: "regexReplace", text: "a", pattern: "(\\)+)+$" }, "UNSAFE_REGEX");
    fails({ operation: "regexReplace", text: "a", pattern: "(\\u{61}+)+$" }, "UNSAFE_REGEX");
    assert.doesNotThrow(() => call({ operation: "regexReplace", text: "a)", pattern: "(\\)\\()+x?", replacement: "" }));
  });

  test("alternation whose branches can start with the same character is refused", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "(\\w|\\d)*$" }, "UNSAFE_REGEX", "start with the same character");
    fails({ operation: "regexReplace", text: "a", pattern: "(a|A)+$", flags: "i" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexReplace", text: "a", pattern: "(?:x|y|)+z" }, "UNSAFE_REGEX");
    for (const pattern of ["(foo|bar)*", "(?:\\d|[a-z])*x", "(a|b)+", "(?:https?|ftp)://"]) {
      assert.doesNotThrow(() => call({ operation: "regexReplace", text: "foo", pattern, replacement: "" }), pattern);
    }
    assert.doesNotThrow(() => call({ operation: "regexReplace", text: "a", pattern: "(a|A)+$", replacement: "" }));
  });

  test("a repeated group that can match nothing is refused", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "(a?){30}a{30}" }, "UNSAFE_REGEX", "match nothing");
    fails({ operation: "regexReplace", text: "a", pattern: "(a*|b)+" }, "UNSAFE_REGEX");
    assert.doesNotThrow(() => call({ operation: "regexReplace", text: "ab", pattern: "(ab?){2}", replacement: "" }));
  });

  test("neighbouring repeats that can match the same characters shrink the allowed text", () => {
    const quick = `b${"a".repeat(1_999)}`;
    assert.equal(call({ operation: "regexReplace", text: quick, pattern: "a*a*b", replacement: "" }).count, 1);
    fails({ operation: "regexReplace", text: "a".repeat(2_001), pattern: "a*a*b", replacement: "" }, "INPUT_TOO_LARGE", "up to 2000 characters");
    fails({ operation: "regexReplace", text: "a".repeat(301), pattern: "a*a*a*b", replacement: "" }, "INPUT_TOO_LARGE", "up to 300 characters");
    fails({ operation: "regexReplace", text: "a".repeat(101), pattern: "a*a*a*a*b", replacement: "" }, "INPUT_TOO_LARGE", "up to 100 characters");
    fails({ operation: "regexReplace", text: "aab", pattern: "a*a*a*a*a*a*b", replacement: "" }, "UNSAFE_REGEX", "power 7");
  });

  test("neighbouring repeats over different characters are not counted together", () => {
    const text = `${"1 ".repeat(20_000)}x`;
    assert.equal(call({ operation: "regexReplace", text, pattern: "\\d+\\s*x", replacement: "" }).count, 1);
    assert.equal(call({ operation: "regexExtract", text: "a".repeat(40_000), pattern: "a+\\d*b?" }).matched, true);
  });

  test("a pattern that can backtrack is limited to 50000 characters", () => {
    fails({ operation: "regexReplace", text: `${" ".repeat(50_001)}x`, pattern: "\\s+$", replacement: "" }, "INPUT_TOO_LARGE", "up to 50000 characters");
    fails({ operation: "regexExtract", text: "1".repeat(60_000), pattern: "\\d+\\." }, "INPUT_TOO_LARGE", "Split the text first");
    assert.equal(call({ operation: "regexReplace", text: `${" ".repeat(49_999)}x`, pattern: "\\s+$", replacement: "" }).count, 0);
  });

  test("a pattern with nothing to backtrack into may run on the full text size", () => {
    const text = "x".repeat(900_000);
    assert.equal(call({ operation: "regexExtract", text, pattern: "x+" }).count, 1);
    assert.equal(call({ operation: "regexExtract", text, pattern: "[a-z]" }).matched, true);
    fails({ operation: "regexExtract", text: "x".repeat(1_000_001), pattern: "x" }, "INPUT_TOO_LARGE");
  });

  test("a repeated group that ends in a bounded variable part is refused", () => {
    for (const pattern of ["(a{1,2})+$", "(a{1,2}){30}$", "(?:a{1,2}b?)+$", "(\\d{1,3}\\d?)*$"]) {
      fails({ operation: "regexExtract", text: `${"a".repeat(40)}!`, pattern }, "UNSAFE_REGEX", "variable-length");
    }
    for (const pattern of ["(\\d{1,3}\\.){3}\\d{1,3}", "(?:[A-Z][a-z]{1,10}\\s?)+", "(?:a{2})+", "(?:ab?){2}"]) {
      assert.doesNotThrow(() => call({ operation: "regexExtract", text: "1.2.3.4 Ab Cd", pattern }), pattern);
    }
  });

  test("a literal bracket inside a class does not hide the rest of a u pattern", () => {
    fails({ operation: "regexExtract", text: `[${"a".repeat(40)}!`, pattern: "[[](a+)+$" }, "UNSAFE_REGEX", "exponential");
    fails({ operation: "regexExtract", text: "a", pattern: "[[](a+)+$", flags: "v" }, "INVALID_REGEX");
    assert.equal(call({ operation: "regexExtract", text: "x[y", pattern: "[[]" }).matched, true);
    assert.equal(call({ operation: "regexExtract", text: "abc", pattern: "[[a]--[b]]+", flags: "v" }).text, "a");
  });

  test("alternatives are told apart by their characters, so an unproven pair counts as overlapping", () => {
    fails({ operation: "regexExtract", text: `${"β".repeat(40)}!`, pattern: "(β|ββ)+$" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexExtract", text: "a", pattern: "([α-ω]|β)+$" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexExtract", text: "a", pattern: "(\\p{L}|\\p{N})+$" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexExtract", text: "a", pattern: "(😀|😀😀)+$" }, "UNSAFE_REGEX", "alternation");
    fails({ operation: "regexExtract", text: "a", pattern: "(😀{1,2})+$" }, "UNSAFE_REGEX");
    for (const pattern of ["(α|β)+$", "(中|文)+", "(😀|😁)+"]) {
      assert.doesNotThrow(() => call({ operation: "regexExtract", text: "αβ中😀", pattern }), pattern);
    }
  });

  test("lookaround content is checked too", () => {
    fails({ operation: "regexReplace", text: "a", pattern: "(?=(a+)+$)a" }, "UNSAFE_REGEX");
  });
});

describe("regexExtract", () => {
  test("returns the first match by default", () => {
    const out = call({ operation: "regexExtract", text: "a1 b22 c333", pattern: "\\d+" });
    assert.deepEqual(out, { operation: "regexExtract", matched: true, count: 1, items: ["1"], text: "1" });
  });

  test("returns every match with extractAll", () => {
    const out = call({ operation: "regexExtract", text: "a1 b22 c333", pattern: "\\d+", extractAll: true });
    assert.deepEqual(out.items, ["1", "22", "333"]);
    assert.equal(out.count, 3);
  });

  test("returns a numbered group", () => {
    const out = call({ operation: "regexExtract", text: "a1 b22 c333", pattern: "([a-z])(\\d+)", extractAll: true, group: 2 });
    assert.deepEqual(out.items, ["1", "22", "333"]);
  });

  test("returns a named group and prefers it over group", () => {
    const out = call({ operation: "regexExtract", text: "id=42 id=7", pattern: "id=(?<id>\\d+)", extractAll: true, group: 0, groupName: "id" });
    assert.deepEqual(out.items, ["42", "7"]);
  });

  test("reports no match without failing", () => {
    const out = call({ operation: "regexExtract", text: "abc", pattern: "\\d+" });
    assert.deepEqual(out, { operation: "regexExtract", matched: false, count: 0, items: [], text: "" });
  });

  test("matched stays true when the chosen group did not take part", () => {
    const out = call({ operation: "regexExtract", text: "ac", pattern: "a(b)?c", group: 1 });
    assert.equal(out.matched, true);
    assert.equal(out.count, 0);
    assert.deepEqual(out.items, []);
  });

  test("a group number above the group count is refused with the count", () => {
    fails({ operation: "regexExtract", text: "a", pattern: "(a)", group: 2 }, "INVALID_INPUT", "from 0 to 1");
  });

  test("an unknown group name is refused and lists the known names", () => {
    fails({ operation: "regexExtract", text: "a", pattern: "(?<one>a)", groupName: "two" }, "INVALID_INPUT", "one");
    fails({ operation: "regexExtract", text: "a", pattern: "(a)", groupName: "two" }, "INVALID_INPUT", "no named group");
  });

  test("empty matches do not loop forever and handle astral characters", () => {
    const out = call({ operation: "regexExtract", text: "a😀", pattern: "x*", extractAll: true });
    assert.equal(out.count, 3);
  });

  test("stops with a clear error past 50000 matches", () => {
    fails({ operation: "regexExtract", text: "a".repeat(60_000), pattern: "a", extractAll: true }, "TOO_MANY_MATCHES", "50000");
  });

  test("overlapping captures cannot push the extracted values past the output limit", () => {
    fails(
      { operation: "regexExtract", text: "a".repeat(10_000), pattern: "(?=(a+))", group: 1, extractAll: true },
      "OUTPUT_TOO_LARGE",
      "in total",
    );
    assert.equal(call({ operation: "regexExtract", text: "a".repeat(1_000), pattern: "(?=(a+))", group: 1, extractAll: true }).count, 1_000);
  });

  test("lookbehind and backreferences work", () => {
    assert.deepEqual(call({ operation: "regexExtract", text: "$10 and 20", pattern: "(?<=\\$)\\d+", extractAll: true }).items, ["10"]);
    assert.deepEqual(call({ operation: "regexExtract", text: "abab xyxz", pattern: "(\\w{2})\\1", extractAll: true }).items, ["abab"]);
  });
});

describe("regex replace size limits", () => {
  test("a replacement that expands every match past the limit is stopped", () => {
    fails(
      { operation: "regexReplace", text: "a".repeat(40_000), pattern: "a", replacement: "$&".repeat(500) },
      "OUTPUT_TOO_LARGE",
    );
  });

  test("more than 50000 replacements is refused", () => {
    fails({ operation: "regexReplace", text: "a".repeat(60_000), pattern: "a", replacement: "b" }, "TOO_MANY_MATCHES");
  });
});

test("bounds one expanded replacement before it allocates the full result", () => {
  fails({ operation: "regexReplace", text: "a".repeat(100_000), pattern: "a+", replacement: "$&".repeat(1000) }, "OUTPUT_TOO_LARGE");
});

test("rejects overlapping required tails in repeated groups", () => {
  fails({ operation: "regexReplace", text: "a", pattern: "(a{1,2}a)+$" }, "UNSAFE_REGEX");
  assert.doesNotThrow(() => call({ operation: "regexReplace", text: "aa-aa", pattern: "(a{1,2}-a)+$", replacement: "x" }));
});

test("replacement expansion stops before evaluating the full template", () => {
  let reads = 0;
  const match = new Proxy(Object.assign(["a".repeat(100_000)], { index: 0, input: "" }), {
    get(target, key, receiver) { if (key === "0") reads++; return Reflect.get(target, key, receiver); },
  }) as RegExpExecArray;
  assert.throws(() => expand("$&".repeat(1000), match, ""), { errorCode: "OUTPUT_TOO_LARGE" });
  assert.ok(reads < 100, `expanded ${reads} tokens`);
});

test("regex probe cache evicts entries at its bound", () => {
  const first = probe("x0000", "");
  for (let i = 0; i < 1100; i++) probe(`x${String(i).padStart(4, "0")}`, "");
  assert.ok(probeCacheSize() <= 1024);
  assert.notEqual(probe("x0000", ""), first);
});
