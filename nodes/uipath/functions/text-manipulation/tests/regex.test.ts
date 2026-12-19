import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { expand, normalizeFlags } from "../functions/_regex.ts";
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
    assert.equal(textOf({ operation: "regexReplace", text: "abc123", pattern: "[\\p{L}]", flags: "v", replacement: "_" }), "___123");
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

  test("patterns that backtrack in a native engine run in linear time on large text", () => {
    const patterns = [
      "(a+)+$", "(a*)*b", "(\\w+\\s?)+$", "(.*)*x", "^(a|a)*$", "(a|ab)+c", "(a{1,2})+$", "(a{1,2}a)+$",
      "a*a*a*a*a*a*b", "a*x?a*x?a*x?a*x?a*x?a*b", "a*aa*aa*aa*aa*aa*b", "(a*)(a*)(a*)(a*)(a*)(a*)b",
      `^(?:${"(?:a|a)".repeat(12)}){3}$`, "^(?:a*a*b)*$", `(?:a{${"0".repeat(45)}1,})+b`, "(\\p{L}|\\p{N})+$", "(😀|😀😀)+$",
    ];
    const text = `${"a".repeat(200_000)}!`;
    const started = Date.now();
    for (const pattern of patterns) {
      assert.equal(call({ operation: "regexExtract", text, pattern }).matched, false, pattern);
    }
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
  });

  test("backreferences, lookaheads and other features without a linear-time match are refused", () => {
    for (const pattern of ["(\\w{2})\\1", "(?<x>a)\\k<x>", "a(?=b)", "a(?!b)", "(?=(a+)+$)a", "(?<=(a))b", "a{1001}"]) {
      fails({ operation: "regexExtract", text: "a", pattern }, "UNSAFE_REGEX", "does not run");
    }
    fails({ operation: "regexExtract", text: "a", pattern: "[\\p{L}--[b]]", flags: "v" }, "UNSAFE_REGEX", "class set syntax");
    fails({ operation: "split", text: "abc", separator: "a(?=b)", useRegex: true }, "UNSAFE_REGEX");
  });

  test("Unicode properties work by long general category names and full script names", () => {
    const text = "Aé1 αβ Ж";
    assert.deepEqual(call({ operation: "regexExtract", text, pattern: "\\p{Letter}+", extractAll: true }).items, ["Aé", "αβ", "Ж"]);
    assert.deepEqual(call({ operation: "regexExtract", text, pattern: "\\p{General_Category=Uppercase_Letter}", extractAll: true }).items, ["A", "Ж"]);
    assert.deepEqual(call({ operation: "regexExtract", text, pattern: "\\p{gc=Lu}", extractAll: true }).items, ["A", "Ж"]);
    assert.deepEqual(call({ operation: "regexExtract", text, pattern: "[\\p{Script=Greek}\\p{sc=Cyrillic}]+", extractAll: true }).items, ["αβ", "Ж"]);
    assert.equal(textOf({ operation: "regexReplace", text, pattern: "\\P{Letter}", replacement: "" }), "AéαβЖ");
    assert.deepEqual(call({ operation: "regexExtract", text, pattern: "\\p{Alphabetic}+", extractAll: true }).items, ["Aé", "αβ", "Ж"]);
    assert.equal(textOf({ operation: "regexReplace", text: "\\p{Letter}", pattern: "\\\\p", replacement: "#" }), "#{Letter}");
  });

  test("other Unicode properties are refused with a message that names them", () => {
    for (const pattern of ["\\p{ASCII}", "\\p{ID_Start}", "\\p{Script_Extensions=Greek}", "\\p{sc=Grek}"]) {
      fails({ operation: "regexExtract", text: "a", pattern }, "UNSAFE_REGEX", "Unicode properties");
    }
  });

  test("backreferences 8 and 9 are refused, not read as digits", () => {
    fails({ operation: "regexExtract", text: "abcdefghh", pattern: "(a)(b)(c)(d)(e)(f)(g)(h)\\8" }, "UNSAFE_REGEX", "numbered backreference");
    fails({ operation: "regexExtract", text: "abcdefghii", pattern: "(a)(b)(c)(d)(e)(f)(g)(h)(i)\\9" }, "UNSAFE_REGEX", "numbered backreference");
    assert.equal(call({ operation: "regexExtract", text: "a\\8", pattern: "a\\\\8" }).text, "a\\8");
    assert.equal(call({ operation: "regexExtract", text: "a\0", pattern: "a\\0" }).matched, true);
  });

  test("a large pattern only runs on text its size allows", () => {
    assert.equal(call({ operation: "regexExtract", text: `${"a".repeat(20_000)}!c`, pattern: "(?:a?){1000}c" }).text, "c");
    fails({ operation: "regexExtract", text: `${"a".repeat(50_000)}!c`, pattern: "(?:a?){1000}c" }, "INPUT_TOO_LARGE", "may run on text of up to");
  });

  test("a pattern that compiles to more than 10000 steps is refused", () => {
    fails({ operation: "regexExtract", text: "a", pattern: "a{1000}".repeat(11) }, "INVALID_REGEX", "The limit is 10000");
    assert.equal(call({ operation: "regexExtract", text: "a".repeat(1000), pattern: "a{1000}" }).matched, true);
  });

  test("a run whose searches each scan to the end of the text stops after 5 seconds", () => {
    fails({ operation: "regexExtract", text: "a".repeat(60_000), pattern: "a.*b|a", extractAll: true }, "INPUT_TOO_LARGE", "5 seconds");
  });

  test("named groups do not read inherited object properties", () => {
    assert.equal(textOf({ operation: "regexReplace", text: "x", pattern: "(?<n>x)", replacement: "[$<toString>]" }), "[]");
    assert.equal(textOf({ operation: "regexReplace", text: "x", pattern: "(?<n>x)", replacement: "[$<constructor>|$<n>]" }), "[|x]");
    assert.deepEqual(call({ operation: "regexExtract", text: "x", pattern: "(?<__proto__>x)", groupName: "__proto__" }).items, ["x"]);
  });

  test("safe repeated groups are accepted", () => {
    for (const pattern of ["(?:\\d+,)*\\d+", "(?:ab)+", "(a|b)+", "(?:\\w+\\s)+", "(foo|bar)*", "(?:[a-z]+-)+[a-z]+", "(\\d{3})+"]) {
      assert.doesNotThrow(() => call({ operation: "regexReplace", text: "1,2,3 ab abab", pattern, replacement: "x" }), pattern);
    }
  });

  test("safe patterns that the old shape check had to inspect still run", () => {
    assert.doesNotThrow(() => call({ operation: "regexReplace", text: "a)", pattern: "(\\)\\()+x?", replacement: "" }));
    for (const pattern of ["(foo|bar)*", "(?:\\d|[a-z])*x", "(a|b)+", "(?:https?|ftp)://", "(ab?){2}", "(a{1,2}-a)+$"]) {
      assert.doesNotThrow(() => call({ operation: "regexReplace", text: "foo aa-aa", pattern, replacement: "" }), pattern);
    }
    assert.equal(call({ operation: "regexReplace", text: `b${"a".repeat(1_999)}`, pattern: "a*a*b", replacement: "" }).count, 1);
    assert.equal(call({ operation: "regexReplace", text: `${" ".repeat(500_000)}x`, pattern: "\\s+$", replacement: "" }).count, 0);
  });

  test("the m flag ends a line only at \\n, as RE2 does", () => {
    assert.equal(call({ operation: "regexExtract", text: "a\nb\nc", pattern: "^b$", flags: "m" }).matched, true);
    assert.equal(call({ operation: "regexExtract", text: "a\r\nb\r\nc", pattern: "^b$", flags: "m" }).matched, false);
    assert.equal(call({ operation: "regexExtract", text: "a\r\nb\r\nc", pattern: "^b\\r?$", flags: "m" }).text, "b\r");
  });

  test("a pattern with nothing to backtrack into may run on the full text size", () => {
    const text = "x".repeat(900_000);
    assert.equal(call({ operation: "regexExtract", text, pattern: "x+" }).count, 1);
    assert.equal(call({ operation: "regexExtract", text, pattern: "[a-z]" }).matched, true);
    fails({ operation: "regexExtract", text: "x".repeat(1_000_001), pattern: "x" }, "INPUT_TOO_LARGE");
  });

  test("bounded repeated groups run", () => {
    for (const pattern of ["(\\d{1,3}\\.){3}\\d{1,3}", "(?:[A-Z][a-z]{1,10}\\s?)+", "(?:a{2})+", "(?:ab?){2}"]) {
      assert.doesNotThrow(() => call({ operation: "regexExtract", text: "1.2.3.4 Ab Cd", pattern }), pattern);
    }
  });

  test("a literal bracket inside a class does not hide the rest of a u pattern", () => {
    fails({ operation: "regexExtract", text: "a", pattern: "[[](a+)+$", flags: "v" }, "INVALID_REGEX");
    assert.equal(call({ operation: "regexExtract", text: "x[y", pattern: "[[]" }).matched, true);
  });

  test("alternatives over non-ASCII characters match", () => {
    for (const [pattern, text, items] of [
      ["(α|β)+$", "xαβ", ["αβ"]],
      ["(中|文)+", "中文 文", ["中文", "文"]],
      ["(😀|😁)+", "😀😁 😁", ["😀😁", "😁"]],
    ] as const) {
      const out = call({ operation: "regexExtract", text, pattern, extractAll: true });
      assert.equal(out.matched, true, pattern);
      assert.equal(out.text, items[0], pattern);
      assert.deepEqual(out.items, items, pattern);
    }
    assert.equal(call({ operation: "regexExtract", text: "αβγ", pattern: "^(α|β)+$" }).matched, false);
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

  test("lookbehind works", () => {
    assert.deepEqual(call({ operation: "regexExtract", text: "$10 and 20", pattern: "(?<=\\$)\\d+", extractAll: true }).items, ["10"]);
    assert.deepEqual(call({ operation: "regexExtract", text: "a1 b2", pattern: "(?<!a)\\d", extractAll: true }).items, ["2"]);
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

test("replacement expansion stops before evaluating the full template", () => {
  let reads = 0;
  const match = new Proxy(Object.assign(["a".repeat(100_000)], { index: 0, input: "" }), {
    get(target, key, receiver) { if (key === "0") reads++; return Reflect.get(target, key, receiver); },
  }) as RegExpExecArray;
  assert.throws(() => expand("$&".repeat(1000), match, ""), { errorCode: "OUTPUT_TOO_LARGE" });
  assert.ok(reads < 100, `expanded ${reads} tokens`);
});
