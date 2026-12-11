import assert from "node:assert/strict";
import { test } from "node:test";
import { convertDocx } from "../functions/_convert.ts";
import type { ImageMode } from "../functions/_render.ts";
import {
  cell,
  docx,
  drawing,
  externalLink,
  heading,
  imageRel,
  listItem,
  notes,
  para,
  PNG_1X1,
  row,
  run,
  STYLES,
  table,
  text,
  type Parts,
  W,
} from "./docxBuilder.ts";

function md(parts: Parts, images: ImageMode = "reference") {
  return convertDocx(docx(parts).toString("base64"), "markdown", images);
}

function body(xml: string, extra: Partial<Parts> = {}): string {
  return md({ body: xml, ...extra }).body;
}

function plain(xml: string, extra: Partial<Parts> = {}): string {
  return convertDocx(docx({ body: xml, ...extra }).toString("base64"), "text").body;
}

const B = "<w:b/>";
const I = "<w:i/>";

test("headings map to ATX levels and cap at 6", () => {
  assert.equal(
    body(heading(1, "One") + heading(2, "Two") + heading(3, "Three") + heading(7, "Seven")),
    "# One\n\n## Two\n\n### Three\n\n###### Seven",
  );
});

test("Title style is a level 1 heading and a style with an outline level is a heading", () => {
  assert.equal(body(text("Doc", '<w:pStyle w:val="Title"/>') + text("Part", '<w:pStyle w:val="CustomOutline"/>')), "# Doc\n\n### Part");
});

test("an outline level of 9 (body text) is not a heading", () => {
  assert.equal(body(text("Contents", '<w:pStyle w:val="TocHeading"/>')), "Contents");
});

test("a direct outline level makes a heading", () => {
  assert.equal(body(text("Direct", '<w:outlineLvl w:val="1"/>')), "## Direct");
});

test("bold in a heading is dropped because a heading is already bold", () => {
  assert.equal(body(para(run("Big", B) + run(" idea", I), '<w:pStyle w:val="Heading1"/>')), "# Big *idea*");
});

test("paragraphs are separated by one blank line and empty paragraphs are skipped", () => {
  assert.equal(body(text("a") + text("") + text("   ") + text("b")), "a\n\nb");
});

test("bold, italic, both and strikethrough", () => {
  const xml = para(
    run("a ") + run("bold", B) + run(" ") + run("it", I) + run(" ") + run("both", B + I) + run(" ") + run("gone", "<w:strike/>"),
  );
  assert.equal(body(xml), "a **bold** *it* ***both*** ~~gone~~");
});

test("toggles that are switched off do not format", () => {
  assert.equal(body(para(run("x", '<w:b w:val="0"/><w:i w:val="false"/>'))), "x");
});

test("adjacent runs with the same format are merged into one span", () => {
  assert.equal(body(para(run("one ", B) + run("two", B))), "**one two**");
});

test("spaces move outside the emphasis marks", () => {
  assert.equal(body(para(run("a") + run(" bold ", B) + run("b"))), "a **bold** b");
});

test("a whitespace-only bold run adds no marks", () => {
  assert.equal(body(para(run("a") + run("  ", B) + run("b"))), "a  b");
});

test("superscript and subscript use HTML tags", () => {
  assert.equal(
    body(para(run("x") + run("2", '<w:vertAlign w:val="superscript"/>') + run(" H") + run("2", '<w:vertAlign w:val="subscript"/>') + run("O"))),
    "x<sup>2</sup> H<sub>2</sub>O",
  );
});

test("a character style that sets bold is applied, and basedOn is followed", () => {
  const xml = para(run("strong", '<w:rStyle w:val="Strong"/>') + run(" ") + run("both", '<w:rStyle w:val="StrongEmphasis"/>'));
  assert.equal(body(xml), "**strong** ***both***");
});

test("a direct toggle off beats the character style", () => {
  assert.equal(body(para(run("plain", '<w:rStyle w:val="Strong"/><w:b w:val="0"/>'))), "plain");
});

test("a document without a styles part still converts", () => {
  assert.equal(body(text("x", '<w:pStyle w:val="Heading1"/>'), { styles: false }), "x");
});

test("markdown special characters in text are escaped", () => {
  assert.equal(
    body(text("1*2 [a] `c` <b> ~x~ back\\slash")),
    "1\\*2 \\[a\\] \\`c\\` \\<b> \\~x\\~ back\\\\slash",
  );
});

test("underscores are escaped at word edges and kept inside words", () => {
  assert.equal(body(text("snake_case _lead trail_ __init__")), "snake_case \\_lead trail\\_ \\_\\_init\\_\\_");
});

test("an entity lookalike is escaped", () => {
  assert.equal(body(text("AT&T &amp; &copy; R&D")), "AT&T \\&amp; \\&copy; R&D");
});

test("text that looks like block syntax at the line start is escaped", () => {
  assert.equal(body(text("# not a heading")), "\\# not a heading");
  assert.equal(body(text("- not a list")), "\\- not a list");
  assert.equal(body(text("+ not a list")), "\\+ not a list");
  assert.equal(body(text("1. not a list")), "1\\. not a list");
  assert.equal(body(text("2) not a list")), "2\\) not a list");
  assert.equal(body(text("> not a quote")), "\\> not a quote");
  assert.equal(body(text("---")), "\\---");
  assert.equal(body(text("===")), "\\===");
  assert.equal(body(text("#hashtag and 3.5 and -5")), "#hashtag and 3.5 and -5");
});

test("a heading that ends in hashes keeps them", () => {
  assert.equal(body(text("C #", '<w:pStyle w:val="Heading1"/>')), "# C \\#");
});

test("a line break inside a paragraph becomes a backslash break and trailing breaks are dropped", () => {
  assert.equal(body(para(`${run("a")}<w:r><w:br/></w:r>${run("b")}<w:r><w:br/></w:r>`)), "a\\\nb");
});

test("a page break adds nothing", () => {
  assert.equal(body(para(`${run("a")}<w:r><w:br w:type="page"/></w:r>${run("b")}`)), "ab");
});

test("tabs become spaces in Markdown and tabs in plain text", () => {
  const xml = para(`${run("a")}<w:r><w:tab/></w:r>${run("b")}`);
  assert.equal(body(xml), "a b");
  assert.equal(plain(xml), "a\tb");
});

test("a non-breaking hyphen is a hyphen and a non-breaking space is a space", () => {
  assert.equal(body(para(`${run("a")}<w:r><w:noBreakHyphen/></w:r>${run("b\u00a0c")}`)), "a-b c");
});

test("hidden text is skipped", () => {
  assert.equal(body(para(run("shown ") + run("secret", "<w:vanish/>") + run("end"))), "shown end");
});

test("deleted tracked text is dropped and inserted text is kept", () => {
  const xml = para(
    `${run("keep ")}<w:del><w:r><w:delText>old</w:delText></w:r></w:del><w:ins>${run("new")}</w:ins>`,
  );
  assert.equal(body(xml), "keep new");
});

test("content controls and smart tags are read through", () => {
  const xml =
    `<w:sdt><w:sdtContent>${text("in block control")}</w:sdtContent></w:sdt>` +
    para(`<w:sdt><w:sdtContent>${run("in inline control ")}</w:sdtContent></w:sdt><w:smartTag>${run("tag")}</w:smartTag>`);
  assert.equal(body(xml), "in block control\n\nin inline control tag");
});

test("inline code comes from a monospace font", () => {
  const xml = para(run("call ") + run("foo()", '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>') + run(" now"));
  assert.equal(body(xml), "call `foo()` now");
});

test("inline code that holds backticks uses a longer fence", () => {
  const xml = para(run("see ") + run("a`b", '<w:rFonts w:ascii="Courier New"/>'));
  assert.equal(body(xml), "see ``a`b``");
});

test("inline code from the Verbatim Char style", () => {
  assert.equal(body(para(run("x ") + run("y", '<w:rStyle w:val="VerbatimChar"/>'))), "x `y`");
});

test("a paragraph that is all monospace becomes a fenced block and neighbours merge", () => {
  const mono = '<w:rFonts w:ascii="Courier New"/>';
  const xml = text("before") + para(run("line 1", mono)) + para(run("  line 2", mono)) + text("after");
  assert.equal(body(xml), "before\n\n```\nline 1\n  line 2\n```\n\nafter");
});

test("a code style paragraph is a fenced block and a fence inside the code is outlived", () => {
  assert.equal(body(text("```x```", '<w:pStyle w:val="SourceCode"/>')), "````\n```x```\n````");
});

test("the Quote style becomes a block quote", () => {
  assert.equal(body(text("wise words\u2026", '<w:pStyle w:val="Quote"/>')), "> wise words\u2026");
});

test("bullet and numbered lists keep their type and nest", () => {
  const xml =
    listItem("a", 1) + listItem("b", 1) + listItem("b1", 1, 1) + listItem("b1a", 1, 2) + listItem("c", 1) +
    listItem("x", 2) + listItem("y", 2) + listItem("y1", 2, 1);
  assert.equal(
    body(xml),
    "- a\n- b\n    - b1\n        - b1a\n- c\n\n1. x\n2. y\n    1. y1",
  );
});

test("numbering counts up, restarts nested levels and honours the start value", () => {
  const xml =
    listItem("a", 2) + listItem("b", 2) + listItem("b1", 2, 1) + listItem("b2", 2, 1) + listItem("c", 2) + listItem("c1", 2, 1) +
    text("break") + listItem("seven", 3) + listItem("eight", 3) + listItem("four", 4);
  assert.equal(
    body(xml),
    "1. a\n2. b\n    1. b1\n    2. b2\n3. c\n    1. c1\n\nbreak\n\n7. seven\n8. eight\n\n<!-- -->\n\n4. four",
  );
});

test("two numbered lists with different ids are split so Markdown does not renumber the second", () => {
  assert.equal(body(listItem("a", 2) + listItem("b", 3) + listItem("c", 3, 1)), "1. a\n\n<!-- -->\n\n7. b\n    1. c");
  assert.equal(body(listItem("a", 2) + listItem("b", 2)), "1. a\n2. b");
  assert.equal(body(listItem("a", 1) + listItem("b", 2)), "- a\n\n1. b");
});

test("numbering continues after a paragraph in the same list", () => {
  assert.equal(body(listItem("a", 2) + text("between") + listItem("b", 2)), "1. a\n\nbetween\n\n2. b");
});

test("a list that jumps two levels is clamped so it is not a code block", () => {
  assert.equal(body(listItem("deep", 1, 2)), "- deep");
  assert.equal(body(listItem("a", 1) + listItem("deep", 1, 2)), "- a\n    - deep");
});

test("numbering from a paragraph style is used", () => {
  const xml = text("styled", '<w:pStyle w:val="ListBullet"/>') + text("child", '<w:pStyle w:val="ListNumber2"/>');
  assert.equal(body(xml), "- styled\n    1. child");
});

test("numId 0 removes numbering and a none format is a normal paragraph", () => {
  assert.equal(body(text("a", '<w:pStyle w:val="ListBullet"/><w:numPr><w:numId w:val="0"/></w:numPr>')), "a");
  assert.equal(body(listItem("x", 4) + listItem("plain", 4, 1)), "4. x\n\nplain");
});

test("a numbering reference to a missing definition is a bullet", () => {
  assert.equal(body(listItem("x", 99)), "- x");
});

test("a list item keeps a line break aligned under its text", () => {
  const xml = para(`${run("a")}<w:r><w:br/></w:r>${run("b")}`, '<w:numPr><w:numId w:val="2"/></w:numPr>');
  assert.equal(body(xml), "1. a\\\n   b");
});

test("a list item is not turned into a heading unless it has a heading style", () => {
  assert.equal(body(para(run("H"), '<w:pStyle w:val="Heading2"/><w:numPr><w:numId w:val="2"/></w:numPr>')), "## H");
});

test("a table becomes a GFM table with the first row as header", () => {
  const xml = table(row(cell(text("A")), cell(text("B"))), row(cell(text("1")), cell(text("2"))));
  assert.equal(body(xml), "| A | B |\n| --- | --- |\n| 1 | 2 |");
});

test("table cells escape pipes, join paragraphs with a break and pad short rows", () => {
  const xml = table(row(cell(text("a|b")), cell(text("x") + text("y")), cell(text("z"))), row(cell(text("only"))));
  assert.equal(body(xml), "| a\\|b | x<br>y | z |\n| --- | --- | --- |\n| only |  |  |");
});

test("gridSpan adds empty cells and vMerge continuation cells are empty", () => {
  const xml = table(
    row(cell(text("wide"), '<w:gridSpan w:val="2"/>'), cell(text("c"))),
    row(cell(text("tall"), '<w:vMerge w:val="restart"/>'), cell(text("m")), cell(text("n"))),
    row(cell(text("hidden"), "<w:vMerge/>"), cell(text("o")), cell(text("p"))),
  );
  assert.equal(body(xml), "| wide |  | c |\n| --- | --- | --- |\n| tall | m | n |\n|  | o | p |");
});

test("an absurd gridSpan is capped", () => {
  const xml = table(row(cell(text("x"), '<w:gridSpan w:val="99999999"/>')));
  const out = body(xml);
  assert.equal(out.split("\n")[0].split("|").length, 63 + 2);
});

test("a nested table is flattened into its cell and a list in a cell keeps its marker", () => {
  const inner = table(row(cell(text("i1")), cell(text("i2"))), row(cell(text("i3")), cell(text("i4"))));
  const xml = table(row(cell(text("h"))), row(cell(inner + listItem("pt", 1))));
  assert.equal(body(xml), "| h |\n| --- |\n| i1 \\| i2<br>i3 \\| i4<br>- pt |");
});

test("formatting and links work inside a table cell and a line break is a br tag", () => {
  const xml = table(
    row(cell(para(run("H", B)))),
    row(cell(para(`${run("a")}<w:r><w:br/></w:r>${run("b", I)}`))),
  );
  assert.equal(body(xml), "| **H** |\n| --- |\n| a<br>*b* |");
});

test("an empty table and a table without cells produce nothing", () => {
  assert.equal(body(`<w:tbl></w:tbl>${text("after")}`), "after");
  assert.equal(body(`<w:tbl><w:tr></w:tr></w:tbl>${text("after")}`), "after");
});

test("tables are counted", () => {
  assert.equal(md({ body: table(row(cell(text("a")))) + table(row(cell(text("b")))) }).tableCount, 2);
});

test("pipes in an image label or a link destination do not split a table cell", () => {
  const xml = table(
    row(cell(text("h1")), cell(text("h2")), cell(text("h3"))),
    row(
      cell(para(drawing("rI", "A|B\\|C"))),
      cell(para(`<w:hyperlink r:id="rL">${run("t")}</w:hyperlink>`)),
      cell(para(`${run("x")}${drawing("rI", "")}`)),
    ),
  );
  const out = body(xml, {
    media: { "media/a|b.png": Buffer.from([1]) },
    extraRels: [imageRel("rI", "media/a|b.png"), externalLink("rL", "https://e.com/a|b?q=1|2")],
  });
  assert.equal(
    out,
    "| h1 | h2 | h3 |\n| --- | --- | --- |\n| ![A\\|B\\\\\\|C](word/media/a%7Cb.png) | [t](https://e.com/a%7Cb?q=1%7C2) | x![](word/media/a%7Cb.png) |",
  );
  for (const line of out.split("\n")) assert.equal(line.split(/(?<!\\)\|/).length, 5, line);
});

test("a table over the cell limit is refused", () => {
  const rows = Array.from({ length: 8000 }, () => row(cell(text("x"), '<w:gridSpan w:val="63"/>'))).join("");
  assert.throws(() => md({ body: `<w:tbl>${rows}</w:tbl>` }), { errorCode: "DOCX_TOO_LARGE" });
});

test("a text bang before a link or a footnote mark does not become an image", () => {
  const rels = { extraRels: [externalLink("x", "https://example.test/x.png")] };
  const link = `<w:hyperlink r:id="x">${run("t")}</w:hyperlink>`;
  assert.equal(body(para(run("see!") + link), rels), "see\\![t](https://example.test/x.png)");
  assert.equal(md({ body: para(run("see!") + link), ...rels }, "omit").body, "see\\![t](https://example.test/x.png)");
  assert.equal(body(para(run("see! ") + link), rels), "see! [t](https://example.test/x.png)");
  assert.equal(body(para(run("Wow!")), rels), "Wow!");
  assert.equal(
    body(para(`${run("x!")}<w:r><w:footnoteReference w:id="1"/></w:r>`), { footnotes: notes("footnote", { 1: text("n") }) }),
    "x\\![^1]\n\n[^1]: n",
  );
});

test("hashes at the end of a heading are escaped without scanning quadratically", () => {
  assert.equal(body(heading(1, "Title ###")), "# Title \\#\\#\\#");
  assert.equal(body(heading(2, "No hashes")), "## No hashes");
  const started = performance.now();
  const out = body(heading(1, `${"#".repeat(100_000)}x`));
  assert.equal(out, `# ${"#".repeat(100_000)}x`);
  assert.ok(performance.now() - started < 1000);
});

test("text hidden by the default paragraph style is not exported, and a direct override shows it", () => {
  const hidden = STYLES.replace('<w:name w:val="Normal"/>', '<w:name w:val="Normal"/><w:rPr><w:vanish/></w:rPr>').replace(
    "</w:styles>",
    '<w:style w:type="paragraph" w:styleId="Plain"><w:name w:val="Plain"/></w:style></w:styles>',
  );
  const xml =
    text("secret") + para(run("shown", '<w:vanish w:val="0"/>')) + text("inherits", '<w:pStyle w:val="Quote"/>') +
    text("unrelated", '<w:pStyle w:val="Plain"/>') + text("unknown", '<w:pStyle w:val="Missing"/>');
  assert.equal(body(xml, { styles: hidden }), "shown\n\nunrelated");
  assert.equal(plain(xml, { styles: hidden }), "shown\n\nunrelated");
});

test("the default paragraph style also supplies formatting, and a character default style is not used", () => {
  const bold = STYLES.replace('<w:name w:val="Normal"/>', '<w:name w:val="Normal"/><w:rPr><w:b/></w:rPr>');
  assert.equal(body(text("a") + text("h", '<w:pStyle w:val="Heading2"/>'), { styles: bold }), "**a**\n\n## h");
  const character = STYLES.replace(
    "</w:styles>",
    '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:rPr><w:vanish/></w:rPr></w:style></w:styles>',
  );
  assert.equal(body(text("visible"), { styles: character }), "visible");
  assert.equal(body(text("a"), { styles: STYLES.replace(' w:default="1"', "") }), "a");
});

test("an external hyperlink becomes a Markdown link with an escaped destination", () => {
  const xml = para(`<w:hyperlink r:id="rIdA">${run("site")}</w:hyperlink>${run(" and ")}<w:hyperlink r:id="rIdB">${run("mail", B)}</w:hyperlink>`);
  assert.equal(
    body(xml, { extraRels: [externalLink("rIdA", "https://example.com/a b(c)?x=1&y=2"), externalLink("rIdB", "mailto:a@b.co")] }),
    "[site](https://example.com/a%20b%28c%29?x=1&y=2) and [**mail**](mailto:a@b.co)",
  );
});

test("a hyperlink with an anchor appends it and a leading space moves outside the link", () => {
  const xml = para(`${run("go")}<w:hyperlink r:id="rIdA" w:anchor="part">${run(" here ")}</w:hyperlink>${run("now")}`);
  assert.equal(body(xml, { extraRels: [externalLink("rIdA", "https://e.com/p")] }), "go [here](https://e.com/p#part) now");
});

test("an internal anchor link is plain text", () => {
  assert.equal(body(para(`<w:hyperlink w:anchor="_Toc1">${run("Intro")}</w:hyperlink>`)), "Intro");
});

test("links with an unsafe scheme keep their text and add a warning", () => {
  const rels = [
    externalLink("a", "javascript:alert(1)"),
    externalLink("b", "data:text/html;base64,AAAA"),
    externalLink("c", "file:///etc/passwd"),
    externalLink("d", "C:\\docs\\other.docx"),
    externalLink("e", "JaVaScRiPt:alert(1)"),
    externalLink("f", "  \tjavascript:alert(1)"),
  ];
  const xml = ["a", "b", "c", "d", "e", "f"].map((id) => para(`<w:hyperlink r:id="${id}">${run(`text ${id}`)}</w:hyperlink>`)).join("");
  const result = md({ body: xml, extraRels: rels });
  assert.equal(result.body, ["a", "b", "c", "d", "e", "f"].map((id) => `text ${id}`).join("\n\n"));
  assert.match(result.warnings.join("\n"), /unsupported or local target/);
});

test("a link without any text produces no empty brackets", () => {
  assert.equal(body(para(`<w:hyperlink r:id="a">${run("  ")}</w:hyperlink>${run("x")}`), { extraRels: [externalLink("a", "https://e.com")] }), "x");
});

test("a hyperlink field is read as a link and other fields keep their result text", () => {
  const field = (instr: string, result: string): string =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(result)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const xml = para(
    run("see ") + field('HYPERLINK "https://e.com/x"', "the page") + run(", page ") + field("PAGE", "3") + run(", ") + field('HYPERLINK \\l "_Toc9"', "toc entry"),
  );
  assert.equal(body(xml), "see [the page](https://e.com/x), page 3, toc entry");
});

test("a fldSimple hyperlink is read", () => {
  const xml = para(`<w:fldSimple w:instr='HYPERLINK "https://e.com/s"'>${run("simple")}</w:fldSimple>`);
  assert.equal(body(xml), "[simple](https://e.com/s)");
});

test("an unclosed field does not swallow the document", () => {
  const xml = para(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK "https://e.com"</w:instrText></w:r>${run("hidden instr result")}`) + text("next");
  assert.equal(body(xml), "next");
});

test("footnotes and endnotes are numbered in reading order and listed at the end", () => {
  const xml =
    para(`${run("one")}<w:r><w:endnoteReference w:id="7"/></w:r>`) +
    para(`${run("two")}<w:r><w:footnoteReference w:id="3"/></w:r>`);
  const result = md({
    body: xml,
    footnotes: notes("footnote", { 3: para(run("Foot text", I)) }),
    endnotes: notes("endnote", { 7: text("End text") + text("Second paragraph") }),
  });
  assert.equal(result.body, "one[^1]\n\ntwo[^2]\n\n[^1]: End text\n\n    Second paragraph\n\n[^2]: *Foot text*");
  assert.equal(result.footnoteCount, 2);
});

test("the separator notes are never listed and an unknown reference is dropped with a warning", () => {
  const result = md({
    body: para(`${run("x")}<w:r><w:footnoteReference w:id="9"/></w:r><w:r><w:footnoteReference w:id="-1"/></w:r>`),
    footnotes: notes("footnote", { 1: text("never referenced") }),
  });
  assert.equal(result.body, "x");
  assert.equal(result.footnoteCount, 0);
  assert.match(result.warnings[0], /does not exist/);
});

test("a hyperlink inside a footnote uses the relationships of the footnote part", () => {
  const link = para(`<w:hyperlink r:id="rIdN">${run("src")}</w:hyperlink>`);
  const result = md({
    body: para(`${run("t")}<w:r><w:footnoteReference w:id="1"/></w:r>`),
    footnotes: notes("footnote", { 1: link }),
    noteRels: [externalLink("rIdN", "https://notes.example/s")],
  });
  assert.equal(result.body, "t[^1]\n\n[^1]: [src](https://notes.example/s)");
});

test("a note that refers to a note does not recurse", () => {
  const result = md({
    body: para(`${run("t")}<w:r><w:footnoteReference w:id="1"/></w:r>`),
    footnotes: notes("footnote", { 1: para(`${run("n")}<w:r><w:footnoteReference w:id="1"/></w:r>`) }),
  });
  assert.equal(result.body, "t[^1]\n\n[^1]: n");
});

test("plain text lists footnotes as numbered lines", () => {
  const out = plain(para(`${run("t")}<w:r><w:footnoteReference w:id="1"/></w:r>`), {
    footnotes: notes("footnote", { 1: text("note") }),
  });
  assert.equal(out, "t[1]\n\n[1] note");
});

const media = { "media/image1.png": PNG_1X1 };
const imageParts = (alt = "A pixel"): Parts => ({
  body: para(`${run("see ")}${drawing("rIdImg", alt)}`),
  media,
  extraRels: [imageRel("rIdImg", "media/image1.png")],
});

test("an image is referenced by its path by default and listed in the output", () => {
  const result = md(imageParts());
  assert.equal(result.body, "see ![A pixel](word/media/image1.png)");
  assert.deepEqual(result.images, [
    { path: "word/media/image1.png", contentType: "image/png", bytes: PNG_1X1.length, altText: "A pixel", linked: false },
  ]);
});

test("inline mode embeds a data URI", () => {
  const result = md(imageParts(), "inline");
  assert.equal(result.body, `see ![A pixel](data:image/png;base64,${PNG_1X1.toString("base64")})`);
});

test("omit mode drops the image from the text but still lists it", () => {
  const result = md(imageParts(), "omit");
  assert.equal(result.body, "see");
  assert.equal(result.images.length, 1);
});

test("alt text is escaped and a missing alt text is empty", () => {
  assert.equal(md(imageParts("a [b]\nc")).body, "see ![a \\[b\\] c](word/media/image1.png)");
  assert.equal(md(imageParts("")).body, "see ![](word/media/image1.png)");
});

test("the same image used twice is listed once", () => {
  const result = md({
    body: para(drawing("rIdImg", "one")) + para(drawing("rIdImg", "two")),
    media,
    extraRels: [imageRel("rIdImg", "media/image1.png")],
  });
  assert.equal(result.images.length, 1);
  assert.equal(result.body, "![one](word/media/image1.png)\n\n![two](word/media/image1.png)");
});

test("an image alone in a paragraph counts as content", () => {
  assert.equal(md({ ...imageParts(), body: para(drawing("rIdImg", "x")) }).body, "![x](word/media/image1.png)");
});

test("an image with an unknown type is referenced by path even in inline mode", () => {
  const result = md(
    { body: para(drawing("r1", "x")), media: { "media/blob.bin": Buffer.from("zz") }, extraRels: [imageRel("r1", "media/blob.bin")] },
    "inline",
  );
  assert.equal(result.body, "![x](word/media/blob.bin)");
  assert.match(result.warnings.join(), /cannot be inlined/);
});

test("inline images stop at the total limit", () => {
  const big = Buffer.alloc(2 * 1024 * 1024, 7);
  const xml = [1, 2, 3].map((n) => para(drawing(`r${n}`, `i${n}`))).join("");
  const result = md(
    {
      body: xml,
      media: { "media/a.png": big, "media/b.png": big, "media/c.png": big },
      extraRels: [imageRel("r1", "media/a.png"), imageRel("r2", "media/b.png"), imageRel("r3", "media/c.png")],
    },
    "inline",
  );
  const lines = result.body.split("\n\n");
  assert.ok(lines[0].includes("data:image/png;base64,"));
  assert.ok(lines[1].includes("data:image/png;base64,"));
  assert.equal(lines[2], "![i3](word/media/c.png)");
  assert.match(result.warnings.join(), /8 MiB/);
});

test("an image that points to a missing part or relationship is dropped with a warning", () => {
  const result = md({ body: para(run("a") + drawing("nope", "x") + drawing("gone", "y")), extraRels: [imageRel("gone", "media/none.png")] });
  assert.equal(result.body, "a");
  assert.equal(result.warnings.length, 2);
});

test("a linked image keeps its https URL and one with another scheme is dropped", () => {
  const rel = (id: string, target: string): string =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}" TargetMode="External"/>`;
  const linked = (id: string): string =>
    `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="p" descr="remote"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:link="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const result = md({ body: para(linked("a") + linked("b")), extraRels: [rel("a", "https://img.example/x.png"), rel("b", "file:///c:/x.png")] });
  assert.equal(result.body, "![remote](https://img.example/x.png)");
  assert.deepEqual(result.images, [{ path: "https://img.example/x.png", contentType: "", bytes: 0, altText: "remote", linked: true }]);
});

test("a legacy VML image is read", () => {
  const xml = para(`<w:r><w:pict><v:shape alt="vml alt"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></w:r>`);
  assert.equal(body(xml, { media, extraRels: [imageRel("rIdImg", "media/image1.png")] }), "![vml alt](word/media/image1.png)");
});

test("an AlternateContent drawing is read once", () => {
  const xml = para(
    `<w:r><mc:AlternateContent><mc:Choice>${drawing("rIdImg", "choice").replace(/^<w:r>|<\/w:r>$/g, "")}</mc:Choice><mc:Fallback><w:pict><v:shape alt="fallback"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`,
  );
  assert.equal(body(xml, { media, extraRels: [imageRel("rIdImg", "media/image1.png")] }), "![choice](word/media/image1.png)");
});

test("text box content follows its paragraph once", () => {
  const box = `<w:txbxContent>${text("inside box")}</w:txbxContent>`;
  const xml = para(
    `${run("anchor")}<w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx>${box}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox>${box}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`,
  );
  const result = md({ body: xml + text("after") });
  assert.equal(result.body, "anchor\n\ninside box\n\nafter");
  assert.match(result.warnings.join(), /Text box/);
});

test("equations are flattened to text with a warning", () => {
  const math = (value: string): string => `<m:oMath><m:r><m:t>${value}</m:t></m:r></m:oMath>`;
  const result = md({ body: para(`${run("e = ")}${math("mc2")}`) + para(`<m:oMathPara>${math("x=1")}${math("y=2")}</m:oMathPara>`) });
  assert.equal(result.body, "e = mc2\n\nx=1y=2");
  assert.match(result.warnings[0], /Equations/);
});

test("the title comes from the document properties and word count covers the body", () => {
  const result = md({ body: text("one two") + text("three"), title: "My <doc>" });
  assert.equal(result.title, "My <doc>");
  assert.equal(result.wordCount, 3);
});

test("unreadable document properties add a warning and an empty title", () => {
  const result = md({ body: text("x"), title: "T", extraFiles: { "docProps/core.xml": "<broken" } });
  assert.equal(result.title, "");
  assert.match(result.warnings[0], /properties/);
});

test("an empty document gives an empty result and a warning", () => {
  const result = md({ body: "" });
  assert.equal(result.body, "");
  assert.deepEqual(result.warnings, ["The document has no text."]);
});

test("plain text keeps lists and joins table cells with tabs", () => {
  const xml =
    heading(1, "Title") + text("para") + listItem("a", 1) + listItem("b", 1, 1) + listItem("c", 2) +
    table(row(cell(text("h1")), cell(text("h2"))), row(cell(text("x") + text("y")), cell(text("z"))));
  assert.equal(plain(xml), "Title\n\npara\n\n- a\n  - b\n\n1. c\n\nh1\th2\nx y\tz");
});

test("plain text does not escape and drops formatting and links", () => {
  const xml = para(run("a*b ", B) + `<w:hyperlink r:id="x">${run("link")}</w:hyperlink>`);
  assert.equal(plain(xml, { extraRels: [externalLink("x", "https://e.com")] }), "a*b link");
});

test("a stored (uncompressed) archive reads like a compressed one", () => {
  const parts = { body: heading(1, "Hi") + text("x") };
  assert.equal(md({ ...parts, method: "store" }).body, md(parts).body);
});

test("strict namespaces and unusual prefixes are understood", () => {
  const strictBody = `<?xml version="1.0"?><x:document xmlns:x="http://purl.oclc.org/ooxml/wordprocessingml/main"><x:body><x:p><x:r><x:rPr><x:b/></x:rPr><x:t>strict</x:t></x:r></x:p></x:body></x:document>`;
  const base = docx({ body: "" });
  const rebuilt = docx({ body: "", extraFiles: { "word/document.xml": strictBody } });
  assert.notEqual(base.length, rebuilt.length);
  assert.equal(convertDocx(rebuilt.toString("base64"), "markdown").body, "**strict**");
});

test("a default namespace on the document is understood", () => {
  const doc = `<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><body><p><r><t>default ns</t></r></p></body></document>`;
  assert.equal(convertDocx(docx({ body: "", extraFiles: { "word/document.xml": doc } }).toString("base64"), "markdown").body, "default ns");
});

test("a large document converts quickly", () => {
  const xml = Array.from({ length: 20_000 }, (_, i) => para(run(`Paragraph ${i} with `) + run("bold", B) + run(" and text."))).join("");
  const started = performance.now();
  const result = md({ body: xml });
  assert.ok(performance.now() - started < 5000, "conversion took too long");
  assert.equal(result.body.split("\n\n").length, 20_000);
});

test("a long list with many levels converts without a stack overflow", () => {
  const xml = Array.from({ length: 5000 }, (_, i) => listItem(`item ${i}`, 1, i % 3)).join("");
  assert.equal(md({ body: xml }).body.split("\n").length, 5000);
});

test("a baseline vertical alignment cancels a superscript from the character style", () => {
  const styles = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Up"><w:name w:val="Up"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style></w:styles>`;
  const xml = para(run("a", '<w:rStyle w:val="Up"/>') + run("b", '<w:rStyle w:val="Up"/><w:vertAlign w:val="baseline"/>'));
  assert.equal(body(xml, { styles }), "<sup>a</sup>b");
});

test("a link in a heading keeps its text and loses only bold", () => {
  const xml = para(`<w:hyperlink r:id="a">${run("Site", B)}</w:hyperlink>`, '<w:pStyle w:val="Heading2"/>');
  assert.equal(body(xml, { extraRels: [externalLink("a", "https://e.com")] }), "## [Site](https://e.com)");
});

test("hyperlink field switches with arguments are skipped and the target is still found", () => {
  const field = (instr: string): string =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instr}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("x")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  assert.equal(body(para(field('HYPERLINK \\o "tip text" \\t "_blank" \\n \\m "https://e.com/p"'))), "[x](https://e.com/p)");
  assert.equal(body(para(field('HYPERLINK "https://e.com/p" \\l "frag"'))), "[x](https://e.com/p#frag)");
  assert.equal(body(para(field("HYPERLINK"))), "x");
});

test("a carriage return element is a line break", () => {
  assert.equal(body(para(`${run("a")}<w:r><w:cr/></w:r>${run("b")}`)), "a\\\nb");
});

test("an AlternateContent block inside a table cell and table rows inside content controls are read", () => {
  const rowInControl = `<w:sdt><w:sdtContent>${row(cell(text("h")))}</w:sdtContent></w:sdt>`;
  const rowBody = `<w:tbl>${rowInControl}${row(cell(`<mc:AlternateContent><mc:Fallback>${text("fallback text")}</mc:Fallback></mc:AlternateContent>`))}</w:tbl>`;
  assert.equal(body(rowBody), "| h |\n| --- |\n| fallback text |");
});

test("a nested AlternateContent in a drawing picks the choice", () => {
  const inner = `<mc:AlternateContent><mc:Choice>${drawing("rIdImg", "nested").replace(/^<w:r>|<\/w:r>$/g, "")}</mc:Choice></mc:AlternateContent>`;
  const xml = para(`<w:r><w:drawing><wp:inline>${inner}</wp:inline></w:drawing></w:r>`);
  assert.equal(body(xml, { media, extraRels: [imageRel("rIdImg", "media/image1.png")] }), "![nested](word/media/image1.png)");
});

test("a code block in plain text keeps its lines", () => {
  const mono = '<w:rFonts w:ascii="Courier New"/>';
  assert.equal(plain(para(run("a = 1", mono)) + para(run("b = 2", mono))), "a = 1\nb = 2");
});

test("a List Bullet 2 style nests under the previous item even when its numbering level is 0", () => {
  const xml = text("a", '<w:pStyle w:val="ListBullet"/>') + text("b", '<w:pStyle w:val="ListBullet2"/>') + text("c", '<w:pStyle w:val="ListBullet"/>');
  assert.equal(body(xml), "- a\n    - b\n- c");
  assert.equal(body(text("only", '<w:pStyle w:val="ListBullet2"/>')), "- only");
});

const withStyles = (extra: string): string => STYLES.replace("</w:styles>", `${extra}</w:styles>`);

test("text hidden by a paragraph style is skipped and a direct override shows it again", () => {
  const styles = withStyles('<w:style w:type="paragraph" w:styleId="Secret"><w:name w:val="Secret"/><w:basedOn w:val="Normal"/><w:rPr><w:vanish/></w:rPr></w:style>');
  const secret = '<w:pStyle w:val="Secret"/>';
  assert.equal(body(text("hidden", secret) + text("shown"), { styles }), "shown");
  assert.equal(body(para(run("shown", '<w:vanish w:val="0"/>'), secret), { styles }), "shown");
  assert.equal(plain(text("hidden", secret) + text("shown"), { styles }), "shown");
});

test("paragraph style run properties apply under character style and direct properties", () => {
  const styles = withStyles('<w:style w:type="paragraph" w:styleId="Loud"><w:name w:val="Loud"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>');
  const xml = para(run("a ") + run("b", '<w:b w:val="0"/>'), '<w:pStyle w:val="Loud"/>');
  assert.equal(body(xml, { styles }), "**a** b");
});

test("a direct vertical alignment replaces the inherited one in both directions", () => {
  const styles = withStyles(
    '<w:style w:type="character" w:styleId="Up"><w:name w:val="Up"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Down"><w:name w:val="Down"/><w:rPr><w:vertAlign w:val="subscript"/></w:rPr></w:style>',
  );
  const xml =
    para(run("a", '<w:rStyle w:val="Up"/><w:vertAlign w:val="subscript"/>')) +
    para(run("b", '<w:rStyle w:val="Down"/><w:vertAlign w:val="superscript"/>'));
  assert.equal(body(xml, { styles }), "<sub>a</sub>\n\n<sup>b</sup>");
});

const mono = '<w:rFonts w:ascii="Courier New"/>';

test("a document with a very large number of backtick runs still converts", () => {
  const inline = para(run("x ") + run("`a".repeat(200_000), mono) + run(" y"));
  assert.match(body(inline), /^x `{2}/);
  const block = para(run("```a".repeat(200_000), mono));
  assert.match(body(block), /^`{4}\n/);
});

test("a monospace pipe in a table cell stays in its cell", () => {
  const xml = table(row(cell(para(run("a|b", mono)) + text("x")), cell(text("c"))));
  assert.equal(body(xml), "| `a\\|b`<br>x | c |\n| --- | --- |");
});

test("literal block syntax in list items is escaped on every line", () => {
  assert.equal(body(listItem("# x", 1)), "- \\# x");
  assert.equal(body(listItem("> q", 1) + listItem("1. n", 1)), "- \\> q\n- 1\\. n");
  const xml = para(`${run("first")}<w:r><w:br/></w:r>${run("- second")}`, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  assert.equal(body(xml), "- first\\\n  \\- second");
});

test("EMF and WMF images are referenced by path with a warning in inline mode", () => {
  for (const ext of ["emf", "wmf"]) {
    const result = md(
      { body: para(drawing("r1", "x")), media: { [`media/pic.${ext}`]: Buffer.from("zz") }, extraRels: [imageRel("r1", `media/pic.${ext}`)] },
      "inline",
    );
    assert.equal(result.body, `![x](word/media/pic.${ext})`);
    assert.match(result.warnings.join(), /cannot be inlined/);
  }
});

test("XML parts in UTF-16 with a byte order mark are decoded", () => {
  const xml = `<?xml version="1.0" encoding="UTF-16"?><w:document ${W}><w:body>${text("caf\u00e9 \u4e2d")}</w:body></w:document>`;
  const little = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]);
  const big = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(xml, "utf16le").swap16()]);
  for (const data of [little, big]) assert.equal(body("", { extraFiles: { "word/document.xml": data } }), "caf\u00e9 \u4e2d");
});

test("a long run of whitespace converts in linear time", () => {
  const spaces = " ".repeat(300_000);
  const xml =
    para(run(`a${spaces}b`)) +
    para(run(`${spaces}c`, B)) +
    para(run(`d${spaces}e`, mono)) +
    para(run(`f${spaces}g`, mono) + run("h")) +
    table(row(cell(para(run(`i${spaces}j`, mono)) + para(run("k", mono)))));
  const started = performance.now();
  md({ body: xml });
  plain(xml);
  assert.ok(performance.now() - started < 3000);
});

test("a table row with too many spanned cells is refused before it is built", () => {
  const cells = Array.from({ length: 8000 }, () => cell(text("x"), '<w:gridSpan w:val="63"/>')).join("");
  assert.throws(() => md({ body: `<w:tbl>${row(cells)}</w:tbl>` }), { errorCode: "DOCX_TOO_LARGE" });
});

const wideTable = (): string => `<w:tbl>${Array.from({ length: 6350 }, () => row(cell(text("x"), '<w:gridSpan w:val="63"/>'))).join("")}</w:tbl>`;

test("tables that are each within the limit but together over the document budget are refused", () => {
  assert.equal(md({ body: wideTable() + wideTable() }).tableCount, 2);
  assert.throws(() => md({ body: wideTable() + wideTable() + wideTable() }), { errorCode: "DOCX_TOO_LARGE", message: /together/ });
});

test("tables in a footnote and nested tables count toward the document budget", () => {
  const reference = para(`${run("x")}<w:r><w:footnoteReference w:id="1"/></w:r>`);
  assert.throws(() => md({ body: reference + wideTable() + wideTable(), footnotes: notes("footnote", { 1: wideTable() }) }), {
    errorCode: "DOCX_TOO_LARGE",
    message: /together/,
  });
  const nested = `<w:tbl>${row(cell(wideTable() + text("end")))}</w:tbl>`;
  assert.throws(() => md({ body: nested + wideTable() + wideTable() }), { errorCode: "DOCX_TOO_LARGE", message: /together/ });
});
