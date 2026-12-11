import assert from "node:assert/strict";
import { test } from "node:test";
import htmlToMarkdown from "../functions/htmlToMarkdown.ts";

const TIME_BUDGET_MS = 3000;

async function convert(html: string): Promise<string> {
  const output = (await htmlToMarkdown.handler({ html }, {} as never)) as { markdown: string };
  return output.markdown;
}

async function withinBudget(html: string): Promise<string> {
  const started = performance.now();
  const markdown = await convert(html);
  assert.ok(performance.now() - started < TIME_BUDGET_MS, "conversion took too long");
  return markdown;
}

test("an unclosed open tag with a long name is dropped quickly", async () => {
  assert.equal(await withinBudget(`<p>a</p><${"a".repeat(900_000)}`), "a");
});

test("an unclosed closing tag with a long name is dropped quickly", async () => {
  assert.equal(await withinBudget(`<p>a</p></${"a".repeat(900_000)}`), "a");
});

test("an unclosed tag with many attributes is dropped quickly", async () => {
  assert.equal(await withinBudget(`<p>a</p><a ${"b ".repeat(400_000)}`), "a");
});

test("a long entity-like name is kept as text quickly", async () => {
  const name = "a".repeat(900_000);
  assert.equal(await withinBudget(`&${name}`), `&${name}`);
});

test("many entity-like names are kept as text quickly", async () => {
  assert.equal(await withinBudget("&abc".repeat(200_000)), "&abc".repeat(200_000));
});

test("a table with more cells than the limit is rejected", async () => {
  const html = `<table><tr>${"<td>a".repeat(5000)}</tr>${"<tr><td>b</tr>".repeat(30_000)}</table>`;
  await assert.rejects(convert(html), { message: "table has more than 100000 cells" });
});

test("a span that would exceed the cell limit is rejected before it is expanded", async () => {
  await assert.rejects(convert(`<table><tr>${'<td colspan="1000">x'.repeat(200)}</table>`), {
    message: "table has more than 100000 cells",
  });
});

test("a table at the cell limit is converted", async () => {
  const markdown = await convert(`<table><tr>${"<td>a".repeat(100)}</tr>${"<tr><td>b</tr>".repeat(999)}</table>`);
  assert.equal(markdown.split("\n").length, 1002);
});

test("a very large number of sibling blocks does not hit the argument limit", async () => {
  const markdown = await convert(`<div>${"<hr>".repeat(240_000)}</div>`);
  assert.equal(markdown.split("\n\n").length, 240_000);
});

test("a table with many rows is converted", async () => {
  const markdown = await convert(`<table><tbody>${"<tr><td>a</td></tr>".repeat(5000)}</tbody></table>`);
  assert.equal(markdown.split("\n").length, 5002);
});

test("a very large number of code fences inside a pre does not hit the argument limit", async () => {
  const markdown = await convert(`<pre>${"```\n".repeat(150_000)}</pre>`);
  assert.ok(markdown.startsWith("````\n```\n"));
});

test("nesting up to the limit is converted", async () => {
  assert.equal(await convert(`${"<div>".repeat(199)}<p>x</p>`), "x");
});

test("the first element beyond the nesting limit is flattened into its parent", async () => {
  assert.equal(await convert(`${"<div>".repeat(200)}<p>x</p>`), "x");
});

test("an implied head end resumes at the first body element", async () => {
  assert.equal(await convert("<head><script>if (a<b) x = '<p>no</p>'</script><p>yes</p>"), "yes");
});

test("a comment inside the head does not end it", async () => {
  assert.equal(await convert("<head><!-- <p>no</p> --><title>t</title></head><p>yes</p>"), "yes");
});

test("text after a self-closing math element is kept", async () => {
  assert.equal(await convert("<p>a</p><math/><p>after</p>"), "a\n\nafter");
});

test("text after a nested template is kept", async () => {
  assert.equal(await convert("<p>a</p><template><template>x</template>y</template><p>after</p>"), "a\n\nafter");
});

const BREAKS = 240_000;
const BREAK_RUN = `  \n${"\\\n".repeat(BREAKS - 1)}`;

test("a long run of line breaks between words in bold text is converted quickly", async () => {
  assert.equal(await withinBudget(`<p><strong>x${"<br>".repeat(BREAKS)}y</strong></p>`), `**x${BREAK_RUN}y**`);
});

test("a long run of line breaks between words in a link is converted quickly", async () => {
  assert.equal(await withinBudget(`<p><a href="u">x${"<br>".repeat(BREAKS)}y</a></p>`), `[x${BREAK_RUN}y](u)`);
});

test("a long run of line breaks between words in a paragraph is converted quickly", async () => {
  assert.equal(await withinBudget(`<p>x${"<br>".repeat(BREAKS)}y</p>`), `x${BREAK_RUN}y`);
});

test("a long run of line breaks in a heading or a table cell is converted quickly", async () => {
  assert.equal(await withinBudget(`<h1>x${"<br>".repeat(BREAKS)}y</h1>`), "# x y");
  assert.equal(await withinBudget(`<table><tr><td>x${"<br>".repeat(BREAKS)}y</td></tr></table>`), "|  |\n| --- |\n| x y |");
});

test("a long run of non-breaking spaces in a heading or a table cell is converted quickly", async () => {
  const run = "&nbsp;".repeat(150_000);
  assert.equal(await withinBudget(`<h1>${run}x</h1>`), "# x");
  assert.equal(await withinBudget(`<h1>a${run}x</h1>`), `# a${" ".repeat(150_000)}x`);
  assert.equal(await withinBudget(`<table><tr><td>${run}x</td></tr></table>`), "|  |\n| --- |\n| x |");
});

test("a long run of line separators in a heading is converted quickly", async () => {
  const run = " ".repeat(150_000);
  assert.equal(await withinBudget(`<h1>a${run}x</h1>`), `# a${run}x`);
});

const WIDE_TABLE = '<table><tr><td colspan="1000"></table>';

test("tables that stay within the shared cell budget are converted", async () => {
  const markdown = await convert(WIDE_TABLE.repeat(199));
  assert.equal(markdown.split("\n\n").length, 199);
});

test("many small tables that exceed the shared cell budget are rejected", async () => {
  await assert.rejects(convert(WIDE_TABLE.repeat(201)), { message: "tables have more than 200000 cells in total" });
});

test("the shared cell budget holds for tables inside deep nesting", async () => {
  const started = performance.now();
  await assert.rejects(convert(`${"<blockquote>".repeat(150)}${WIDE_TABLE.repeat(201)}`), {
    message: "tables have more than 200000 cells in total",
  });
  assert.ok(performance.now() - started < TIME_BUDGET_MS, "conversion took too long");
});

test("a row span of zero spans the remaining rows", async () => {
  assert.equal(
    await convert('<table><tr><td rowspan="0">1</td><td>a</td></tr><tr><td>b</td></tr></table>'),
    "|  |  |\n| --- | --- |\n| 1 | a |\n|  | b |",
  );
});
