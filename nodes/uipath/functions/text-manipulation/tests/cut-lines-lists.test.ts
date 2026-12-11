import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, textOf } from "./helpers.ts";

const FAMILY = "👨\u200D👩\u200D👧\u200D👦";
const LS = String.fromCharCode(0x2028);

describe("substring", () => {
  test("cuts by start and length", () => {
    assert.equal(textOf({ operation: "substring", text: "abcdef", start: 1, length: 3 }), "bcd");
  });

  test("cuts by start and end, end not included", () => {
    assert.equal(textOf({ operation: "substring", text: "abcdef", start: 1, end: 3 }), "bc");
  });

  test("negative positions count from the end", () => {
    assert.equal(textOf({ operation: "substring", text: "abcdef", start: -3 }), "def");
    assert.equal(textOf({ operation: "substring", text: "abcdef", start: 1, end: -1 }), "bcde");
    assert.equal(textOf({ operation: "substring", text: "abcdef", start: -100, length: 2 }), "ab");
  });

  test("positions past the end give a shorter or empty result", () => {
    assert.equal(textOf({ operation: "substring", text: "abc", start: 2, length: 10 }), "c");
    assert.equal(textOf({ operation: "substring", text: "abc", start: 10 }), "");
    assert.equal(textOf({ operation: "substring", text: "abc", start: 2, end: 1 }), "");
  });

  test("graphemes by default, so emoji sequences and accents are never split", () => {
    assert.equal(textOf({ operation: "substring", text: `${FAMILY}abc`, start: 0, length: 2 }), `${FAMILY}a`);
    assert.equal(textOf({ operation: "substring", text: "éx", length: 1 }), "é");
    assert.equal(textOf({ operation: "substring", text: "🇺🇸🇫🇷", length: 1 }), "🇺🇸");
  });

  test("code point unit cuts inside a grapheme but never inside a surrogate pair", () => {
    assert.equal(textOf({ operation: "substring", text: "éx", length: 1, unit: "codePoint" }), "e");
    const out = textOf({ operation: "substring", text: "😀😁", length: 1, unit: "codePoint" });
    assert.equal(out, "😀");
    assert.ok(out.isWellFormed());
  });

  test("end and length together are refused", () => {
    fails({ operation: "substring", text: "abc", end: 1, length: 1 }, "INVALID_INPUT", "not both");
  });

  test("a fractional start is refused", () => {
    fails({ operation: "substring", text: "abc", start: 0.5 }, "INVALID_INPUT", "whole number");
  });
});

describe("truncate", () => {
  test("returns text that already fits and reports truncated false", () => {
    const out = call({ operation: "truncate", text: "short", maxLength: 5 });
    assert.deepEqual(out, { operation: "truncate", text: "short", changed: false, truncated: false });
  });

  test("cuts and adds the default ellipsis inside maxLength", () => {
    const out = call({ operation: "truncate", text: "abcdefghij", maxLength: 6 });
    assert.equal(out.text, "abcde…");
    assert.equal(out.truncated, true);
  });

  test("a custom or empty ellipsis", () => {
    assert.equal(textOf({ operation: "truncate", text: "abcdefghij", maxLength: 6, ellipsis: "..." }), "abc...");
    assert.equal(textOf({ operation: "truncate", text: "abcdefghij", maxLength: 6, ellipsis: "" }), "abcdef");
  });

  test("never splits a grapheme", () => {
    assert.equal(textOf({ operation: "truncate", text: `${FAMILY}${FAMILY}${FAMILY}`, maxLength: 2, ellipsis: "" }), `${FAMILY}${FAMILY}`);
    assert.equal(textOf({ operation: "truncate", text: "ééé", maxLength: 2, ellipsis: "" }), "éé");
  });

  test("word boundary cuts at the last space before the limit", () => {
    assert.equal(textOf({ operation: "truncate", text: "The quick brown fox", maxLength: 14, wordBoundary: true }), "The quick…");
    assert.equal(textOf({ operation: "truncate", text: "The quick brown fox", maxLength: 11, wordBoundary: true, ellipsis: "" }), "The quick");
  });

  test("word boundary keeps a hard cut when the first word is too long", () => {
    assert.equal(textOf({ operation: "truncate", text: "Supercalifragilistic word", maxLength: 6, wordBoundary: true }), "Super…");
  });

  test("word boundary keeps the cut when it already falls on a space", () => {
    assert.equal(textOf({ operation: "truncate", text: "abc def ghi", maxLength: 8, wordBoundary: true, ellipsis: "" }), "abc def");
  });

  test("maxLength 0 gives an empty result when the ellipsis is empty", () => {
    assert.equal(textOf({ operation: "truncate", text: "abc", maxLength: 0, ellipsis: "" }), "");
  });

  test("an ellipsis longer than maxLength is refused", () => {
    fails({ operation: "truncate", text: "abcdefgh", maxLength: 2, ellipsis: "..." }, "INVALID_INPUT", "shorter ellipsis");
  });

  test("a missing maxLength is named", () => {
    fails({ operation: "truncate", text: "abc" }, "INVALID_INPUT", '"maxLength" is required');
  });
});

describe("repeat and concat", () => {
  test("repeats with and without a separator", () => {
    assert.equal(textOf({ operation: "repeat", text: "ab", times: 3 }), "ababab");
    assert.equal(textOf({ operation: "repeat", text: "ab", times: 3, separator: "-" }), "ab-ab-ab");
    assert.equal(textOf({ operation: "repeat", text: "ab", times: 1, separator: "-" }), "ab");
    assert.equal(textOf({ operation: "repeat", text: "ab", times: 0, separator: "-" }), "");
  });

  test("refuses a result above the output limit", () => {
    fails({ operation: "repeat", text: "a".repeat(1000), times: 5000 }, "OUTPUT_TOO_LARGE", "4000000");
    fails({ operation: "repeat", text: "a", times: 5_000_000 }, "INVALID_INPUT", "whole number from 0");
  });

  test("concat adds a prefix and a suffix", () => {
    assert.equal(textOf({ operation: "concat", text: "b", prefix: "a", suffix: "c" }), "abc");
    assert.equal(textOf({ operation: "concat", text: "b", suffix: "c" }), "bc");
    assert.equal(textOf({ operation: "concat", text: "b", prefix: "" }), "b");
  });

  test("concat with neither is refused", () => {
    fails({ operation: "concat", text: "b" }, "INVALID_INPUT", "prefix");
  });
});

describe("normalizeUnicode and reverse", () => {
  test("NFC is the default and joins letter and accent", () => {
    assert.equal(textOf({ operation: "normalizeUnicode", text: "Café" }), "Café");
  });

  test("NFD splits, NFKC replaces look-alikes", () => {
    assert.equal(textOf({ operation: "normalizeUnicode", text: "é", form: "NFD" }), "é");
    assert.equal(textOf({ operation: "normalizeUnicode", text: "ﬁ Ａ", form: "NFKC" }), "fi A");
    assert.equal(textOf({ operation: "normalizeUnicode", text: "ﬁ", form: "NFC" }), "ﬁ");
  });

  test("an unknown form is named", () => {
    fails({ operation: "normalizeUnicode", text: "a", form: "nfc" as never }, "INVALID_INPUT", "NFC, NFD, NFKC, NFKD");
  });

  test("reverse works on graphemes", () => {
    assert.equal(textOf({ operation: "reverse", text: "abc" }), "cba");
    assert.equal(textOf({ operation: "reverse", text: `a${FAMILY}b` }), `b${FAMILY}a`);
    assert.equal(textOf({ operation: "reverse", text: "aéb" }), "béa");
    assert.equal(textOf({ operation: "reverse", text: "" }), "");
  });
});

describe("normalizeWhitespace", () => {
  test("collapse turns runs into one space and trims", () => {
    assert.equal(textOf({ operation: "normalizeWhitespace", whitespaceMode: "collapse", text: "  a \t\n b\u00A0\u00A0c\u3000 " }), "a b c");
  });

  test("collapse with preserveNewlines keeps each line break", () => {
    assert.equal(
      textOf({ operation: "normalizeWhitespace", whitespaceMode: "collapse", preserveNewlines: true, text: "  a \t b \r\n\n  c   d  " }),
      "a b\r\n\nc d",
    );
  });

  test("removeAll deletes all white space", () => {
    assert.equal(textOf({ operation: "normalizeWhitespace", whitespaceMode: "removeAll", text: " a b\tc\nd\u00A0e " }), "abcde");
  });

  test("newlines converts every kind of line break", () => {
    const text = `a\r\nb\rc\nd\u0085e${LS}f`;
    assert.equal(textOf({ operation: "normalizeWhitespace", whitespaceMode: "newlines", text }), "a\nb\nc\nd\ne\nf");
    assert.equal(textOf({ operation: "normalizeWhitespace", whitespaceMode: "newlines", newline: "crlf", text }), "a\r\nb\r\nc\r\nd\r\ne\r\nf");
  });

  test("removeInvisible removes invisible characters and keeps ZWJ and ZWNJ", () => {
    const text = `a\u00ADb\u200Bc\u2060d\uFEFFe${FAMILY}\u200Cf`;
    assert.equal(textOf({ operation: "normalizeWhitespace", whitespaceMode: "removeInvisible", text }), `abcde${FAMILY}\u200Cf`);
  });

  test("a mode is required and checked", () => {
    fails({ operation: "normalizeWhitespace", text: "a" }, "INVALID_INPUT", '"whitespaceMode" is required');
    fails({ operation: "normalizeWhitespace", text: "a", whitespaceMode: "squeeze" as never }, "INVALID_INPUT", "collapse, removeAll");
  });
});

describe("split and join", () => {
  test("splits at a literal separator", () => {
    const out = call({ operation: "split", text: "a,b,,c", separator: "," });
    assert.deepEqual(out, { operation: "split", items: ["a", "b", "", "c"], count: 4 });
  });

  test("trimParts and removeEmpty", () => {
    assert.deepEqual(call({ operation: "split", text: " a , b ,, c ", separator: ",", trimParts: true, removeEmpty: true }).items, ["a", "b", "c"]);
  });

  test("limit keeps the rest in the last part", () => {
    assert.deepEqual(call({ operation: "split", text: "a=b=c", separator: "=", limit: 2 }).items, ["a", "b=c"]);
    assert.deepEqual(call({ operation: "split", text: "a=b=c", separator: "=", limit: 1 }).items, ["a=b=c"]);
    assert.deepEqual(call({ operation: "split", text: "a=b=c", separator: "=", limit: 9 }).items, ["a", "b", "c"]);
  });

  test("limit 0 means no limit and a negative limit fails", () => {
    assert.deepEqual(call({ operation: "split", text: "a=b=c", separator: "=", limit: 0 }).items, ["a", "b", "c"]);
    assert.deepEqual(call({ operation: "split", text: "a=b=c", separator: "=", useRegex: true, limit: 0 }).items, ["a", "b", "c"]);
    fails({ operation: "split", text: "a=b=c", separator: "=", limit: -1 }, "INVALID_INPUT", "from 0 to 100000");
  });

  test("text without the separator gives one part, and empty text gives one empty part", () => {
    assert.deepEqual(call({ operation: "split", text: "abc", separator: "," }).items, ["abc"]);
    assert.deepEqual(call({ operation: "split", text: "", separator: "," }).items, [""]);
  });

  test("a multi-character separator and escapes", () => {
    assert.deepEqual(call({ operation: "split", text: "a--b--c", separator: "--" }).items, ["a", "b", "c"]);
    assert.deepEqual(call({ operation: "split", text: "a\nb\nc", separator: "\\n", interpretEscapes: true }).items, ["a", "b", "c"]);
  });

  test("splits at a regex without adding capture groups", () => {
    assert.deepEqual(call({ operation: "split", text: "a1b22c", separator: "(\\d+)", useRegex: true }).items, ["a", "b", "c"]);
    assert.deepEqual(call({ operation: "split", text: "a, b;c", separator: "[,;]\\s*", useRegex: true }).items, ["a", "b", "c"]);
  });

  test("a regex separator honours limit and flags", () => {
    assert.deepEqual(call({ operation: "split", text: "aXbxc", separator: "x", useRegex: true, flags: "i", limit: 2 }).items, ["a", "bxc"]);
  });

  test("a regex that matches the empty string splits between characters and never at the ends", () => {
    assert.deepEqual(call({ operation: "split", text: "abc", separator: "(?:)", useRegex: true }).items, ["a", "b", "c"]);
    assert.deepEqual(call({ operation: "split", text: "a😀b", separator: "(?:)", useRegex: true }).items, ["a", "😀", "b"]);
    assert.deepEqual(call({ operation: "split", text: "a,b", separator: ",|x*", useRegex: true }).items, ["a", "b"]);
  });

  test("an empty separator and a bad regex are refused", () => {
    fails({ operation: "split", text: "abc", separator: "" }, "INVALID_INPUT", "must not be empty");
    fails({ operation: "split", text: "abc", separator: "(", useRegex: true }, "INVALID_REGEX");
    fails({ operation: "split", text: "abc", separator: "(a+)+$", useRegex: true }, "UNSAFE_REGEX");
    fails({ operation: "split", text: "abc" }, "INVALID_INPUT", '"separator" is required');
  });

  test("join works with a separator and with skipEmpty", () => {
    assert.deepEqual(call({ operation: "join", items: ["a", "", "b"], separator: "-" }), { operation: "join", text: "a--b", count: 3 });
    assert.equal(call({ operation: "join", items: ["a", "", "b"], separator: "-", skipEmpty: true }).text, "a-b");
    assert.equal(call({ operation: "join", items: [] }).text, "");
    assert.equal(call({ operation: "join", items: ["a", "b"] }).text, "ab");
  });

  test("join accepts escapes in the separator and needs items", () => {
    assert.equal(call({ operation: "join", items: ["a", "b"], separator: "\\n", interpretEscapes: true }).text, "a\nb");
    fails({ operation: "join" }, "INVALID_INPUT", '"items" is required');
    fails({ operation: "join", items: ["a", 1 as never] }, "INVALID_INPUT", "list of strings");
  });
});

describe("line operations", () => {
  test("sortLines orders by code point and keeps the final line break", () => {
    assert.equal(textOf({ operation: "sortLines", text: "b\nB\na\né\n" }), "B\na\nb\né\n");
    assert.equal(textOf({ operation: "sortLines", text: "b\nB\na", descending: true }), "b\na\nB");
  });

  test("sortLines compares by code point, not by UTF-16 unit", () => {
    assert.equal(textOf({ operation: "sortLines", text: "😀\n￮" }), "￮\n😀");
  });

  test("sortLines in locale mode sorts like a dictionary and can be numeric", () => {
    assert.equal(textOf({ operation: "sortLines", text: "z\né\ne" }), "e\nz\né");
    assert.equal(textOf({ operation: "sortLines", text: "z\né\ne", sortMode: "locale", locale: "fr" }), "e\né\nz");
    assert.equal(textOf({ operation: "sortLines", text: "item 10\nitem 2\nitem 1", sortMode: "locale", numeric: true }), "item 1\nitem 2\nitem 10");
    assert.equal(textOf({ operation: "sortLines", text: "item 10\nitem 2\nitem 1", sortMode: "locale" }), "item 1\nitem 10\nitem 2");
    assert.equal(textOf({ operation: "sortLines", text: "b\nA\na\nB", sortMode: "locale", caseSensitive: false, locale: "en" }).toLowerCase(), "a\na\nb\nb");
  });

  test("sortLines keeps CRLF line breaks", () => {
    assert.equal(textOf({ operation: "sortLines", text: "b\r\na\r\n" }), "a\r\nb\r\n");
  });

  test("sortLines refuses a bad locale and a bad mode", () => {
    fails({ operation: "sortLines", text: "a", sortMode: "locale", locale: "x y" }, "INVALID_LOCALE");
    fails({ operation: "sortLines", text: "a", sortMode: "alpha" as never }, "INVALID_INPUT");
  });

  test("uniqueLines keeps the first of each and counts what it removed", () => {
    const out = call({ operation: "uniqueLines", text: "a\nb\na\nc\nb" });
    assert.equal(out.text, "a\nb\nc");
    assert.equal(out.count, 2);
  });

  test("uniqueLines can ignore case", () => {
    assert.equal(textOf({ operation: "uniqueLines", text: "Apple\napple\nAPPLE\nPear", caseSensitive: false }), "Apple\nPear");
    assert.equal(textOf({ operation: "uniqueLines", text: "Apple\napple" }), "Apple\napple");
  });

  test("removeEmptyLines removes blank lines by default and counts them", () => {
    const out = call({ operation: "removeEmptyLines", text: "a\n\n  \nb\n" });
    assert.equal(out.text, "a\nb\n");
    assert.equal(out.count, 2);
  });

  test("removeEmptyLines can keep white-space-only lines", () => {
    assert.equal(textOf({ operation: "removeEmptyLines", text: "a\n\n  \nb", blankIsEmpty: false }), "a\n  \nb");
  });

  test("reverseLines reverses the order and keeps the line break style", () => {
    assert.equal(textOf({ operation: "reverseLines", text: "a\r\nb\r\nc" }), "c\r\nb\r\na");
    assert.equal(textOf({ operation: "reverseLines", text: "a\nb\n" }), "b\na\n");
  });

  test("empty text and a lone line break survive every line operation", () => {
    for (const operation of ["sortLines", "uniqueLines", "reverseLines"] as const) {
      assert.equal(textOf({ operation, text: "" }), "");
      assert.equal(textOf({ operation, text: "\n" }), "\n");
    }
    assert.equal(textOf({ operation: "removeEmptyLines", text: "\n\n" }), "");
  });
});

test("normalization enforces the output limit after expansion", () => {
  fails({ operation: "normalizeUnicode", text: "\uFDFA".repeat(230_000), form: "NFKD" }, "OUTPUT_TOO_LARGE");
});
