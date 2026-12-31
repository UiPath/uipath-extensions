import assert from "node:assert/strict";
import { test } from "node:test";
import { HtmlRenderer, Parser } from "commonmark";
import htmlToMarkdown, { MAX_OUTPUT_LENGTH } from "../functions/htmlToMarkdown.ts";

const PERF_BUDGET_MS = 2000;

async function convert(html: string, input: Record<string, unknown> = {}): Promise<string> {
  const output = (await htmlToMarkdown.handler({ html, ...input } as never, {} as never)) as { markdown: string };
  return output.markdown;
}

function commonmark(markdown: string): string {
  return new HtmlRenderer().render(new Parser().parse(markdown));
}

async function roundTrip(html: string, input: Record<string, unknown> = {}): Promise<string> {
  return commonmark(await convert(html, input));
}

test("the output cap is 4000000 characters", () => {
  assert.equal(MAX_OUTPUT_LENGTH, 4_000_000);
});

test("190 nested quotes with 200000 paragraphs fail fast with OUTPUT_TOO_LARGE and the real size", async () => {
  const depth = 190;
  const count = 200_000;
  const html = `${"<blockquote>".repeat(depth)}${"<p>x".repeat(count)}`;
  const line = 2 * depth + 1;
  const blank = 2 * (depth - 1) + 1;
  const actual = count * line + (count - 1) * blank + (2 * count - 2);
  const started = performance.now();
  await assert.rejects(convert(html), (error: Error & { errorCode?: string }) => {
    assert.equal(error.errorCode, "OUTPUT_TOO_LARGE");
    assert.ok(error.message.includes(String(MAX_OUTPUT_LENGTH)), error.message);
    assert.ok(error.message.includes(String(actual)), error.message);
    return true;
  });
  assert.ok(performance.now() - started < PERF_BUDGET_MS, "conversion took too long");
});

test("deep nesting that stays under the cap is converted quickly", async () => {
  const started = performance.now();
  const markdown = await convert(`${"<blockquote>".repeat(190)}<p>x</p><p>y</p>`);
  assert.ok(performance.now() - started < PERF_BUDGET_MS, "conversion took too long");
  assert.equal(markdown, `${"> ".repeat(190)}x\n${"> ".repeat(189)}>\n${"> ".repeat(190)}y`);
});

test("a pre keeps br and block children as newlines", async () => {
  assert.equal(await roundTrip("<pre>a<br>b</pre>"), "<pre><code>a\nb\n</code></pre>\n");
  assert.equal(await roundTrip("<pre><div>a</div><div>b</div></pre>"), "<pre><code>a\nb\n</code></pre>\n");
  assert.equal(await roundTrip('<pre><code class="language-js">a<br>b</code></pre>'), '<pre><code class="language-js">a\nb\n</code></pre>\n');
});

test("emphasis beside a dropped image or input still renders as emphasis", async () => {
  assert.equal(await roundTrip('<p><em>x</em><input type="text">y</p>'), "<p><em>x</em>y</p>\n");
  assert.equal(await roundTrip('<p><b>(x)</b><input type="text">y</p>'), "<p><strong>(x)</strong>y</p>\n");
  assert.equal(await roundTrip('<p><b>(x)</b><img src="javascript:alert(1)">y</p>'), "<p><strong>(x)</strong>y</p>\n");
});

test("emphasis next to a supplementary-plane punctuation mark keeps its delimiters valid", async () => {
  assert.equal(await convert("<p><b>\u{10100}</b>y</p>"), "<strong>\u{10100}</strong>y");
  assert.equal(await convert("<p>y<b>\u{10100}</b></p>"), "y<strong>\u{10100}</strong>");
});

test("adjacent emphasis is not merged into an element that holds a block", async () => {
  assert.equal(await roundTrip("<b>a</b><b><div>b</div></b>"), "<p><strong>a</strong></p>\n<p>b</p>\n");
});

test("adjacent same-tag emphasis is merged", async () => {
  assert.equal(await roundTrip("<p><b>a</b><b>b</b></p>"), "<p><strong>ab</strong></p>\n");
  assert.equal(await roundTrip("<p><b>a</b><strong>b</strong></p>"), "<p><strong>ab</strong></p>\n");
  assert.equal(await roundTrip("<p><em>a</em><i>b</i></p>"), "<p><em>ab</em></p>\n");
  assert.equal(await roundTrip("<p><del>a</del><s>b</s></p>"), "<p>~~ab~~</p>\n");
  assert.equal(await roundTrip("<p><b>a</b> <b>b</b></p>"), "<p><strong>a</strong> <strong>b</strong></p>\n");
});

test("emphasis next to punctuation and words still renders as emphasis", async () => {
  assert.equal(await roundTrip("<p><b>(x)</b>y</p>"), "<p><strong>(x)</strong>y</p>\n");
  assert.equal(await roundTrip("<p>y<b>(x)</b></p>"), "<p>y<strong>(x)</strong></p>\n");
  assert.equal(await roundTrip('<p><b>"hi"</b>there</p>'), '<p><strong>&quot;hi&quot;</strong>there</p>\n');
  assert.equal(await roundTrip("<p><em>(x)</em>y</p>"), "<p><em>(x)</em>y</p>\n");
  assert.equal(await roundTrip("<p>a<b>b</b>c</p>"), "<p>a<strong>b</strong>c</p>\n");
  assert.equal(await roundTrip("<p>(<em>x</em>)</p>"), "<p>(<em>x</em>)</p>\n");
  assert.equal(await roundTrip("<p><b>x</b>.</p>"), "<p><strong>x</strong>.</p>\n");
});

test("only http, https, mailto, tel and relative links are kept", async () => {
  for (const href of [
    "javascript:alert(1)",
    " JaVa\tScript:alert(1)",
    "java&#x09;script:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html,hi",
    "vbscript:x",
    "file:///etc/passwd",
    "ftp://h/x",
    "foo:bar",
  ]) {
    assert.equal(await convert(`<p><a href="${href}">x</a></p>`), "x", href);
  }
  assert.equal(await convert('<p><img src="javascript:alert(1)" alt="i"> <img src="data:image/png;base64,AAA"></p>'), "");
  for (const href of ["https://e.com/a", "HTTP://e.com", "mailto:a@b.c", "tel:+1", "/p/q", "a/b", "#f", "?q=a:b", "//h/x", "./a:b"]) {
    assert.equal(await convert(`<p><a href="${href}">x</a></p>`), `[x](${href})`, href);
  }
});

test("a table cell with block content stays a table cell", async () => {
  assert.equal(
    await convert("<table><tr><th>H</th></tr><tr><td><ul><li>x</li><li>y</li></ul></td></tr></table>"),
    "| H |\n| --- |\n| - x<br>- y |",
  );
  assert.equal(
    await convert("<table><tr><td><p>a</p><ul><li>b</li></ul><pre>c\nd</pre></td></tr></table>"),
    "|  |\n| --- |\n| a<br>- b<br>`c d` |",
  );
});

test("a table cell with only paragraphs keeps the paragraph boundary", async () => {
  assert.equal(
    await convert("<table><tr><th>H</th></tr><tr><td><p>a</p><p>b</p></td></tr></table>"),
    "| H |\n| --- |\n| a<br>b |",
  );
});

test("a table that holds a table keeps only the inner table", async () => {
  assert.equal(
    await convert("<table><tr><td><table><tr><td>in</td></tr></table></td></tr></table>"),
    "|  |\n| --- |\n| in |",
  );
});

test("nesting beyond the depth limit is flattened and not rejected", async () => {
  assert.equal(await convert(`${"<div>".repeat(250)}<p>x</p>`), "x");
  assert.equal(await convert(`${"<span>".repeat(250)}x`), "x");
  const quotes = await convert(`${"<blockquote>".repeat(250)}<p>x</p>`);
  assert.ok(quotes.endsWith(" x"), quotes);
  assert.ok(quotes.startsWith("> > "), quotes);
});

test("a list or table cut off by the depth limit keeps its text", async () => {
  const wrap = (depth: number, inner: string): string => `${"<div>".repeat(depth)}${inner}${"</div>".repeat(depth)}`;
  const structures: [string, string, string[]][] = [
    ["ul", "<ul><li>a</li><li>b</li></ul>", ["a", "b"]],
    ["ol", "<ol><li>a</li><li>b</li></ol>", ["a", "b"]],
    ["table", "<table><tr><th>h</th></tr><tr><td>c</td></tr></table>", ["h", "c"]],
    ["table with caption", "<table><caption>t</caption><tr><th>h</th></tr><tr><td>c</td></tr></table>", ["t", "h", "c"]],
    ["table with sections", "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>", ["h", "c"]],
  ];
  for (const [name, html, texts] of structures) {
    for (let depth = 190; depth <= 206; depth++) {
      const markdown = await convert(wrap(depth, html));
      for (const text of texts) assert.ok(markdown.includes(text), `${name} at ${depth} wrappers lost ${text}: ${JSON.stringify(markdown)}`);
    }
  }
});

test("emphasis keeps its delimiters after a long run of nodes that write nothing", async () => {
  const image = '<img src="data:image/png;base64,AAA">';
  const empty: [string, string][] = [
    ["discarded images", image],
    ["empty spans", "<span></span>"],
    ["word breaks", "<wbr>"],
    ["text inputs", '<input type="text">'],
  ];
  for (const [name, node] of empty) {
    for (const count of [3, 4, 5, 9]) {
      assert.equal(await roundTrip(`<p><em>x</em>${node.repeat(count)}y</p>`), "<p><em>x</em>y</p>\n", `${name} x${count}`);
    }
  }
  assert.equal(await roundTrip(`<p><em>x</em><span>${image.repeat(5)}z</span></p>`), "<p><em>x</em>z</p>\n");
  assert.equal(await roundTrip(`<p><em>x</em>${image.repeat(5)}</p>`), "<p><em>x</em></p>\n");
});

test("many unmatched end tags after the depth limit are handled quickly", async () => {
  const started = performance.now();
  const markdown = await convert(`${"<div>".repeat(200)}${"<b>".repeat(150_000)}x${"</i>".repeat(130_000)}`);
  assert.ok(performance.now() - started < PERF_BUDGET_MS, "conversion took too long");
  assert.equal(markdown, "x");
});

test("a very long whitespace run inside a link or image URL is handled quickly", async () => {
  const run = " ".repeat(450_000);
  const started = performance.now();
  const markdown = await convert(`<p><a href="a${run}b">x</a><img src="a${run}b" alt="i"></p>`);
  assert.ok(performance.now() - started < PERF_BUDGET_MS, "conversion took too long");
  assert.ok(markdown.startsWith("[x](a%20"), markdown.slice(0, 20));
});

test("an end tag after deep input is not applied to an ancestor", async () => {
  assert.equal(await convert(`${"<div>".repeat(205)}<p>a</p>${"</div>".repeat(205)}<p>z</p>`), "a\n\nz");
  assert.equal(
    await convert(`<blockquote>${"<div>".repeat(205)}<p>a</p></blockquote><p>z</p>`),
    "> a\n\nz",
  );
});

test("a link inside a link becomes two links", async () => {
  assert.equal(await roundTrip('<p><a href="/a">x<a href="/b">y</a></a></p>'), '<p><a href="/a">x</a><a href="/b">y</a></p>\n');
});

test("adjacent lists stay separate lists", async () => {
  assert.equal(
    await roundTrip("<ul><li>a</li></ul><ul><li>b</li></ul>"),
    "<ul>\n<li>a</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>\n",
  );
  assert.equal(
    await roundTrip("<ol><li>a</li></ol><ol><li>b</li></ol>"),
    "<ol>\n<li>a</li>\n</ol>\n<ol>\n<li>b</li>\n</ol>\n",
  );
  assert.equal(await convert("<ul><li>a</li></ul><ul><li>b</li></ul>", { bulletMarker: "+" }), "+ a\n\n- b");
});

test("a list inside a list without an li stays nested under the item before it", async () => {
  const nested = (inner: string) => `<ul>\n<li>a\n${inner}\n</li>\n<li>c</li>\n</ul>\n`;
  assert.equal(
    await roundTrip("<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>"),
    nested("<ul>\n<li>b</li>\n</ul>"),
  );
  assert.equal(
    await roundTrip("<ul><li>a</li><ol><li>b</li></ol><li>c</li></ul>"),
    nested("<ol>\n<li>b</li>\n</ol>"),
  );
});

test("list content outside an li is kept", async () => {
  assert.equal(await convert("<ul><ul><li>b</li></ul></ul>"), "- b");
  assert.equal(await convert("<ul>text</ul>"), "text");
  assert.equal(await convert("<ul><li>a</li>see <a href=/x>this</a> &lt; <b>now</b></ul>"), "- a\n\n  see [this](/x) \\< **now**");
  assert.equal(await convert("<ul><div><li>x</li><li>y</li></div><li>z</li></ul>"), "- x\n- y\n- z");
  assert.equal(await convert("<ol><li>a</li><div><div><li>b</li></div></div><li>c</li></ol>"), "1. a\n2. b\n3. c");
  assert.equal(await convert("<ul>Intro<div>Sub<li>c</li>more</div>end</ul>"), "Intro\n\nSub\n\n- c\n\n  more\n\n  end");
  assert.equal(await convert("<ul><li>a</li><a href=/x><li>b</li></a></ul>"), "- a\n\n  [b](/x)");
  assert.equal(await convert("<ul>\n  <li>a</li>\n  <!-- c -->\n  <li>b</li>\n</ul>"), "- a\n- b");
});

test("content before the first li of an ordered list takes no number", async () => {
  assert.equal(await convert("<ol><p>Intro</p><li>a</li><li>b</li></ol>"), "Intro\n\n1. a\n2. b");
  assert.equal(await convert("<ol start=5>Intro<li>a</li></ol>"), "Intro\n\n5. a");
});

test("a quote that does not open an attribute value does not hide the text after it", async () => {
  assert.equal(await convert("<p class=it's>Hi</p><p>World</p>"), "Hi\n\nWorld");
  assert.equal(await convert("<p>one</p><p title=John's>two</p><p>it's three</p>"), "one\n\ntwo\n\nit's three");
  assert.equal(await convert('<p>one</p><p class="a"">two</p><p>three</p>'), "one\n\ntwo\n\nthree");
  assert.equal(await convert("<a href=/it's>l</a>"), "[l](/it's)");
  assert.equal(await convert("<p '/='>one</p><p>two</p>"), "one\n\ntwo");
  assert.equal(await convert('<p ="x>one</p><p title="y">two</p>'), "one\n\ntwo");
  assert.equal(await convert('<p a="x"="y>one</p><p title="z">two</p>'), "one\n\ntwo");
  assert.equal(await convert('<p data-q=ab="c>one</p><p>two</p>'), "one\n\ntwo");
});

test("a quoted attribute value may hold a > and the other quote", async () => {
  assert.equal(await convert(`<a title="a>b" href=/x>l</a> end`), '[l](/x "a>b") end');
  assert.equal(await convert(`<a href = '/q?a=1>2'>l</a> end`), "[l](/q?a=1>2) end");
  assert.equal(await convert(`<p title="it's >">x</p><p>y</p>`), "x\n\ny");
  assert.equal(await convert('<p>x</p><p title="y>z</p>'), "x");
});

test("checkboxes become task list markers", async () => {
  assert.equal(
    await convert('<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>'),
    "- [x] done\n- [ ] todo",
  );
});

test("an image takes data-src when src is missing or a data URI", async () => {
  assert.equal(await convert('<img data-src="/x.png" alt="a">'), "![a](/x.png)");
  assert.equal(await convert('<img src="data:image/gif;base64,R0lGOD" data-src="/real.png" alt="a">'), "![a](/real.png)");
  assert.equal(await convert('<img src="/s.png" data-src="/d.png">'), "![](/s.png)");
});

test("an underscore between two word characters is not escaped", async () => {
  assert.equal(await roundTrip("<p>snake_case_name</p>"), "<p>snake_case_name</p>\n");
  assert.equal(await convert("<p>snake_case_name and a*b and _x_ and foo_</p>"), "snake_case_name and a\\*b and \\_x\\_ and foo\\_");
  assert.equal(await roundTrip("<p>_x_ and a__b</p>"), "<p>_x_ and a__b</p>\n");
});

test("nested quotes and lists keep their structure", async () => {
  const html = "<blockquote><ul><li><p>a</p><blockquote><p>b</p></blockquote></li><li>c</li></ul><p>d</p></blockquote>";
  assert.equal(
    await roundTrip(html),
    "<blockquote>\n<ul>\n<li>\n<p>a</p>\n<blockquote>\n<p>b</p>\n</blockquote>\n</li>\n<li>\n<p>c</p>\n</li>\n</ul>\n<p>d</p>\n</blockquote>\n",
  );
});

test("the manifest text names the link policy and the output cap", () => {
  assert.match(htmlToMarkdown.description ?? "", /http, https, mailto, tel/);
  assert.match(htmlToMarkdown.description ?? "", /OUTPUT_TOO_LARGE/);
});
