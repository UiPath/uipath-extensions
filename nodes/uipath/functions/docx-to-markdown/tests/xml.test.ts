import assert from "node:assert/strict";
import { test } from "node:test";
import { child, elements, MAX_XML_DEPTH, MAX_XML_NAMESPACE_CHANGES, parseXml, textContent } from "../functions/_xml.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const parse = (xml: string) => parseXml(xml, "test.xml");

test("parses elements, attributes and text and ignores the prolog and comments", () => {
  const root = parse(`<?xml version="1.0"?><!-- c --><w:a ${W} w:x="1" y='2'><w:b>hi</w:b><!-- inner --><w:c/></w:a>`);
  assert.equal(root.name, "w:a");
  assert.equal(root.attrs["w:x"], "1");
  assert.equal(root.attrs.y, "2");
  assert.deepEqual(elements(root).map((el) => el.name), ["w:b", "w:c"]);
  assert.equal(textContent(child(root, "w:b") ?? root), "hi");
});

test("decodes the predefined and numeric entities and CDATA", () => {
  const root = parse(`<a>&lt;&amp;&gt;&quot;&apos;&#65;&#x42;<![CDATA[<raw & text>]]></a>`);
  assert.equal(textContent(root), `<&>"'AB<raw & text>`);
});

test("an illegal character reference becomes the replacement character", () => {
  assert.equal(textContent(parse("<a>&#0;&#xD800;&#x110000;</a>")), "���");
});

test("entities in attributes are decoded", () => {
  assert.equal(parse(`<a v="x &amp; y &#x41;"/>`).attrs.v, "x & y A");
});

test("any prefix for a known namespace is mapped to the canonical prefix", () => {
  const root = parse(`<q:doc xmlns:q="http://schemas.openxmlformats.org/wordprocessingml/2006/main" q:val="v"><q:p/></q:doc>`);
  assert.equal(root.name, "w:doc");
  assert.equal(root.attrs["w:val"], "v");
  assert.equal(elements(root)[0].name, "w:p");
});

test("a default namespace is mapped and an unknown default namespace keeps bare names", () => {
  assert.equal(parse(`<doc xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><p/></doc>`).name, "w:doc");
  assert.equal(parse(`<Types xmlns="http://example.com/other"><Default/></Types>`).name, "Types");
});

test("a namespace declared on an inner element does not leak out", () => {
  assert.throws(() => parse(`<a><w:b xmlns:w="urn:x"/><w:c/></a>`), { errorCode: "DOCX_CORRUPT_XML", message: /"w" is not declared/ });
});

test("a UTF-8 BOM is accepted", () => {
  assert.equal(parse("\ufeff<a/>").name, "a");
});

const bad: [string, RegExp][] = [
  ["<!DOCTYPE a [<!ENTITY x 'y'>]><a>&x;</a>", /DOCTYPE/],
  ['<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><lolz>&lol;</lolz>', /DOCTYPE/],
  ["<a>&undefined;</a>", /not defined/],
  ["<a>1 & 2</a>", /bare &/],
  ["<a><b></a>", /unexpected closing tag/],
  ["<a></b>", /unexpected closing tag/],
  ["<a>", /not closed/],
  ["<a/><b/>", /more than one root/],
  ["text<a/>", /text outside/],
  ["", /no root element/],
  ["<a", /not finished/],
  ["<a x=1/>", /not quoted/],
  ["<a x/>", /no value/],
  ['<a x="1/>', /not closed/],
  ["<!-- open", /comment is not closed/],
  ["<a><![CDATA[x</a>", /CDATA/],
  ["<?pi", /processing instruction/],
  ["<a / >", /stray/],
  ["< a/>", /no name/],
  ["<a:b/>", /"a" is not declared/],
  ["</a>", /unexpected closing tag/],
];
for (const [xml, message] of bad) {
  test(`rejects ${JSON.stringify(xml.slice(0, 40))}`, () => {
    assert.throws(() => parse(xml), { errorCode: "DOCX_CORRUPT_XML", message });
  });
}

test("names the part and the offset in the message", () => {
  assert.throws(() => parseXml("<a><b></a>", "word/document.xml"), { message: /word\/document\.xml.*offset 6/ });
});

test("nesting deeper than the limit is refused and the limit itself is allowed", () => {
  const nest = (depth: number): string => "<a>".repeat(depth) + "</a>".repeat(depth);
  assert.doesNotThrow(() => parse(nest(MAX_XML_DEPTH)));
  assert.throws(() => parse(nest(MAX_XML_DEPTH + 5)), { errorCode: "DOCX_TOO_LARGE" });
});

test("a billion-laughs style payload is refused without expanding anything", () => {
  const xml = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><lolz>&lol2;</lolz>`;
  assert.throws(() => parse(xml), { errorCode: "DOCX_CORRUPT_XML" });
});

test("attribute names are not an inherited-property vector", () => {
  const root = parse(`<a __proto__="x" constructor="y"/>`);
  assert.equal(Object.getPrototypeOf(root.attrs), null);
  assert.equal(({} as Record<string, unknown>).x, undefined);
});

test("a large flat document parses quickly", () => {
  const xml = `<a>${"<b>text</b>".repeat(200_000)}</a>`;
  const started = performance.now();
  assert.equal(elements(parse(xml)).length, 200_000);
  assert.ok(performance.now() - started < 3000);
});

test("a part that declares too many namespaces is refused quickly", () => {
  const declarations = Array.from({ length: MAX_XML_NAMESPACE_CHANGES + 1 }, (_, i) => `xmlns:p${i}="urn:p${i}"`).join(" ");
  const children = Array.from({ length: 2000 }, (_, i) => `<p${i}:x xmlns:q${i}="urn:q"/>`).join("");
  const started = performance.now();
  assert.throws(() => parse(`<root ${declarations}>${children}</root>`), { errorCode: "DOCX_TOO_LARGE" });
  assert.ok(performance.now() - started < 3000);
});

test("redeclaring a namespace with the same URI is free", () => {
  const same = Array.from({ length: MAX_XML_NAMESPACE_CHANGES * 2 }, () => `<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`).join("");
  assert.equal(elements(parse(`<w:body ${W}>${same}</w:body>`)).length, MAX_XML_NAMESPACE_CHANGES * 2);
});

function countCopiedNamespaceEntries(run: () => void): number {
  const NativeMap = globalThis.Map;
  let copied = 0;
  class CountingMap<K, V> extends NativeMap<K, V> {
    constructor(init?: Iterable<readonly [K, V]> | null) {
      super(init);
      if (init instanceof NativeMap) copied += init.size;
    }
  }
  globalThis.Map = CountingMap as unknown as MapConstructor;
  try {
    run();
  } finally {
    globalThis.Map = NativeMap;
  }
  return copied;
}

test("a part just under the namespace cap copies a bounded number of namespace entries", () => {
  const half = MAX_XML_NAMESPACE_CHANGES / 2;
  const declarations = Array.from({ length: half }, (_, i) => `xmlns:p${i}="urn:p${i}"`).join(" ");
  const declaring = Array.from({ length: half - 1 }, (_, i) => `<p0:x xmlns:q${i}="urn:q"/>`).join("");
  const unchanged = Array.from({ length: half * 4 }, () => `<p0:x xmlns:p0="urn:p0"/>`).join("");
  let root: ReturnType<typeof parse> | undefined;
  const copied = countCopiedNamespaceEntries(() => {
    root = parse(`<root ${declarations}>${declaring}${unchanged}</root>`);
  });
  assert.equal(elements(root as ReturnType<typeof parse>).length, half - 1 + half * 4);
  const scopeSize = half + 1;
  assert.ok(copied <= (half + 1) * scopeSize, `copied ${copied} namespace entries`);
});
