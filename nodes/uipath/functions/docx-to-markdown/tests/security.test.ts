import assert from "node:assert/strict";
import { test } from "node:test";
import { convertDocx } from "../functions/_convert.ts";
import { MAX_OUTPUT_CHARS } from "../functions/_render.ts";
import { MAX_ENTRY_BYTES } from "../functions/_zip.ts";
import { docx, drawing, esc, externalLink, imageRel, notes, para, PNG_1X1, run, text, W, zip } from "./docxBuilder.ts";

const convert = (data: Buffer, images: "reference" | "inline" | "omit" = "reference") => convertDocx(data.toString("base64"), "markdown", images);
const document = (inner: string): string => `<?xml version="1.0"?><w:document ${W}><w:body>${inner}</w:body></w:document>`;

test("a document part that expands past the per-part limit is refused without inflating it", () => {
  const padding = " ".repeat(MAX_ENTRY_BYTES + 1024);
  const started = performance.now();
  assert.throws(() => convert(docx({ body: "", extraFiles: { "word/document.xml": document(`<w:p/>${padding}`) } })), {
    errorCode: "DOCX_TOO_LARGE",
  });
  assert.ok(performance.now() - started < 3000);
});

test("a part whose declared size lies is refused as a zip bomb", () => {
  const data = docx({ body: text("x"), method: "deflate" });
  const names = ["word/document.xml"];
  const end = data.length - 22;
  let at = data.readUInt32LE(end + 16);
  let patched = 0;
  while (at < end) {
    const nameLength = data.readUInt16LE(at + 28);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    if (names.includes(name)) {
      data.writeUInt32LE(3, at + 24);
      patched++;
    }
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  assert.equal(patched, 1);
  assert.throws(() => convert(data), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /zip bomb/ });
});

test("deeply nested XML in the document is refused", () => {
  const nested = "<w:sdt><w:sdtContent>".repeat(200) + text("deep") + "</w:sdtContent></w:sdt>".repeat(200);
  assert.throws(() => convert(docx({ body: nested })), { errorCode: "DOCX_TOO_LARGE", message: /nests deeper/ });
});

test("a billion-laughs payload in the document part is refused", () => {
  const bomb = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><w:document ${W}><w:body><w:p><w:r><w:t>&c;</w:t></w:r></w:p></w:body></w:document>`;
  assert.throws(() => convert(docx({ body: "", extraFiles: { "word/document.xml": bomb } })), { errorCode: "DOCX_CORRUPT_XML" });
});

test("an external entity in any part is refused", () => {
  const styles = `<?xml version="1.0"?><!DOCTYPE s [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:styles ${W}/>`;
  assert.throws(() => convert(docx({ body: text("x"), styles })), { errorCode: "DOCX_CORRUPT_XML", message: /DOCTYPE/ });
});

test("a huge image is never read when images are only referenced or inlined past the budget", () => {
  const big = Buffer.alloc(20 * 1024 * 1024, 1);
  const parts = {
    body: para(run("a") + drawing("r1", "big")),
    media: { "media/big.png": big },
    extraRels: [imageRel("r1", "media/big.png")],
    method: "store" as const,
  };
  const started = performance.now();
  assert.equal(convert(docx(parts), "reference").body, "a![big](word/media/big.png)");
  const inline = convert(docx(parts), "inline");
  assert.equal(inline.body, "a![big](word/media/big.png)");
  assert.match(inline.warnings.join(), /8 MiB/);
  assert.ok(performance.now() - started < 3000);
});

test("hostile text cannot break out of Markdown", () => {
  const evil = "](javascript:alert(1)) <script>alert(1)</script> ![x](http://e.com/a.png) <http://e.com> `x` | y";
  const out = convert(docx({ body: text(evil) })).body;
  assert.equal(out, "\\](javascript:alert(1)) \\<script>alert(1)\\</script> !\\[x\\](http://e.com/a.png) \\<http://e.com> \\`x\\` | y");
  assert.ok(!/(^|[^\\])\[/.test(out));
  assert.ok(!/(^|[^\\])</.test(out));
});

test("hostile text in a table cell, alt text and a link target cannot break out either", () => {
  const rel = `<Relationship Id="rL" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://e.com/a)[x](javascript:1)" TargetMode="External"/>`;
  const out = convert(
    docx({
      body: para(`<w:hyperlink r:id="rL">${run("t")}</w:hyperlink>`) + para(drawing("rI", "a](javascript:1)[b")),
      media: { "media/i.png": Buffer.from([1]) },
      extraRels: [rel, imageRel("rI", "media/i.png")],
    }),
  ).body;
  assert.equal(out, "[t](https://e.com/a%29[x]%28javascript:1%29)\n\n![a\\](javascript:1)\\[b](word/media/i.png)");
});

test("an image path or link with spaces and parentheses is escaped", () => {
  const out = convert(
    docx({
      body: para(drawing("rI", "x")),
      media: { "media/my (1) pic.png": Buffer.from([1]) },
      extraRels: [imageRel("rI", "media/my (1) pic.png")],
    }),
  ).body;
  assert.equal(out, "![x](word/media/my%20%281%29%20pic.png)");
});

test("control characters in text are removed", () => {
  assert.equal(convert(docx({ body: text("a\u0000b\u0007c\u001fd") })).body, "abcd");
});

test("a part name with traversal segments or odd characters is only ever a lookup key", () => {
  const data = zip({
    "[Content_Types].xml": "<Types/>",
    "../../evil.txt": "x",
    "/abs/path": "y",
    "word\\document.xml": "z",
  });
  assert.throws(() => convert(data), { errorCode: "DOCX_NOT_DOCX" });
});

test("a link, a field or a text box with 200,000 children is converted without a call stack fault", () => {
  const runs = run("x").repeat(200_000);
  assert.equal(convert(docx({ body: para(`<w:hyperlink w:anchor="a">${runs}</w:hyperlink>`) })).body, "x".repeat(200_000));
  assert.equal(convert(docx({ body: para(`<w:fldSimple w:instr="PAGE">${runs}</w:fldSimple>`) })).body, "x".repeat(200_000));
  const box = `<w:r><w:pict><v:shape><v:textbox><w:txbxContent>${text("x").repeat(200_000)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const out = convert(docx({ body: para(run("a") + box) }));
  assert.equal(out.body, `a\n\n${Array.from({ length: 200_000 }, () => "x").join("\n\n")}`);
});

const blips = (count: number): string => '<a:blip r:embed="rI"/>'.repeat(count);
const bigDrawing = (alt: string, count: number): string =>
  `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="p" descr="${esc(alt)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill>${blips(count)}</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const image = { media: { "media/i.png": PNG_1X1 }, extraRels: [imageRel("rI", "media/i.png")] };

test("alt text is cut to 1,000 characters and the cut is reported", () => {
  const result = convert(docx({ body: para(drawing("rI", "a".repeat(5000))), ...image }));
  assert.equal(result.body, `![${"a".repeat(1000)}](word/media/i.png)`);
  assert.equal(result.images[0].altText.length, 1000);
  assert.deepEqual(result.warnings, ["Alt text longer than 1000 characters was cut."]);
});

test("one large alt text repeated for many images in a drawing is refused by the output budget", () => {
  const count = Math.ceil(MAX_OUTPUT_CHARS / 1000) + 2000;
  const started = performance.now();
  assert.throws(() => convert(docx({ body: para(bigDrawing("a".repeat(10 * 1024 * 1024), count)), ...image })), {
    errorCode: "DOCX_TOO_LARGE",
    message: /converted text is larger/,
  });
  assert.ok(performance.now() - started < 10_000);
});

test("a long content type is cut to 1,000 characters", () => {
  const types = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png;${"x".repeat(5000)}"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const result = convert(docx({ body: para(drawing("rI", "a")), ...image, extraFiles: { "[Content_Types].xml": types } }), "inline");
  assert.equal(result.images[0].contentType.length, 1000);
  assert.equal(result.body, "![a](word/media/i.png)");
});

const MANY = 100_000;
const link = `<w:hyperlink r:id="x">${run("a")}</w:hyperlink>`;
const linkRel = { extraRels: [externalLink("x", "https://e.x/y")] };

test("100,000 links in one paragraph are converted in linear time", () => {
  const started = performance.now();
  const result = convert(docx({ body: para(link.repeat(MANY)), ...linkRel }));
  assert.equal(result.body, "[a](https://e.x/y)".repeat(MANY));
  assert.ok(performance.now() - started < 3000);
});

test("200,000 footnote marks in one paragraph are converted in linear time", () => {
  const mark = '<w:r><w:footnoteReference w:id="1"/></w:r>';
  const started = performance.now();
  const result = convert(docx({ body: para(mark.repeat(2 * MANY)), footnotes: notes("footnote", { 1: text("n") }) }));
  assert.equal(result.body, `${"[^1]".repeat(2 * MANY)}\n\n[^1]: n`);
  assert.ok(performance.now() - started < 3000);
});

test("100,000 bangs each followed by a link are converted in linear time", () => {
  const started = performance.now();
  const result = convert(docx({ body: para((run("!") + link).repeat(MANY)), ...linkRel }));
  assert.equal(result.body, "\\![a](https://e.x/y)".repeat(MANY));
  assert.ok(performance.now() - started < 3000);
});
