import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import htmlExtract from "../functions/htmlExtract.ts";

type Input = Parameters<typeof htmlExtract.handler>[0];
const ctx = {} as Parameters<typeof htmlExtract.handler>[1];
const run = (input: Input) =>
  htmlExtract.handler(input, ctx) as { value: string; values: string[]; count: number; rows: string[][] };

const fixtures = join(import.meta.dirname, "..", "fixtures");

describe("fixtures", () => {
  for (const file of readdirSync(fixtures).filter((name) => !name.endsWith(".fault.json"))) {
    const fixture = JSON.parse(readFileSync(join(fixtures, file), "utf8"));
    it(file, () => {
      assert.deepEqual(run(fixture.input), fixture.output);
    });
  }
});

describe("htmlExtract", () => {
  const html = '<div id="a"><p>One <b>bold</b></p><p>Two</p></div>';

  it("returns inner and outer HTML", () => {
    assert.equal(run({ html, selector: "#a p", returnValue: "html" }).value, "One <b>bold</b>");
    assert.equal(run({ html, selector: "#a p", returnValue: "outerHtml" }).value, "<p>One <b>bold</b></p>");
  });

  it("collapses whitespace in text", () => {
    assert.equal(run({ html: "<p>\n  a\n\n  b  </p>", selector: "p" }).value, "a b");
  });

  it("separates block elements and keeps inline ones together", () => {
    assert.equal(run({ html: "<ul><li>a</li><li>b<br>c</li></ul>", selector: "ul" }).value, "a b c");
    assert.equal(run({ html: "<p>un<b>bold</b>ed</p>", selector: "p" }).value, "unbolded");
  });

  it("leaves out script and style content", () => {
    assert.equal(run({ html: "<div>x<script>var y = 1</script><style>p{}</style></div>", selector: "div" }).value, "x");
  });

  it("parses markup inside pre", () => {
    const pre = "<pre><code>a &lt; b</code></pre>";
    assert.equal(run({ html: pre, selector: "pre code" }).count, 1);
    assert.equal(run({ html: pre, selector: "pre" }).value, "a < b");
  });

  it("reads text from deeply nested elements", () => {
    const deep = `<div>${"<span>".repeat(20_000)}x${"</span>".repeat(20_000)}</div>`;
    assert.equal(run({ html: deep, selector: "div" }).value, "x");
  });

  it("skips rows of a nested table", () => {
    const nested = "<table><tr><td>x<table><tr><td>inner</td></tr></table></td><td>y</td></tr></table>";
    assert.deepEqual(run({ html: nested, selector: "table", returnValue: "table" }).rows, [["x inner", "y"]]);
  });

  it("returns no rows when nothing matched", () => {
    assert.deepEqual(run({ html, selector: "table", returnValue: "table" }).rows, []);
  });

  it("rejects table mode on an element that is not a table", () => {
    assert.throws(
      () => run({ html, selector: "div", returnValue: "table" }),
      /table needs the selector to match a table element, and it matched div\./,
    );
  });

  it("reads value from the first match even when it lacks the attribute", () => {
    const result = run({ html: '<a name="top">Top</a><a href="/x">X</a>', selector: "a", returnValue: "attribute", attribute: "href" });
    assert.deepEqual(result, { value: "", values: ["/x"], count: 2, rows: [] });
  });

  it("allows nested matches up to the output limit", () => {
    const nested = (depth: number) => `${"<div>".repeat(depth)}${"x".repeat(500_000)}${"</div>".repeat(depth)}`;
    assert.equal(run({ html: nested(7), selector: "div", returnValue: "html" }).count, 7);
    assert.throws(
      () => run({ html: nested(9), selector: "div", returnValue: "html" }),
      /The matches hold more than 4000000 characters\./,
    );
    assert.throws(() => run({ html: nested(9), selector: "div" }), /more than 4000000 characters/);
  });

  it("requires attribute in attribute mode", () => {
    assert.throws(
      () => run({ html, selector: "p", returnValue: "attribute" }),
      /attribute is required when returnValue is attribute\./,
    );
  });

  it("names an invalid selector", () => {
    assert.throws(() => run({ html, selector: "div[[[" }), /"div\[\[\[" is not a valid CSS selector/);
  });

  it("refuses a selector longer than 500 characters and accepts one of exactly 500", () => {
    assert.throws(() => run({ html, selector: "p,".repeat(250) + "p" }), /longer than 500 characters/);
    assert.doesNotThrow(() => run({ html, selector: "p,".repeat(249) + "pp" }));
  });

  it("refuses parentheses nested deeper than 16 levels and accepts 16", () => {
    const nested = (depth: number) => ":not(".repeat(depth) + "p" + ")".repeat(depth);
    assert.throws(() => run({ html, selector: nested(17) }), /nests parentheses deeper than 16 levels/);
    assert.doesNotThrow(() => run({ html, selector: nested(16) }));
  });

  it("refuses the selector that overflowed the parser stack", () => {
    const deep = ":not(".repeat(20000) + "p" + ")".repeat(20000);
    assert.throws(() => run({ html, selector: deep }), /longer than 500 characters/);
  });
});

it("omits hidden elements and their descendants from text", () => {
  const html = "<section>Hello <span hidden><b>draft</b></span>World</section>";
  assert.equal(run({ html, selector: "section", returnValue: "text" }).value, "Hello World");
});

it("omits text when the match is itself inside a hidden ancestor", () => {
  assert.equal(run({ html: "<span hidden><b>draft</b></span>", selector: "b", returnValue: "text" }).value, "");
});
