import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, textOf } from "./helpers.ts";

const kase = (text: string, caseType: string, locale?: string) =>
  textOf({ operation: "changeCase", text, caseType: caseType as never, locale });

describe("changeCase", () => {
  test("upper and lower use full Unicode mapping", () => {
    assert.equal(kase("straße é", "upper"), "STRASSE É");
    assert.equal(kase("ÉCOLE ΑΣ", "lower"), "école ας");
  });

  test("localeUpper and localeLower follow the language", () => {
    assert.equal(kase("istanbul", "localeUpper", "tr"), "İSTANBUL");
    assert.equal(kase("ISTANBUL", "localeLower", "tr"), "ıstanbul");
    assert.equal(kase("istanbul", "localeUpper", "en"), "ISTANBUL");
  });

  test("a bad language tag is named", () => {
    fails({ operation: "changeCase", text: "a", caseType: "localeUpper", locale: "not a tag" }, "INVALID_LOCALE", "BCP 47");
  });

  test("capitalize upper-cases the first letter and lower-cases the rest", () => {
    assert.equal(kase("hELLO wORLD", "capitalize"), "Hello world");
    assert.equal(kase("", "capitalize"), "");
    assert.equal(kase("😀abc", "capitalize"), "😀abc");
    assert.equal(kase("école", "capitalize"), "École");
  });

  test("title capitalizes each word and keeps punctuation and apostrophes", () => {
    assert.equal(kase("the QUICK brown-fox's tail, 2nd", "title"), "The Quick Brown-Fox's Tail, 2nd");
    assert.equal(kase("école über alles", "title"), "École Über Alles");
  });

  test("camel, pascal, kebab, snake, constant and start split words the same way", () => {
    const text = "XMLHttpRequest fooBar2Baz hello_world-again";
    assert.equal(kase(text, "camel"), "xmlHttpRequestFooBar2BazHelloWorldAgain");
    assert.equal(kase(text, "pascal"), "XmlHttpRequestFooBar2BazHelloWorldAgain");
    assert.equal(kase(text, "kebab"), "xml-http-request-foo-bar-2-baz-hello-world-again");
    assert.equal(kase(text, "snake"), "xml_http_request_foo_bar_2_baz_hello_world_again");
    assert.equal(kase(text, "constant"), "XML_HTTP_REQUEST_FOO_BAR_2_BAZ_HELLO_WORLD_AGAIN");
    assert.equal(kase(text, "start"), "Xml Http Request Foo Bar 2 Baz Hello World Again");
  });

  test("word case conversion keeps accents and non-Latin letters (it is not slugify)", () => {
    assert.equal(kase("Café crème brûlée", "kebab"), "café-crème-brûlée");
    assert.equal(kase("Привет мир", "snake"), "привет_мир");
    assert.equal(kase("你好 世界", "kebab"), "你好-世界");
  });

  test("a combining accent stays inside its word", () => {
    assert.equal(kase("café au lait", "kebab"), "café-au-lait");
  });

  test("a combining accent after an upper-case letter stays inside its word", () => {
    assert.equal(kase("A\u0301a", "snake"), "a\u0301a");
    assert.equal(kase("A\u0301B\u0301c", "snake"), "a\u0301_b\u0301c");
  });

  test("apostrophes are dropped inside words", () => {
    assert.equal(kase("Don't stop", "camel"), "dontStop");
    assert.equal(kase("Don’t stop", "snake"), "dont_stop");
  });

  test("punctuation only gives an empty result", () => {
    assert.equal(kase("--- ___ !!!", "kebab"), "");
  });

  test("an unknown case type is named with the allowed list", () => {
    fails({ operation: "changeCase", text: "a", caseType: "shout" as never }, "INVALID_INPUT", "upper, lower");
    fails({ operation: "changeCase", text: "a" }, "INVALID_INPUT", '"caseType" is required');
  });

  test("changed is false when the text already has the case", () => {
    assert.equal(call({ operation: "changeCase", text: "abc", caseType: "lower" }).changed, false);
  });
});

describe("trim", () => {
  test("trims Unicode white space from both ends by default", () => {
    assert.equal(textOf({ operation: "trim", text: " \t\n\u00A0\u3000x y\u2003\uFEFF\u0085 " }), "x y");
  });

  test("trims one side", () => {
    assert.equal(textOf({ operation: "trim", text: "  a  ", side: "start" }), "a  ");
    assert.equal(textOf({ operation: "trim", text: "  a  ", side: "end" }), "  a");
  });

  test("trims a set of characters", () => {
    assert.equal(textOf({ operation: "trim", text: "--==a-b==--", characters: "-=" }), "a-b");
    assert.equal(textOf({ operation: "trim", text: "xxhixx", characters: "x", side: "end" }), "xxhi");
  });

  test("a set of characters works per code point", () => {
    assert.equal(textOf({ operation: "trim", text: "😀😀hi😀", characters: "😀" }), "hi");
  });

  test("trims a string as one unit, again and again", () => {
    assert.equal(textOf({ operation: "trim", text: "ababXab", trimString: "ab" }), "X");
    assert.equal(textOf({ operation: "trim", text: "abaXba", trimString: "ab" }), "aXba");
    assert.equal(textOf({ operation: "trim", text: "baXab", trimString: "ab" }), "baX");
    assert.equal(textOf({ operation: "trim", text: "ababab", trimString: "ab" }), "");
    assert.equal(textOf({ operation: "trim", text: "aaa", trimString: "aa" }), "a");
  });

  test("characters and trimString together are refused", () => {
    fails({ operation: "trim", text: "a", characters: "a", trimString: "a" }, "INVALID_INPUT", "not both");
  });

  test("interpretEscapes lets characters name a line break", () => {
    assert.equal(textOf({ operation: "trim", text: "\n\nabc\n", characters: "\\n", interpretEscapes: true }), "abc");
  });

  test("empty and all-white-space text trim to empty", () => {
    assert.equal(textOf({ operation: "trim", text: "" }), "");
    assert.equal(textOf({ operation: "trim", text: "   \n\t" }), "");
  });

  test("an unknown side is named", () => {
    fails({ operation: "trim", text: "a", side: "left" as never }, "INVALID_INPUT", "start, end, both");
  });

  test("a long run of white space trims in linear time", () => {
    const started = Date.now();
    assert.equal(textOf({ operation: "trim", text: `${" ".repeat(900_000)}x${" ".repeat(90_000)}` }), "x");
    assert.ok(Date.now() - started < 3_000);
  });
});

describe("pad", () => {
  test("pads the start by default", () => {
    assert.equal(textOf({ operation: "pad", text: "5", targetLength: 3, padString: "0" }), "005");
  });

  test("pads the end and both sides", () => {
    assert.equal(textOf({ operation: "pad", text: "ab", targetLength: 5, side: "end", padString: "." }), "ab...");
    assert.equal(textOf({ operation: "pad", text: "ab", targetLength: 5, side: "both", padString: "*" }), "*ab**");
    assert.equal(textOf({ operation: "pad", text: "ab", targetLength: 6, side: "both", padString: "*" }), "**ab**");
  });

  test("repeats and cuts a long filler", () => {
    assert.equal(textOf({ operation: "pad", text: "x", targetLength: 6, padString: "abc" }), "abcabx");
  });

  test("never cuts text that is long enough", () => {
    const out = call({ operation: "pad", text: "abcdef", targetLength: 3 });
    assert.equal(out.text, "abcdef");
    assert.equal(out.changed, false);
  });

  test("counts graphemes, so an emoji family and a combining accent count as one", () => {
    const family = "👨\u200D👩\u200D👧\u200D👦";
    assert.equal(textOf({ operation: "pad", text: family, targetLength: 3, padString: "-" }), `--${family}`);
    assert.equal(textOf({ operation: "pad", text: "é", targetLength: 2, padString: "-" }), "-é");
  });

  test("code point unit counts every code point", () => {
    assert.equal(textOf({ operation: "pad", text: "é", targetLength: 3, padString: "-", unit: "codePoint" }), "-é");
  });

  test("an emoji filler is never split", () => {
    assert.equal(textOf({ operation: "pad", text: "a", targetLength: 4, padString: "😀😁" }), "😀😁😀a");
  });

  test("an empty filler, a missing length and a huge length are refused", () => {
    fails({ operation: "pad", text: "a" }, "INVALID_INPUT", '"targetLength" is required');
    fails({ operation: "pad", text: "a", targetLength: 2_000_000 }, "INVALID_INPUT", "whole number from 0");
    fails({ operation: "pad", text: "a", targetLength: -1 }, "INVALID_INPUT", "whole number from 0");
    fails({ operation: "pad", text: "a", targetLength: 1.5 }, "INVALID_INPUT", "whole number from 0");
  });

  test("a multi-character filler is judged by the length it emits, not by its whole length", () => {
    const out = textOf({ operation: "pad", text: "a", targetLength: 5_000, padString: "x".repeat(1_000) });
    assert.equal(out.length, 5_000);
    const emoji = textOf({ operation: "pad", text: "a", targetLength: 1_000_000, padString: "😀😀😀😀😀😀" });
    assert.equal(emoji.length, 1_999_999);
  });

  test("a result above the output limit is refused", () => {
    const heavy = `e${"\u0301".repeat(9)}`;
    fails({ operation: "pad", text: "a", targetLength: 1_000_000, padString: heavy }, "OUTPUT_TOO_LARGE");
    fails({ operation: "pad", text: "a", targetLength: 1_000_000, side: "both", padString: heavy }, "OUTPUT_TOO_LARGE");
  });
});

test("rejects grapheme padding that merges with an adjacent grapheme", () => {
  fails({ operation: "pad", text: "a", targetLength: 2, padString: "\u0301", side: "end" }, "INVALID_INPUT", "adjacent graphemes");
});
