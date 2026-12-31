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

test("xmlToJson keeps white space under xml:space preserve", () => {
  assert.deepEqual(toJson('<r xml:space="preserve"><a>  12  </a></r>'), { r: { "@xml:space": "preserve", a: "  12  " } });
  assert.deepEqual(toJson('<r xml:space="preserve"><a>  12  </a></r>', true), { r: { "@xml:space": "preserve", a: "  12  " } });
  assert.deepEqual(toJson('<a xml:space="preserve"> x </a>'), { a: { "@xml:space": "preserve", "#text": " x " } });
  assert.deepEqual(toJson("<r xml:space='preserve'><a><b> deep </b></a><c xml:space='default'> back <d> in </d></c><e> again </e></r>"), {
    r: { "@xml:space": "preserve", a: { b: " deep " }, c: { "@xml:space": "default", d: "in", "#text": "back" }, e: " again " },
  });
  assert.deepEqual(toJson('<r xml:space="preserve">\n  <a>1</a>\n</r>'), { r: { "@xml:space": "preserve", a: "1", "#text": "\n  \n" } });
  assert.deepEqual(toJson('<r xml:space="other"><a>  12  </a></r>'), { r: { "@xml:space": "other", a: "12" } });
  assert.deepEqual(toJson("<r><a>  12  </a></r>", true), { r: { a: 12 } });
  // The setting is read from the value after its references are decoded.
  assert.deepEqual(toJson('<r xml:space="pres&#101;rve"><a>  x  </a></r>'), { r: { "@xml:space": "preserve", a: "  x  " } });
  assert.deepEqual(toJson("<r xml:space='preserve'><a xml:space='def&#97;ult'> x </a></r>"), {
    r: { "@xml:space": "preserve", a: { "@xml:space": "default", "#text": "x" } },
  });
  const kept = '<r xml:space="preserve"><a>  12  </a></r>';
  assert.equal(jsonToXml(xmlToJson(kept).result, "").result, kept);
});

test("xmlToJson refuses ]]> in text and accepts it escaped, in CDATA ends and in attribute values", () => {
  const error = errorOf(() => toJson("<a>\nx]]>y</a>"));
  assert.equal(error.errorCode, "XML_INVALID");
  assert.match(error.message, /line 2, column 2: \]\]> in text must be written as \]\]&gt;/);
  assert.equal(codeOf(() => toJson("<a><b/>]]></a>")), "XML_INVALID");
  assert.deepEqual(toJson("<a>x]]&gt;y</a>"), { a: "x]]>y" });
  assert.deepEqual(toJson("<a>x]] >y ]>z</a>"), { a: "x]] >y ]>z" });
  assert.deepEqual(toJson("<a><![CDATA[x]]]]><![CDATA[>y]]></a>"), { a: "x]]>y" });
  assert.deepEqual(toJson('<a t="x]]>y"/>'), { a: { "@t": "x]]>y" } });
  assert.deepEqual(toJson("<a><!-- ]]> --><?pi ]]> ?>ok</a>"), { a: "ok" });
  assert.deepEqual(toJson(toXml({ a: "x]]>y" })), { a: "x]]>y" });
});

test("xmlToJson trims only XML white space, and keeps CDATA exact while it drops the indentation around it", () => {
  assert.deepEqual(toJson("<a>\n  <![CDATA[x]]>\n</a>"), { a: "x" });
  assert.deepEqual(toJson("<a>\n  <![CDATA[ x ]]>\n</a>"), { a: " x " });
  assert.deepEqual(toJson("<a>\n  <b>1</b>\n  <![CDATA[x]]>\n</a>"), { a: { b: "1", "#text": "x" } });
  assert.deepEqual(toJson("<a> Hello <![CDATA[<b>]]> world </a>"), { a: "Hello <b> world" });
  assert.deepEqual(toJson("<a> <![CDATA[]]> </a>"), { a: "" });
  // A no-break space, an ideographic space and a space written as a reference are content.
  assert.deepEqual(toJson("<price>&#160;</price>"), { price: "\u00a0" });
  assert.deepEqual(toJson("<qty>&#160;5</qty>", true), { qty: "\u00a05" });
  assert.deepEqual(toJson("<a>\u00a0x\u3000</a>"), { a: "\u00a0x\u3000" });
  assert.deepEqual(toJson("<a> &#32;x&#10; </a>"), { a: " x\n" });
  assert.deepEqual(toJson("<a>\t\n x \n\t</a>"), { a: "x" });
  assert.deepEqual(toJson(toXml({ a: "\u3000x\u00a0" })), { a: "\u3000x\u00a0" });
  assert.deepEqual(toJson("<a>   </a>"), { a: "" });
  assert.equal(codeOf(() => toJson("<a>  &bad;  </a>")), "XML_UNKNOWN_ENTITY");
  assert.match(errorOf(() => toJson("<a>\n   x &bad;</a>")).message, /line 2, column 6/);
  // The column counts characters: the emoji is one, so & is at column 5.
  assert.match(errorOf(() => toJson("<a>😀&bad;</a>")).message, /line 1, column 5/);
  assert.match(errorOf(() => toJson("<a>😀\n😀😀&bad;</a>")).message, /line 2, column 3/);
});

test("xmlToJson checks comments, processing instructions and the DOCTYPE", () => {
  for (const xml of ["<a><!-- invalid -- comment --></a>", "<!-- a -- b --><a/>", "<a/><!-- x --->", "<a><!----></a><!-- - -- -->"]) {
    assert.match(errorOf(() => toJson(xml)).message, /-- is not allowed inside a comment/, xml);
  }
  assert.deepEqual(toJson("<!-- a - b --><a><!----><!-- - --></a>"), { a: "" });
  for (const xml of ["<a><?1 foo?></a>", "<??><a/>", "<a/><? x?>", "<a><?-x?></a>"]) {
    assert.match(errorOf(() => toJson(xml)).message, /expected a name/, xml);
  }
  assert.match(errorOf(() => toJson("<a><?pi+x?></a>")).message, /expected a space or \?> after the name/);
  assert.deepEqual(toJson('<?xml-stylesheet href="a.xsl"?><a><?pi?><?p-i  some text ?></a>'), { a: "" });
  for (const xml of ['<!-- c --><?xml version="1.0"?><a/>', ' <?xml version="1.0"?><a/>', "<a><?xml version='1.0'?></a>", "<a/><?XML x?>"]) {
    assert.match(errorOf(() => toJson(xml)).message, /the XML declaration must be the first thing/, xml);
  }
  assert.deepEqual(toJson('<!DOCTYPE a SYSTEM "x>y"><a/>'), { a: "" });
  assert.deepEqual(toJson("<!DOCTYPE a PUBLIC \"-//x[1]//EN\" 'y>[z]'><a/>"), { a: "" });
  assert.equal(codeOf(() => toJson('<!DOCTYPE a SYSTEM "x" [<!ENTITY e "v">]><a/>')), "XML_DOCTYPE");
  assert.match(errorOf(() => toJson("<!DOCTYPE a><!DOCTYPE a><a/>")).message, /one DOCTYPE at most/);
  assert.match(errorOf(() => toJson('<!DOCTYPE a SYSTEM "x><a/>')).message, /the DOCTYPE literal is not closed/);
  assert.match(errorOf(() => toJson("<!DOCTYPE a")).message, /the DOCTYPE is not closed/);
  // A DOCTYPE that is not closed must not swallow the element after it.
  assert.match(errorOf(() => toJson("<!DOCTYPE order <order/><other/>")).message, /the DOCTYPE is not closed before the next </);
  assert.equal(codeOf(() => toJson('<!DOCTYPE a SYSTEM "x" <a/>')), "XML_INVALID");
  for (const xml of ["<!DOCTYPE><a/>", "<!DOCTYPE ><a/>", "<!DOCTYPEa><a/>", '<!DOCTYPE "a"><a/>']) {
    assert.equal(codeOf(() => toJson(xml)), "XML_INVALID", xml);
  }
  assert.deepEqual(toJson("<!DOCTYPE  html ><html/>"), { html: "" });
  assert.deepEqual(toJson('<!DOCTYPE a SYSTEM "<x>"><a/>'), { a: "" });
  // The XML declaration needs a version, and takes only an encoding and standalone after it.
  for (const xml of [
    '<?xml version="1.0"?><a/>',
    "<?xml version='1.1' ?><a/>",
    '<?xml version = "1.0" encoding = \'UTF-8\' standalone="yes"?><a/>',
    '<?xml version="1.0" standalone=\'no\'?><a/>',
  ]) {
    assert.deepEqual(toJson(xml), { a: "" }, xml);
  }
  for (const xml of [
    "<?xml?><a/>",
    '<?xml encoding="UTF-8"?><a/>',
    '<?xml version="2.0"?><a/>',
    '<?xml version="1.0\'?><a/>',
    '<?xml version="1.0" standalone="maybe"?><a/>',
    '<?xml standalone="yes" version="1.0"?><a/>',
    '<?xml version="1.0" encoding=""?><a/>',
    '<?xml version="1.0" other="x"?><a/>',
  ]) {
    assert.match(errorOf(() => toJson(xml)).message, /the XML declaration must read like/, xml);
  }
});

test("names may hold characters above U+FFFF in both directions", () => {
  const name = "\u{10000}";
  assert.deepEqual(toJson(`<${name}>ok</${name}>`), { [name]: "ok" });
  assert.deepEqual(toJson(`<a ${name}x="1"><b${name}/></a>`), { a: { [`@${name}x`]: "1", [`b${name}`]: "" } });
  assert.equal(toXml({ [name]: { [`@a${name}`]: "1", [`${name}.b`]: "v" } }), `<${name} a${name}="1"><${name}.b>v</${name}.b></${name}>`);
  assert.deepEqual(toJson(toXml({ [name]: "ok" })), { [name]: "ok" });
  // U+F0000 and above are not name characters, and neither is an emoji.
  assert.equal(codeOf(() => toJson("<\u{F0000}/>")), "XML_INVALID");
  assert.equal(codeOf(() => toXml({ "\u{F0000}": 1 })), "JSON_INVALID_NAME");
  assert.deepEqual(toJson("<a\u{1F600}/>"), { "a\u{1F600}": "" });
});

test("mixed content is read, and the order between text and child elements is not kept", () => {
  assert.deepEqual(toJson("<p>Hello <b>big</b> world</p>"), { p: { b: "big", "#text": "Hello  world" } });
  assert.equal(toXml(toJson("<p>Hello <b>big</b> world</p>")), "<p>Hello  world<b>big</b></p>");
  assert.equal(toXml(toJson("<r><a>1</a><b>2</b><a>3</a></r>")), "<r><a>1</a><a>3</a><b>2</b></r>");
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

test("xmlToJson refuses a character that XML does not allow, written raw or as a reference", () => {
  const cases: Array<[string, string]> = [
    ["<a>\u0000</a>", "U+0000"],
    ["<a>x\u0008y</a>", "U+0008"],
    ['<a t="\u001f"/>', "U+001F"],
    ["<a><![CDATA[\u000b]]></a>", "U+000B"],
    ["<a><!-- \u0001 --></a>", "U+0001"],
    ["<a>\uffff</a>", "U+FFFF"],
    ["<a>\ufffe</a>", "U+FFFE"],
    ["<a>\ud800</a>", "U+D800"],
    ["<a>x\udc00</a>", "U+DC00"],
    ["<a\u0000/>", "U+0000"],
  ];
  for (const [xml, code] of cases) {
    const error = errorOf(() => toJson(xml));
    assert.equal(error.errorCode, "XML_INVALID", JSON.stringify(xml));
    assert.match(error.message, new RegExp(`the character ${code.replace("+", "\\+")} is not allowed in XML`));
  }
  assert.match(errorOf(() => toJson("<a>\n<b>ok</b>\n<c>\u0000</c></a>")).message, /line 3, column 4/);
  assert.deepEqual(toJson("<a>tab\there\nline 😀 \ud83d\ude00 \ufffd é</a>"), { a: "tab\there\nline 😀 😀 \ufffd é" });
  // What xmlToJson accepts, jsonToXml can write back.
  assert.equal(toXml(toJson("<a>😀\ttab</a>")), "<a>😀\ttab</a>");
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
  const late = errorOf(() => toJson("<a/><!DOCTYPE b>"));
  assert.equal(late.errorCode, "XML_INVALID");
  assert.match(late.message, /the DOCTYPE must come before the root element/);
  assert.match(errorOf(() => toJson("<a/>\n<!-- c -->\n<!DOCTYPE b>")).message, /line 3, column 1: the DOCTYPE must come before/);
  assert.match(errorOf(() => toJson("<a/><b/>")).message, /only one root element is allowed/);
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
  assert.equal(codeOf(() => jsonToXml('{"a":1e999}', "")), "UNSAFE_NUMBER");
  assert.equal(codeOf(() => jsonToXml('{"a":9007199254740993.0}', "")), "UNSAFE_NUMBER");
  assert.equal(codeOf(() => jsonToXml('{"amount":1234567890.123456789}', "")), "UNSAFE_NUMBER");
  assert.equal(codeOf(() => jsonToXml('{"a":0.1000000000000000000001}', "")), "UNSAFE_NUMBER");
  assert.equal(codeOf(() => jsonToXml('{"a":-1.234567890123456789e30}', "")), "UNSAFE_NUMBER");
  for (const rounded of ["1.0000000000000001", "9007199254740.993", "0.10000000000000001", "1e-400", "-0.1234567890123456789"]) {
    assert.equal(codeOf(() => jsonToXml(`{"a":${rounded}}`, "")), "UNSAFE_NUMBER", rounded);
  }
  assert.equal(
    jsonToXml('{"a":[15e-1,0.1,-0.0,1.7976931348623157e308,5e-324,123456789012345.6,0.1e1,100]}', "r").result,
    `<r><a>1.5</a><a>0.1</a><a>0</a><a>17976931348623157${"0".repeat(292)}</a><a>0.${"0".repeat(323)}5</a><a>123456789012345.6</a><a>1</a><a>100</a></r>`,
  );
  assert.equal(
    jsonToXml('{"a":[1234567890.1234567,0.30000000000000004,1.50000000000000000000,0.000000000000000000001]}', "r").result,
    "<r><a>1234567890.1234567</a><a>0.30000000000000004</a><a>1.5</a><a>0.000000000000000000001</a></r>",
  );
  assert.equal(jsonToXml('{"a":"1234567890.123456789"}', "").result, "<a>1234567890.123456789</a>");
  assert.equal(jsonToXml('{"a":[9007199254740991.0,0.5]}', "r").result, "<r><a>9007199254740991</a><a>0.5</a></r>");
  assert.equal(jsonToXml('{"a":[1e16,6.022e23,9007199254740991]}', "r").result, "<r><a>10000000000000000</a><a>602200000000000000000000</a><a>9007199254740991</a></r>");
  assert.equal(jsonToXml('{"a":"9007199254740993"}', "").result, "<a>9007199254740993</a>");
  // No exponent is written: the decimal types of XML Schema and of .NET do not read one.
  assert.equal(
    jsonToXml('{"r":{"@rate":1e-7,"btc":0.00000001,"neg":-2.5e-7,"big":1e21,"mid":-1.25e+22,"edge":[0.000001,9.999999999999999e20]}}', "").result,
    '<r rate="0.0000001"><btc>0.00000001</btc><neg>-0.00000025</neg><big>1000000000000000000000</big><mid>-12500000000000000000000</mid><edge>0.000001</edge><edge>999999999999999900000</edge></r>',
  );
  assert.deepEqual(toJson("<r><btc>0.00000001</btc><neg>-0.00000025</neg><exp>1e-8</exp></r>", true), { r: { btc: 1e-8, neg: -2.5e-7, exp: "1e-8" } });
});

test("a number with a long run of zeros is checked quickly", () => {
  const zeros = "0".repeat(1_000_000);
  const cases: Record<string, [string, string | undefined]> = {
    "zeros before a last digit": [`{"a":1.${zeros}1}`, "UNSAFE_NUMBER"],
    "zeros after the point": [`{"a":1.${zeros}}`, undefined],
    "zeros before the point": [`{"a":${zeros.slice(1)}1}`, "JSON_INVALID"],
    "zeros in a whole number": [`{"a":1${zeros}}`, "UNSAFE_NUMBER"],
    "many short numbers": [`{"a":[${"100.001,".repeat(100_000)}1]}`, undefined],
  };
  for (const [name, [json, code]] of Object.entries(cases)) {
    const start = performance.now();
    // codeOf gives undefined for an error without a code too, so a success is checked by itself.
    if (code === undefined) assert.doesNotThrow(() => jsonToXml(json, "r"), name);
    else assert.equal(codeOf(() => jsonToXml(json, "r")), code, name);
    assert.ok(performance.now() - start < 2000, `${name} took ${Math.round(performance.now() - start)} ms`);
  }
});

test("jsonToXml adds no line breaks under xml:space preserve, so the text reads back the same", () => {
  const kept = { r: { "@xml:space": "preserve", a: "1", b: { c: " x " } } };
  assert.equal(toXml(kept, "", true), '<r xml:space="preserve"><a>1</a><b><c> x </c></b></r>');
  assert.deepEqual(toJson(toXml(kept, "", true)), kept);
  const mixed = { r: { a: { "@xml:space": "preserve", b: "1", c: { "@xml:space": "default", d: "2" } }, e: "3" } };
  assert.equal(
    toXml(mixed, "", true),
    ['<r>', '  <a xml:space="preserve"><b>1</b><c xml:space="default">', "      <d>2</d>", "    </c></a>", "  <e>3</e>", "</r>"].join("\n"),
  );
  assert.deepEqual(toJson(toXml(mixed, "", true)), mixed);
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
  // The output limit counts characters: 3,000,000 emoji and 900,000 escaped & are 7,500,007.
  const mixed = jsonToXml(JSON.stringify({ r: "😀".repeat(3_000_000) + "&".repeat(900_000) }), "").result;
  assert.equal(mixed.length, 6_000_000 + 4_500_000 + 7);
  assert.ok(mixed.startsWith("<r>😀😀") && mixed.endsWith("&amp;&amp;</r>"));
  assert.equal(codeOf(() => jsonToXml(JSON.stringify({ r: "&".repeat(2_000_000) }), "")), "OUTPUT_TOO_LARGE");
  assert.ok(jsonToXml(nested(MAX_DEPTH), "", true).result.includes(`\n${"  ".repeat(MAX_DEPTH - 1)}<a>1</a>`));
  // The advice is the same with and without rootName, and following it works.
  assert.match(errorOf(() => jsonToXml("[1,2]", "root")).message, /Put it under a key/);
  assert.match(errorOf(() => jsonToXml("[1,2]", "")).message, /Put it under a key/);
  assert.equal(jsonToXml('{"item":[1,2]}', "root").result, "<root><item>1</item><item>2</item></root>");
  assert.match(errorOf(() => jsonToXml('{"a":[1,2]}', "")).message, /Set rootName to wrap the list/);
  assert.equal(jsonToXml('{"a":[1,2]}', "r").result, "<r><a>1</a><a>2</a></r>");
  // Brackets inside a text value are not nesting.
  const brackets = "[".repeat(MAX_DEPTH + 1);
  assert.equal(jsonToXml(JSON.stringify({ a: `x${brackets}`, b: `\\"${brackets}` }), "r").result, `<r><a>x${brackets}</a><b>\\"${brackets}</b></r>`);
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
