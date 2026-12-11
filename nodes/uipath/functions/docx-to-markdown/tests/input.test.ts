import assert from "node:assert/strict";
import { test } from "node:test";
import { convertDocx, decodeInput } from "../functions/_convert.ts";
import { MAX_ARCHIVE_BYTES } from "../functions/_zip.ts";
import { docx, relsXml, text, zip } from "./docxBuilder.ts";

const sample = docx({ body: text("hello") });
const b64 = sample.toString("base64");
const convert = (value: unknown) => convertDocx(value, "markdown").body;

test("plain Base64 decodes", () => {
  assert.equal(convert(b64), "hello");
});

test("a data URI prefix, line breaks, URL-safe characters and missing padding are accepted", () => {
  assert.equal(convert(`data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${b64}`), "hello");
  assert.equal(convert(b64.replace(/(.{76})/g, "$1\r\n")), "hello");
  assert.equal(convert(`  \n${b64}\n `), "hello");
  assert.equal(convert(b64.replace(/\+/g, "-").replace(/\//g, "_")), "hello");
  assert.equal(convert(b64.replace(/=+$/, "")), "hello");
});

for (const [name, value] of [
  ["a number", 5],
  ["null", null],
  ["undefined", undefined],
  ["an object", { a: 1 }],
  ["an array", [1]],
] as const) {
  test(`${name} is rejected`, () => {
    assert.throws(() => decodeInput(value), { errorCode: "DOCX_INPUT_INVALID", message: /must be a string/ });
  });
}

test("an empty string and a prefix with no data are rejected", () => {
  assert.throws(() => decodeInput(""), { errorCode: "DOCX_INPUT_INVALID", message: /empty/ });
  assert.throws(() => decodeInput("   \n"), { errorCode: "DOCX_INPUT_INVALID", message: /empty/ });
  assert.throws(() => decodeInput("data:x;base64,"), { errorCode: "DOCX_INPUT_INVALID", message: /empty/ });
});

test("text that is not Base64 is rejected with advice", () => {
  assert.throws(() => decodeInput("this is not base64!"), { errorCode: "DOCX_INPUT_INVALID", message: /not valid Base64/ });
  assert.throws(() => decodeInput("UEsDBA=x"), { errorCode: "DOCX_INPUT_INVALID" });
  assert.throws(() => decodeInput("QUJDR"), { errorCode: "DOCX_INPUT_INVALID" });
  assert.throws(() => decodeInput("http://example.com/file.docx"), { errorCode: "DOCX_INPUT_INVALID" });
  assert.throws(() => decodeInput("C:\\files\\a.docx"), { errorCode: "DOCX_INPUT_INVALID" });
});

test("a PDF, an old .doc and a plain text file are named in the error", () => {
  assert.throws(() => decodeInput(Buffer.from("%PDF-1.7 ...").toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /PDF/ });
  assert.throws(() => decodeInput(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).toString("base64")), {
    errorCode: "DOCX_LEGACY_OR_ENCRYPTED",
    message: /\.doc.*password/,
  });
  assert.throws(() => decodeInput(Buffer.from("just some text").toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /bytes PK/ });
});

test("a file over the size limit is rejected before it is decoded", () => {
  assert.throws(() => decodeInput("A".repeat(Math.ceil(MAX_ARCHIVE_BYTES / 3) * 4 * 2)), { errorCode: "DOCX_TOO_LARGE" });
});

test("a file just over the limit after decoding is rejected", () => {
  const data = Buffer.alloc(MAX_ARCHIVE_BYTES + 1, 0x50);
  assert.throws(() => decodeInput(data.toString("base64")), { errorCode: "DOCX_TOO_LARGE" });
});

test("a ZIP that is not an Office package is named", () => {
  assert.throws(() => convert(zip({ "readme.txt": "hi" }).toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /Content_Types/ });
});

test("an Excel or PowerPoint package is refused", () => {
  const types = (main: string, type: string): string =>
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${main}" ContentType="${type}"/></Types>`;
  const rels = relsXml(['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>']);
  const xlsx = zip({
    "[Content_Types].xml": types("xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
    "_rels/.rels": rels,
    "xl/workbook.xml": "<workbook/>",
  });
  assert.throws(() => convert(xlsx.toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /spreadsheetml/ });
  const noMain = zip({ "[Content_Types].xml": types("x", "y"), "_rels/.rels": rels });
  assert.throws(() => convert(noMain.toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /Excel or PowerPoint/ });
});

test("a document part without a body is refused", () => {
  const broken = docx({ body: "", extraFiles: { "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>' } });
  assert.throws(() => convert(broken.toString("base64")), { errorCode: "DOCX_NOT_DOCX", message: /w:document\/w:body/ });
});

test("a macro-enabled document and a template are accepted", () => {
  for (const kind of ["application/vnd.ms-word.document.macroEnabled.main+xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"]) {
    assert.equal(convert(docx({ body: text("ok"), documentContentType: kind }).toString("base64")), "ok");
  }
});

test("a package without root relationships falls back to word/document.xml", () => {
  const data = docx({ body: text("fallback"), extraFiles: { "_rels/.rels": relsXml([]) } });
  assert.equal(convert(data.toString("base64")), "fallback");
});

test("XML that is not well formed names the part", () => {
  const broken = docx({ body: "", extraFiles: { "word/document.xml": "<w:document><w:body>" } });
  assert.throws(() => convert(broken.toString("base64")), { errorCode: "DOCX_CORRUPT_XML", message: /word\/document\.xml/ });
});

test("a DOCTYPE in the document part is refused", () => {
  const evil = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>`;
  assert.throws(() => convert(docx({ body: "", extraFiles: { "word/document.xml": evil } }).toString("base64")), { errorCode: "DOCX_CORRUPT_XML", message: /DOCTYPE/ });
});

test("a relationship target that climbs out of the package cannot read other parts", () => {
  const data = docx({
    body: text("x"),
    extraRels: ['<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../../../../etc/passwd"/>'],
  });
  assert.equal(convert(data.toString("base64")), "x");
});
