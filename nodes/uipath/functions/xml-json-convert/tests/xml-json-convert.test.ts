import assert from "node:assert/strict";
import { test } from "node:test";
import xmlJsonConvert, {
  jsonToXml,
  MAX_DEPTH,
  MAX_TEXT_CHARS,
  xmlToJson,
} from "../functions/xml-json-convert.ts";

const toJson = (xml: string, typedValues = false, alwaysArray = false): unknown =>
  xmlToJson(xml, typedValues, alwaysArray).data;
const toXml = (value: unknown, rootName = "", pretty = false, declaration = false): string =>
  jsonToXml(JSON.stringify(value), rootName, pretty, declaration).result;

function errorOf(run: () => unknown): { errorCode?: unknown; message: string } {
  try {
    run();
  } catch (error) {
    return error as { errorCode?: unknown; message: string };
  }
  return { message: "no error" };
}
const codeOf = (run: () => unknown): unknown => errorOf(run).errorCode;

test("xmlToJson reads elements, attributes and repeated elements", () => {
  assert.deepEqual(toJson('<order id="7"><item>pen</item><item>ink</item><note>rush</note></order>'), {
    order: { "@id": "7", item: ["pen", "ink"], note: "rush" },
  });
  assert.deepEqual(toJson("<a>hello</a>"), { a: "hello" });
  assert.deepEqual(toJson("<a/>"), { a: "" });
  assert.deepEqual(toJson("<a></a>"), { a: "" });
  assert.deepEqual(toJson("<a><b/><b/><b>x</b></a>"), { a: { b: ["", "", "x"] } });
  assert.deepEqual(toJson("<a x='1' y=\"two\" />"), { a: { "@x": "1", "@y": "two" } });
});

test("xmlToJson puts text beside attributes or children under #text", () => {
  assert.deepEqual(toJson('<price currency="USD">9.50</price>'), { price: { "@currency": "USD", "#text": "9.50" } });
  assert.deepEqual(toJson("<p>Hello <b>big</b> world</p>"), { p: { b: "big", "#text": "Hello  world" } });
});

test("xmlToJson trims plain text and keeps CDATA as written", () => {
  assert.deepEqual(toJson("<a>\n  <b>\n    hi there\n  </b>\n</a>"), { a: { b: "hi there" } });
  assert.deepEqual(toJson("<a><![CDATA[ <b>&amp;</b> ]]></a>"), { a: " <b>&amp;</b> " });
  assert.deepEqual(toJson("<a>x<![CDATA[]]>y</a>"), { a: "xy" });
  assert.deepEqual(toJson("<a><![CDATA[]]]]><![CDATA[>]]></a>"), { a: "]]>" });
});

test("xmlToJson decodes the five named entities and numeric references", () => {
  assert.deepEqual(toJson("<a>&lt;&gt;&amp;&quot;&apos;&#65;&#x1F600;</a>"), { a: "<>&\"'A😀" });
  assert.deepEqual(toJson('<a t="&lt;b&gt; &amp; &#x41;"/>'), { a: { "@t": "<b> & A" } });
  assert.deepEqual(toJson("<a>&amp;lt;</a>"), { a: "&lt;" });
  assert.equal(codeOf(() => toJson("<a>&nbsp;</a>")), "XML_UNKNOWN_ENTITY");
  assert.equal(codeOf(() => toJson("<a>AT&T</a>")), "XML_INVALID");
  assert.equal(codeOf(() => toJson("<a>&#0;</a>")), "XML_INVALID");
  assert.equal(codeOf(() => toJson("<a>&#xD800;</a>")), "XML_INVALID");
  assert.equal(codeOf(() => toJson("<a>&#99999999999999999999;</a>")), "XML_INVALID");
});

test("xmlToJson skips the declaration, comments and processing instructions", () => {
  const xml = '\ufeff<?xml version="1.0" encoding="UTF-8"?>\r\n<!-- head -->\r\n<a><!-- <b/> --><?pi x?><c>1</c></a>\r\n<!-- tail -->\r\n';
  assert.deepEqual(toJson(xml), { a: { c: "1" } });
  assert.deepEqual(toJson("<a>line1\r\nline2\rline3</a>"), { a: "line1\nline2\nline3" });
});

test("xmlToJson keeps namespace prefixes as part of the names", () => {
  assert.deepEqual(
    toJson('<soap:Envelope xmlns:soap="http://example.com/soap"><soap:Body><m:Get xmlns:m="urn:m"/></soap:Body></soap:Envelope>'),
    {
      "soap:Envelope": {
        "@xmlns:soap": "http://example.com/soap",
        "soap:Body": { "m:Get": { "@xmlns:m": "urn:m" } },
      },
    },
  );
});

test("xmlToJson accepts a plain DOCTYPE and refuses one that declares entities", () => {
  assert.deepEqual(toJson('<!DOCTYPE note SYSTEM "note.dtd"><note>x</note>'), { note: "x" });
  const bomb = '<!DOCTYPE a [<!ENTITY x "xxxxxxxxxx"><!ENTITY y "&x;&x;&x;&x;">]><a>&y;</a>';
  assert.equal(codeOf(() => toJson(bomb)), "XML_DOCTYPE");
  const external = '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>';
  assert.equal(codeOf(() => toJson(external)), "XML_DOCTYPE");
  assert.equal(codeOf(() => toJson('<!DOCTYPE a SYSTEM "a.dtd"><a>&x;</a>')), "XML_UNKNOWN_ENTITY");
  assert.equal(codeOf(() => toJson("<a><!DOCTYPE a></a>")), "XML_INVALID");
});

test("xmlToJson turns plain numbers and booleans into values when asked", () => {
  const xml = '<r n="5"><a>10.25</a><b>true</b><c>007</c><d>1e5</d><e>9007199254740993</e><f>-3</f><g></g><h>1.50</h></r>';
  assert.deepEqual(toJson(xml, true), {
    r: { "@n": 5, a: 10.25, b: true, c: "007", d: "1e5", e: "9007199254740993", f: -3, g: "", h: "1.50" },
  });
  assert.deepEqual(toJson("<r><a>10.25</a><b>true</b></r>"), { r: { a: "10.25", b: "true" } });
});

test("xmlToJson puts every child in a list when asked", () => {
  assert.deepEqual(toJson('<items n="1"><item><sku>pen</sku></item></items>', false, true), {
    items: { "@n": "1", item: [{ sku: ["pen"] }] },
  });
  assert.deepEqual(toJson("<a><b/><b/><c/></a>", false, true), { a: { b: ["", ""], c: [""] } });
});

test("xmlToJson keeps element names that look like object properties as plain keys", () => {
  const { result, data } = xmlToJson("<__proto__><constructor>1</constructor><__proto__>2</__proto__><__proto__>3</__proto__></__proto__>");
  assert.equal(result, '{"__proto__":{"constructor":"1","__proto__":["2","3"]}}');
  assert.deepEqual(Object.keys(data as object), ["__proto__"]);
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
  assert.equal(({} as { constructor: unknown }).constructor, Object);
  assert.deepEqual(toJson("<a><toString/><toString/></a>"), { a: { toString: ["", ""] } });
});

test("xmlToJson reports where the XML is not valid", () => {
  const message = (xml: string): string => {
    const error = errorOf(() => toJson(xml));
    assert.equal(error.errorCode, "XML_INVALID", xml);
    return error.message;
  };
  assert.match(message(""), /line 1, column 1: expected the root element/);
  assert.match(message("just text"), /expected the root element/);
  assert.match(message("<a>\n<b></c>\n</a>"), /line 2, column 4: <\/c> closes <b>/);
  assert.match(message("<a><b></a>"), /<\/a> closes <b>/);
  assert.match(message("<a>"), /line 1, column 1: the element <a> has no closing tag/);
  assert.match(message("<a"), /the tag <a> is not closed/);
  assert.match(message("<a/><b/>"), /only one root element is allowed/);
  assert.match(message("<a/>text"), /only one root element is allowed/);
  assert.match(message('<a x="1" x="2"/>'), /the attribute x appears twice/);
  assert.match(message("<a x=1/>"), /expected a quoted attribute value/);
  assert.match(message("<a x/>"), /expected = after the attribute name/);
  assert.match(message('<a x="1"y="2"/>'), /expected a space, > or \/>/);
  assert.match(message('<a x="<"/>'), /< is not allowed in an attribute value/);
  assert.match(message('<a x="1/>'), /the attribute value is not closed/);
  assert.match(message("<a><!-- x</a>"), /the comment is not closed/);
  assert.match(message("<a><![CDATA[x</a>"), /the CDATA section is not closed/);
  assert.match(message("<1a/>"), /expected a name/);
  assert.match(message("< a/>"), /expected a name/);
  assert.match(message("<a></a >x"), /only one root element/);
});

test("xmlToJson stops at the size and depth limits", () => {
  assert.equal(codeOf(() => toJson(`<a>${"x".repeat(MAX_TEXT_CHARS)}</a>`)), "INPUT_TOO_LARGE");
  const nested = (levels: number): string => `${"<a>".repeat(levels)}${"</a>".repeat(levels)}`;
  assert.ok(toJson(nested(MAX_DEPTH)));
  assert.equal(codeOf(() => toJson(nested(MAX_DEPTH + 1))), "XML_TOO_DEEP");
  assert.equal(codeOf(() => toJson("<a>".repeat(100_000))), "XML_TOO_DEEP");
});

test("jsonToXml writes elements, attributes, text and repeated elements", () => {
  assert.equal(
    toXml({ order: { "@id": "7", item: ["pen", "ink"], note: "rush" } }),
    '<order id="7"><item>pen</item><item>ink</item><note>rush</note></order>',
  );
  assert.equal(toXml({ price: { "@currency": "USD", "#text": 9.5 } }), '<price currency="USD">9.5</price>');
  assert.equal(toXml({ a: { b: null, c: "", d: {}, e: [], f: false, g: 0 } }), "<a><b/><c/><d/><f>false</f><g>0</g></a>");
  assert.equal(toXml({ a: { "@x": null, "@y": true } }), '<a y="true"/>');
  assert.equal(toXml({ a: "text" }), "<a>text</a>");
  assert.equal(toXml({ a: null }), "<a/>");
  assert.equal(toXml({ p: { "#text": "Hello ", b: "big" } }), "<p>Hello <b>big</b></p>");
});

test("jsonToXml wraps the JSON in rootName when it is set", () => {
  assert.equal(toXml({ a: 1, b: 2 }, "root"), "<root><a>1</a><b>2</b></root>");
  assert.equal(toXml({ item: [1, 2] }, "list"), "<list><item>1</item><item>2</item></list>");
  assert.equal(toXml("x", "v"), "<v>x</v>");
  assert.equal(codeOf(() => toXml({ a: 1, b: 2 })), "JSON_NO_ROOT");
  assert.equal(codeOf(() => toXml({})), "JSON_NO_ROOT");
  assert.equal(codeOf(() => toXml([1])), "JSON_NO_ROOT");
  assert.equal(codeOf(() => toXml("x")), "JSON_NO_ROOT");
  assert.equal(codeOf(() => toXml({ a: [1, 2] })), "JSON_NO_ROOT");
  assert.equal(codeOf(() => toXml([1, 2], "root")), "JSON_NO_ROOT");
});

test("jsonToXml escapes text and attribute values", () => {
  assert.equal(toXml({ a: "1 < 2 && 3 > 2 \"q\" 'r'" }), "<a>1 &lt; 2 &amp;&amp; 3 &gt; 2 \"q\" 'r'</a>");
  assert.equal(toXml({ a: { "@t": "<\"&'>\t\n\r" } }), "<a t=\"&lt;&quot;&amp;'&gt;&#9;&#10;&#13;\"/>");
  assert.equal(toXml({ a: "x]]>y\r\n😀" }), "<a>x]]&gt;y&#13;\n😀</a>");
  assert.equal(codeOf(() => toXml({ a: "bell\u0007" })), "JSON_INVALID_CHARACTER");
  assert.equal(codeOf(() => toXml({ a: "\ud800" })), "JSON_INVALID_CHARACTER");
  assert.equal(codeOf(() => toXml({ a: { "@t": "\uffff" } })), "JSON_INVALID_CHARACTER");
});

test("jsonToXml refuses a key that cannot be an XML name", () => {
  for (const key of ["", "1a", "a b", "a>b", "a/><x", "-a", "a=\"1\" b", "@", "<!--"]) {
    assert.equal(codeOf(() => toXml({ root: { [key]: 1 } })), "JSON_INVALID_NAME", key);
  }
  assert.equal(codeOf(() => toXml({ root: { "@on click": 1 } })), "JSON_INVALID_NAME");
  assert.equal(codeOf(() => toXml({ root: { '@x="1" y': 1 } })), "JSON_INVALID_NAME");
  assert.equal(codeOf(() => toXml({ "a b": 1 })), "JSON_INVALID_NAME");
  assert.equal(codeOf(() => toXml({ a: 1 }, "bad name")), "JSON_INVALID_NAME");
  assert.equal(toXml({ "ns:a-b.c_1": { "@xml:lang": "en", é: 1 } }), '<ns:a-b.c_1 xml:lang="en"><é>1</é></ns:a-b.c_1>');
});

test("jsonToXml refuses shapes that XML cannot hold", () => {
  assert.equal(codeOf(() => toXml({ a: { b: [[1], [2]] } })), "JSON_NESTED_ARRAY");
  assert.equal(codeOf(() => toXml({ a: { "@x": { y: 1 } } })), "JSON_NOT_TEXT");
  assert.equal(codeOf(() => toXml({ a: { "@x": [1] } })), "JSON_NOT_TEXT");
  assert.equal(codeOf(() => toXml({ a: { "#text": { y: 1 } } })), "JSON_NOT_TEXT");
  assert.equal(codeOf(() => jsonToXml("{", "")), "JSON_INVALID");
  assert.equal(codeOf(() => jsonToXml('{"a":9007199254740993}', "")), "UNSAFE_NUMBER");
  assert.equal(jsonToXml('{"a":"9007199254740993"}', "").result, "<a>9007199254740993</a>");
});

test("jsonToXml indents child elements and adds the declaration when asked", () => {
  assert.equal(
    toXml({ order: { "@id": 7, item: ["pen", "ink"], ship: { city: "Lima" }, empty: null } }, "", true, true),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<order id="7">',
      "  <item>pen</item>",
      "  <item>ink</item>",
      "  <ship>",
      "    <city>Lima</city>",
      "  </ship>",
      "  <empty/>",
      "</order>",
    ].join("\n"),
  );
  assert.equal(toXml({ p: { "#text": "Hello ", b: { i: "x" } } }, "", true), "<p>Hello <b>\n    <i>x</i>\n  </b></p>");
  assert.equal(toXml({ a: 1 }, "", false, true), '<?xml version="1.0" encoding="UTF-8"?><a>1</a>');
});

test("jsonToXml stops at the size, depth and output limits", () => {
  assert.equal(codeOf(() => jsonToXml(`"${"x".repeat(MAX_TEXT_CHARS)}"`, "a")), "INPUT_TOO_LARGE");
  const nested = (levels: number): string => `${'{"a":'.repeat(levels)}1${"}".repeat(levels)}`;
  assert.ok(jsonToXml(nested(MAX_DEPTH), "").result.startsWith("<a><a>"));
  assert.equal(codeOf(() => jsonToXml(nested(MAX_DEPTH + 1), "")), "JSON_TOO_DEEP");
  const repeated = `{"${"n".repeat(190)}":[${"1,".repeat(40_000)}1]}`;
  assert.equal(codeOf(() => jsonToXml(repeated, "root")), "OUTPUT_TOO_LARGE");
  assert.ok(jsonToXml(nested(MAX_DEPTH), "", true).result.includes(`\n${"  ".repeat(MAX_DEPTH - 1)}<a>1</a>`));
  assert.match(errorOf(() => jsonToXml("[1,2]", "root")).message, /Put it under a key/);
});

test("a round trip keeps the data", () => {
  const cases = [
    { order: { "@id": "7", item: ["pen", "ink"], ship: { city: "Lima & Cusco", zip: "" } } },
    { a: { "#text": "x < y", "@t": "a\tb\nc" } },
    { "soap:Envelope": { "@xmlns:soap": "urn:s", "soap:Body": { v: ["1", "2", "3"] } } },
  ];
  for (const value of cases) {
    assert.deepEqual(toJson(toXml(value)), value);
    assert.deepEqual(toJson(toXml(value, "", true, true)), value);
  }
  const xml = '<feed><entry id="1"><title>A &amp; B</title></entry><entry id="2"><title>C</title></entry></feed>';
  assert.equal(jsonToXml(xmlToJson(xml).result, "").result, xml);
  assert.equal(jsonToXml(xmlToJson(xml, false, true).result, "").result, xml);
});

test("the handler converts in the chosen direction", async () => {
  assert.deepEqual(await xmlJsonConvert.handler({ direction: "xmlToJson", text: "<a>1</a>" }, {} as never), {
    direction: "xmlToJson",
    result: '{"a":"1"}',
    data: { a: "1" },
  });
  assert.deepEqual(
    await xmlJsonConvert.handler({ direction: "jsonToXml", text: '{"b":2}', rootName: "a", pretty: true }, {} as never),
    { direction: "jsonToXml", result: "<a>\n  <b>2</b>\n</a>" },
  );
});
