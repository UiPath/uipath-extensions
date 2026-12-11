import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, textOf } from "./helpers.ts";

const enc = (text: string, format: string, extra: object = {}) =>
  textOf({ operation: "encode", text, format: format as never, ...extra });
const dec = (text: string, format: string, extra: object = {}) =>
  textOf({ operation: "decode", text, format: format as never, ...extra });

describe("encode and decode bytes", () => {
  test("base64 round trip of non-ASCII text and emoji", () => {
    const text = "héllo 😀 你好";
    assert.equal(enc(text, "base64"), Buffer.from(text).toString("base64"));
    assert.equal(dec(enc(text, "base64"), "base64"), text);
  });

  test("base64url uses - and _ and needs no padding", () => {
    assert.equal(enc("ûÿ?>", "base64"), "w7vDvz8+");
    assert.equal(enc("ûÿ?>", "base64url"), "w7vDvz8-");
    assert.equal(dec("w7vDvz8-", "base64url"), "ûÿ?>");
    assert.equal(enc("a", "base64url"), "YQ");
    assert.equal(dec("YQ", "base64url"), "a");
    assert.equal(dec("YQ==", "base64url"), "a");
  });

  test("hex is lower case and decodes either case", () => {
    assert.equal(enc("hé", "hex"), "68c3a9");
    assert.equal(dec("68C3A9", "hex"), "hé");
    assert.equal(dec("68 c3\na9", "hex"), "hé");
  });

  test("decode accepts line-wrapped base64 and missing padding", () => {
    assert.equal(dec("aGVs\nbG8=", "base64"), "hello");
    assert.equal(dec("aGVsbG8", "base64"), "hello");
    assert.equal(dec("", "base64"), "");
  });

  test("decode refuses bad base64 instead of guessing", () => {
    fails({ operation: "decode", text: "a$b=", format: "base64" }, "DECODE_FAILED", "not base64");
    fails({ operation: "decode", text: "YQ=a", format: "base64" }, "DECODE_FAILED", "not base64");
    fails({ operation: "decode", text: "Y", format: "base64" }, "DECODE_FAILED", "bad length");
    fails({ operation: "decode", text: "YQ=", format: "base64" }, "DECODE_FAILED", "bad length");
    fails({ operation: "decode", text: "a-b_", format: "base64" }, "DECODE_FAILED", "base64url");
    fails({ operation: "decode", text: "a+b/", format: "base64url" }, "DECODE_FAILED", "base64 ");
  });

  test("decode refuses bad hex", () => {
    fails({ operation: "decode", text: "abc", format: "hex" }, "DECODE_FAILED", "odd number");
    fails({ operation: "decode", text: "zz", format: "hex" }, "DECODE_FAILED", "not hex");
  });

  test("decode refuses bytes that are not valid UTF-8", () => {
    fails({ operation: "decode", text: "ff", format: "hex" }, "DECODE_FAILED", "not valid utf-8");
    fails({ operation: "decode", text: "c0af", format: "hex" }, "DECODE_FAILED", "not valid utf-8");
  });

  test("other charsets: utf-16le, utf-16be, latin1 and ascii", () => {
    assert.equal(enc("aé", "hex", { charset: "utf-16le" }), "6100e900");
    assert.equal(enc("aé", "hex", { charset: "utf-16be" }), "006100e9");
    assert.equal(enc("aé", "hex", { charset: "iso-8859-1" }), "61e9");
    assert.equal(enc("aé", "hex", { charset: "latin1" }), "61e9");
    assert.equal(enc("abc", "hex", { charset: "us-ascii" }), "616263");
    assert.equal(enc("😀", "hex", { charset: "utf-16le" }), "3dd800de");
    assert.equal(dec("6100e900", "hex", { charset: "UTF-16LE" }), "aé");
    assert.equal(dec("006100e9", "hex", { charset: "utf-16be" }), "aé");
    assert.equal(dec("61e9", "hex", { charset: "iso-8859-1" }), "aé");
    assert.equal(dec("3dd800de", "hex", { charset: "utf-16le" }), "😀");
  });

  test("decode accepts other WHATWG labels", () => {
    assert.equal(dec("80", "hex", { charset: "windows-1252" }), "€");
    assert.equal(dec("82a0", "hex", { charset: "shift_jis" }), "あ");
  });

  test("a character that the charset cannot hold is named with its position", () => {
    fails({ operation: "encode", text: "ab€", format: "base64", charset: "iso-8859-1" }, "UNMAPPABLE_CHARACTER", "U+20AC at position 2");
    fails({ operation: "encode", text: "é", format: "hex", charset: "us-ascii" }, "UNMAPPABLE_CHARACTER", "U+00E9");
    fails({ operation: "decode", text: "e9", format: "hex", charset: "us-ascii" }, "DECODE_FAILED", "not US-ASCII");
  });

  test("an unknown charset is named with the supported list", () => {
    fails({ operation: "encode", text: "a", format: "hex", charset: "klingon" }, "UNSUPPORTED_CHARSET", "utf-16le");
    fails({ operation: "decode", text: "61", format: "hex", charset: "klingon" }, "UNSUPPORTED_CHARSET", "WHATWG");
    fails({ operation: "encode", text: "a", format: "hex", charset: "windows-1252" }, "UNSUPPORTED_CHARSET", "Encoding supports");
  });

  test("a byte order mark can be added and stripped", () => {
    assert.equal(enc("a", "hex", { addBom: true }), "efbbbf61");
    assert.equal(enc("a", "hex", { addBom: true, charset: "utf-16le" }), "fffe6100");
    assert.equal(enc("a", "hex", { addBom: true, charset: "utf-16be" }), "feff0061");
    assert.equal(dec("efbbbf61", "hex"), "a");
    assert.equal(dec("efbbbf61", "hex", { stripBom: false }), "\uFEFFa");
    assert.equal(dec("fffe6100", "hex", { charset: "utf-16le" }), "a");
  });

  test("a lone surrogate is refused where it cannot be encoded", () => {
    fails({ operation: "encode", text: "a\ud800", format: "base64" }, "INVALID_UNICODE", "lone surrogate");
    fails({ operation: "encode", text: "a\udc00", format: "hex", charset: "utf-16le" }, "INVALID_UNICODE");
    fails({ operation: "encode", text: "a\ud800", format: "url" }, "INVALID_UNICODE");
  });

  test("a missing or unknown format is named", () => {
    fails({ operation: "encode", text: "a" }, "INVALID_INPUT", '"format" is required');
    fails({ operation: "decode", text: "a", format: "rot13" as never }, "INVALID_INPUT", "base64, base64url, hex, url, html, xml");
  });
});

describe("url encoding", () => {
  test("component escapes reserved characters and UTF-8 bytes", () => {
    assert.equal(enc("a b&c=d/é?", "url"), "a%20b%26c%3Dd%2F%C3%A9%3F");
    assert.equal(dec("a%20b%26c%3Dd%2F%C3%A9%3F", "url"), "a b&c=d/é?");
  });

  test("uri scope keeps the characters a URL needs", () => {
    assert.equal(enc("https://x.org/a b?q=é#f", "url", { urlScope: "uri" }), "https://x.org/a%20b?q=%C3%A9#f");
    assert.equal(dec("a%20b%2Fc", "url", { urlScope: "uri" }), "a b%2Fc");
  });

  test("plusAsSpace writes and reads form encoding", () => {
    assert.equal(enc("a b c", "url", { plusAsSpace: true }), "a+b+c");
    assert.equal(enc("a+b", "url", { plusAsSpace: true }), "a%2Bb");
    assert.equal(dec("a+b%2Bc", "url", { plusAsSpace: true }), "a b+c");
    assert.equal(dec("a+b", "url"), "a+b");
  });

  test("decode refuses a broken percent sequence", () => {
    fails({ operation: "decode", text: "100%", format: "url" }, "DECODE_FAILED", "percent");
    fails({ operation: "decode", text: "%E0%A4%A", format: "url" }, "DECODE_FAILED", "percent");
    fails({ operation: "decode", text: "%FF", format: "url" }, "DECODE_FAILED", "UTF-8");
  });
});

describe("html and xml entities", () => {
  test("encode minimal escapes the five characters", () => {
    assert.equal(enc(`<a href="x">Tom & 'Jerry'</a>`, "html"), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
    assert.equal(enc(`'`, "xml"), "&apos;");
  });

  test("encode nonAscii writes numeric entities, one per code point", () => {
    assert.equal(enc("café 😀", "html", { entityScope: "nonAscii" }), "caf&#xE9; &#x1F600;");
    assert.equal(enc("~\u007f", "html", { entityScope: "nonAscii" }), "~&#x7F;");
  });

  test("xml refuses characters that XML 1.0 cannot hold", () => {
    fails({ operation: "encode", text: "a\u0001b", format: "xml" }, "UNMAPPABLE_CHARACTER", "U+0001");
    assert.equal(enc("a\tb\nc\r", "xml"), "a\tb\nc\r");
  });

  test("xml refuses a lone surrogate but accepts a supplementary character", () => {
    fails({ operation: "encode", text: "a\ud800", format: "xml" }, "UNMAPPABLE_CHARACTER", "U+D800");
    fails({ operation: "encode", text: "\udc00a", format: "xml", entityScope: "nonAscii" }, "UNMAPPABLE_CHARACTER", "U+DC00");
    assert.equal(enc("a😀", "xml"), "a😀");
    assert.equal(enc("a😀", "xml", { entityScope: "nonAscii" }), "a&#x1F600;");
  });

  test("html decode handles named, decimal and hex references", () => {
    assert.equal(dec("&lt;b&gt; &amp; &quot;hi&quot; &apos;", "html"), `<b> & "hi" '`);
    assert.equal(dec("&eacute;&Eacute;&nbsp;&copy;&euro;&hellip;&mdash;&alpha;&Omega;&sigmaf;", "html"), "éÉ\u00A0©€…—αΩς");
    assert.equal(dec("&#233;&#xE9;&#xe9;&#x1F600;&#128512;", "html"), "ééé😀😀");
  });

  test("html decode is a single pass, so &amp;lt; becomes &lt;", () => {
    assert.equal(dec("&amp;lt;", "html"), "&lt;");
  });

  test("html decode leaves unknown names and missing semicolons alone", () => {
    assert.equal(dec("&nosuch; &amp &lt", "html"), "&nosuch; &amp &lt");
    assert.equal(dec("AT&T and &", "html"), "AT&T and &");
  });

  test("html decode maps invalid numeric references like a browser", () => {
    assert.equal(dec("&#0;&#xD800;&#x110000;&#99999999;", "html"), "����");
    assert.equal(dec("&#x80;&#150;&#x9F;", "html"), "€–Ÿ");
  });

  test("xml decode knows only the five names and leaves the rest", () => {
    assert.equal(dec("&lt;&gt;&amp;&quot;&apos;&#233;", "xml"), `<>&"'é`);
    assert.equal(dec("&eacute;&nbsp;", "xml"), "&eacute;&nbsp;");
    assert.equal(dec("&#0;&#1;&#xD800;&#x110000;", "xml"), "&#0;&#1;&#xD800;&#x110000;");
  });

  test("the named entity table has the HTML 4 Latin-1 range intact", () => {
    const names = ["nbsp", "iexcl", "yuml", "szlig", "divide", "times", "Agrave", "ntilde"];
    const expected = [0xa0, 0xa1, 0xff, 0xdf, 0xf7, 0xd7, 0xc0, 0xf1];
    names.forEach((name, i) => assert.equal(dec(`&${name};`, "html"), String.fromCharCode(expected[i] as number), name));
  });

  test("a huge text of references decodes in linear time", () => {
    const started = Date.now();
    assert.equal(dec("&amp;".repeat(150_000), "html").length, 150_000);
    assert.ok(Date.now() - started < 3_000);
  });
});

describe("stripTags", () => {
  test("removes tags and decodes entities, with line breaks for block tags", () => {
    assert.equal(textOf({ operation: "stripTags", text: "<p>Hi <b>there</b> &amp; you</p><p>Bye</p>" }), "Hi there & you\nBye\n");
  });

  test("br and li give line breaks, inline tags do not", () => {
    assert.equal(textOf({ operation: "stripTags", text: "a<br>b<br/>c<ul><li>x</li><li>y</li></ul>d" }), "a\nb\nc\nx\ny\nd");
    assert.equal(textOf({ operation: "stripTags", text: "<span>a</span><em>b</em>" }), "ab");
  });

  test("preserveLineBreaks false uses a space", () => {
    assert.equal(textOf({ operation: "stripTags", text: "<p>a</p><p>b</p>", preserveLineBreaks: false }), "a b ");
  });

  test("drops script and style content and comments", () => {
    assert.equal(textOf({ operation: "stripTags", text: "a<script>if (1 < 2) alert('x')</script>b<style>p{}</style>c<!-- <b>no</b> -->d" }), "abcd");
    assert.equal(textOf({ operation: "stripTags", text: "a<SCRIPT type=x>1</SCRIPT >b" }), "ab");
  });

  test("a longer tag name does not close script or style", () => {
    assert.equal(textOf({ operation: "stripTags", text: 'a<script>"</scriptx>";x()</script>b' }), "ab");
    assert.equal(textOf({ operation: "stripTags", text: "a<style>p{}</style-x>q{}</style>b" }), "ab");
    assert.equal(textOf({ operation: "stripTags", text: "a<script>1</script/>b" }), "ab");
    assert.equal(textOf({ operation: "stripTags", text: "a<script>1</SCRIPT\n>b" }), "ab");
  });

  test("an attribute can hold a > without ending the tag", () => {
    assert.equal(textOf({ operation: "stripTags", text: `<a title="x > y" href='a>b'>link</a>` }), "link");
  });

  test("a < that does not start a tag stays as text", () => {
    assert.equal(textOf({ operation: "stripTags", text: "if a < b and 3<4 then" }), "if a < b and 3<4 then");
  });

  test("an unterminated tag, script or comment drops the rest like a browser", () => {
    assert.equal(textOf({ operation: "stripTags", text: "a <b unfinished" }), "a ");
    assert.equal(textOf({ operation: "stripTags", text: "a<script>never closed" }), "a");
    assert.equal(textOf({ operation: "stripTags", text: "a<!-- never closed" }), "a");
  });

  test("decodeEntities false keeps entities, and tags that come from entities are not stripped", () => {
    assert.equal(textOf({ operation: "stripTags", text: "<p>&lt;b&gt; &amp;</p>", decodeEntities: false }), "&lt;b&gt; &amp;\n");
    assert.equal(textOf({ operation: "stripTags", text: "&lt;script&gt;x&lt;/script&gt;" }), "<script>x</script>");
  });

  test("handles doctype and processing instruction, and treats CDATA as an HTML bogus comment", () => {
    assert.equal(textOf({ operation: "stripTags", text: "<!DOCTYPE html><?xml version='1.0'?>a<![CDATA[b]]>c" }), "ac");
  });

  test("a large document with many tags strips in linear time", () => {
    const started = Date.now();
    const out = textOf({ operation: "stripTags", text: "<script>x</script><b>y</b>".repeat(20_000) });
    assert.equal(out, "y".repeat(20_000));
    assert.ok(Date.now() - started < 3_000);
  });
});

describe("filterCharacters", () => {
  test("keeps digits", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "a1-b2 c3!", filterMode: "keep", classes: ["digits"] }), "123");
  });

  test("removes letters, including accented ones and their combining marks", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "café été 123", filterMode: "remove", classes: ["letters"] }), "  123");
  });

  test("removes punctuation and symbols", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "a, b! $5 + 3 = 8?", filterMode: "remove", classes: ["punctuation", "symbols"] }), "a b 5  3  8");
  });

  test("keeps letters and white space, drops the rest, in any script", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "Привет, 世界! 123", filterMode: "keep", classes: ["letters", "whitespace"] }), "Привет 世界 ");
  });

  test("digits include other scripts' decimal digits", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "a١٢b3", filterMode: "keep", classes: ["digits"] }), "١٢3");
  });

  test("extra characters are matched too, per code point", () => {
    assert.equal(textOf({ operation: "filterCharacters", text: "a-b_c😀", filterMode: "remove", characters: "-_😀" }), "abc");
    assert.equal(textOf({ operation: "filterCharacters", text: "a-b_c", filterMode: "keep", classes: ["digits"], characters: "-" }), "-");
  });

  test("a mode and a class or character set are required", () => {
    fails({ operation: "filterCharacters", text: "a", classes: ["digits"] }, "INVALID_INPUT", '"filterMode" is required');
    fails({ operation: "filterCharacters", text: "a", filterMode: "keep" }, "INVALID_INPUT", "classes");
    fails({ operation: "filterCharacters", text: "a", filterMode: "keep", classes: ["emoji" as never] }, "INVALID_INPUT", "letters, digits");
  });
});

describe("count", () => {
  test("counts every unit for ASCII text", () => {
    const out = call({ operation: "count", text: "Hello world. Second line!\n\nThird." });
    assert.deepEqual(out.counts, {
      characters: 33,
      codePoints: 33,
      utf16Units: 33,
      bytes: 33,
      words: 5,
      sentences: 3,
      lines: 3,
      paragraphs: 2,
    });
  });

  test("keeps characters, code points, UTF-16 units and bytes apart", () => {
    const text = "é👨\u200D👩\u200D👧";
    const counts = call({ operation: "count", text }).counts;
    assert.equal(counts?.characters, 2);
    assert.equal(counts?.codePoints, 7);
    assert.equal(counts?.utf16Units, 10);
    assert.equal(counts?.bytes, 1 + 2 + 4 + 3 + 4 + 3 + 4);
  });

  test("counts words in other scripts and ignores punctuation", () => {
    assert.equal(call({ operation: "count", text: "Привет, мир! café-crème" }).counts?.words, 4);
    assert.equal(call({ operation: "count", text: "... --- !!!" }).counts?.words, 0);
  });

  test("empty text counts to zero lines and paragraphs", () => {
    const counts = call({ operation: "count", text: "" }).counts;
    assert.deepEqual(counts, { characters: 0, codePoints: 0, utf16Units: 0, bytes: 0, words: 0, sentences: 0, lines: 0, paragraphs: 0 });
  });

  test("a final line break does not add a line, CRLF counts once", () => {
    assert.equal(call({ operation: "count", text: "a\nb\n" }).counts?.lines, 2);
    assert.equal(call({ operation: "count", text: "a\r\nb\r\n\r\nc" }).counts?.lines, 4);
    assert.equal(call({ operation: "count", text: "a\r\nb\r\n\r\nc" }).counts?.paragraphs, 2);
  });

  test("occurrences counts a search without overlap and can ignore case", () => {
    assert.equal(call({ operation: "count", text: "aaaa", search: "aa" }).counts?.occurrences, 2);
    assert.equal(call({ operation: "count", text: "Ab ab AB", search: "ab", caseSensitive: false }).counts?.occurrences, 3);
    assert.equal(call({ operation: "count", text: "Ab ab AB", search: "ab" }).counts?.occurrences, 1);
    assert.equal(call({ operation: "count", text: "abc", search: "z" }).counts?.occurrences, 0);
    assert.equal(call({ operation: "count", text: "abc" }).counts?.occurrences, undefined);
  });

  test("an empty search is refused", () => {
    fails({ operation: "count", text: "abc", search: "" }, "INVALID_INPUT", "must not be empty");
  });
});

describe("operation dispatch", () => {
  test("an unknown operation is named with the list", () => {
    fails({ operation: "shout" as never, text: "a" }, "INVALID_INPUT", "replace, regexReplace");
  });

  test("a prototype name is not an operation", () => {
    fails({ operation: "constructor" as never, text: "a" }, "INVALID_INPUT", '"constructor"');
    fails({ operation: "__proto__" as never, text: "a" }, "INVALID_INPUT");
  });
});

test("URI form mode round-trips literal plus and percent escapes", () => {
  const options = { urlScope: "uri", plusAsSpace: true };
  for (const text of ["a+b c", "%2B +"]) assert.equal(dec(enc(text, "url", options), "url", options), text);
});

test("stripTags ignores closing tags inside script and style attributes", () => {
  for (const tag of ["script", "style"]) assert.equal(textOf({ operation: "stripTags", text: `<${tag} data-x="</${tag}>">x()</${tag}>done` }), "done");
});

test("unterminated script and style tags do not restart scanning", () => {
  for (const tag of ["script", "style"]) assert.doesNotThrow(() => textOf({ operation: "stripTags", text: `</${tag}><${tag} data="unterminated` }));
});
