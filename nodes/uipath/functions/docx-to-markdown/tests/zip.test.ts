import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, MAX_ENTRIES, ZipArchive } from "../functions/_zip.ts";
import { zip } from "./docxBuilder.ts";

const open = (data: Buffer): ZipArchive => new ZipArchive(data);

test("reads stored and deflated entries and skips folder entries", () => {
  for (const method of ["store", "deflate"] as const) {
    const archive = open(zip({ "a.txt": "hello", "dir/b.bin": Buffer.from([1, 2, 3]) }, { method }));
    assert.deepEqual(archive.names().sort(), ["a.txt", "dir/b.bin"]);
    assert.equal(archive.readText("a.txt"), "hello");
    assert.deepEqual([...archive.read("dir/b.bin")], [1, 2, 3]);
    assert.equal(archive.size("a.txt"), 5);
    assert.equal(archive.has("nope"), false);
  }
});

test("a UTF-8 byte order mark is removed from text", () => {
  assert.equal(open(zip({ "a.xml": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("x")]) })).readText("a.xml"), "x");
});

test("an archive comment that contains an end-of-archive signature is read correctly", () => {
  const bytes = Buffer.alloc(22);
  bytes.writeUInt32LE(0x06054b50, 0);
  bytes.writeUInt16LE(5, 20);
  const fake = bytes.toString("latin1");
  const archive = open(zip({ "a.txt": "ok" }, { comment: fake }));
  assert.equal(archive.readText("a.txt"), "ok");
});

test("a missing part is reported by name", () => {
  assert.throws(() => open(zip({ "a.txt": "x" })).read("b.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /"b.txt" is missing/ });
});

test("input that is not a ZIP, a tiny input and a truncated archive are corrupt", () => {
  assert.throws(() => open(Buffer.from("PK not really a zip file at all, just text")), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
  assert.throws(() => open(Buffer.from("PK")), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
  const whole = zip({ "a.txt": "some text to compress ".repeat(50) });
  assert.throws(() => open(whole.subarray(0, whole.length - 10)), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
});

test("a damaged central directory is corrupt", () => {
  const data = zip({ "a.txt": "x" });
  const end = data.length - 22;
  const directoryOffset = data.readUInt32LE(end + 16);
  data.writeUInt32LE(0, directoryOffset);
  assert.throws(() => open(data), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /entry 1 is damaged/ });
});

test("a central directory offset past the end is corrupt", () => {
  const data = zip({ "a.txt": "x" });
  data.writeUInt32LE(data.length, data.length - 22 + 16);
  assert.throws(() => open(data), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
});

test("a damaged local header is corrupt", () => {
  const data = zip({ "a.txt": "x" });
  data.writeUInt32LE(0, 0);
  assert.throws(() => open(data).read("a.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /header of "a.txt" is damaged/ });
});

test("entry data that runs past the end of the file is corrupt", () => {
  const data = zip({ "a.txt": "x" }, { method: "store" });
  const end = data.length - 22;
  const central = data.readUInt32LE(end + 16);
  data.writeUInt32LE(0x7fffffff, central + 20);
  assert.throws(() => open(data).read("a.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
});

test("a checksum mismatch is reported", () => {
  const data = zip({ "a.txt": "abc" }, { method: "store" });
  const end = data.length - 22;
  const central = data.readUInt32LE(end + 16);
  data.writeUInt32LE(0, central + 16);
  assert.throws(() => open(data).read("a.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /checksum/ });
});

test("a declared size that is smaller than the real size is refused as a zip bomb", () => {
  const payload = Buffer.alloc(5 * 1024 * 1024, 0x41);
  const data = zip({ "bomb.xml": payload });
  const end = data.length - 22;
  const central = data.readUInt32LE(end + 16);
  data.writeUInt32LE(100, central + 24);
  assert.throws(() => open(data).read("bomb.xml"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /zip bomb/ });
});

test("a declared size that is larger than the real size is refused", () => {
  const data = zip({ "a.xml": "short" });
  const central = data.readUInt32LE(data.length - 22 + 16);
  data.writeUInt32LE(500, central + 24);
  assert.throws(() => open(data).read("a.xml"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /shorter than declared/ });
});

test("a declared size over the per-entry limit is refused before inflating", () => {
  const data = zip({ "big.xml": "x" });
  const central = data.readUInt32LE(data.length - 22 + 16);
  data.writeUInt32LE(65 * 1024 * 1024, central + 24);
  assert.throws(() => open(data).read("big.xml"), { errorCode: "DOCX_TOO_LARGE" });
});

test("the total expanded size is limited across entries", () => {
  const chunk = Buffer.alloc(30 * 1024 * 1024, 0x61);
  const archive = open(zip({ a: chunk, b: chunk, c: chunk, d: chunk, e: chunk }));
  archive.read("a");
  archive.read("b");
  archive.read("c");
  archive.read("d");
  assert.throws(() => archive.read("e"), { errorCode: "DOCX_TOO_LARGE" });
});

test("a high compression ratio alone is fine when the sizes agree", () => {
  const archive = open(zip({ "zeros.xml": Buffer.alloc(8 * 1024 * 1024) }));
  assert.equal(archive.read("zeros.xml").length, 8 * 1024 * 1024);
});

test("an unsupported compression method is reported", () => {
  const data = zip({ "a.txt": "x" });
  const central = data.readUInt32LE(data.length - 22 + 16);
  data.writeUInt16LE(12, central + 10);
  assert.throws(() => open(data).read("a.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /method 12/ });
});

test("invalid deflate data is reported", () => {
  const data = zip({ "a.txt": "hello hello hello hello" });
  data[30 + "a.txt".length] = 0xff;
  data[31 + "a.txt".length] = 0xff;
  assert.throws(() => open(data).read("a.txt"), { errorCode: "DOCX_CORRUPT_ARCHIVE" });
});

test("an encrypted entry is reported as a password problem", () => {
  const data = zip({ "a.txt": "x" });
  const central = data.readUInt32LE(data.length - 22 + 16);
  data.writeUInt16LE(data.readUInt16LE(central + 8) | 1, central + 8);
  assert.throws(() => open(data), { errorCode: "DOCX_ENCRYPTED" });
});

test("a duplicate entry name is refused", () => {
  const first = zip({ "a.txt": "x" });
  const end = first.length - 22;
  const central = first.subarray(first.readUInt32LE(end + 16), end);
  const doubled = Buffer.concat([first.subarray(0, end), central]);
  const tail = Buffer.from(first.subarray(end));
  tail.writeUInt16LE(2, 8);
  tail.writeUInt16LE(2, 10);
  tail.writeUInt32LE(central.length * 2, 12);
  const archive = Buffer.concat([doubled, tail]);
  assert.throws(() => open(archive), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /appears twice/ });
});

test("more entries than the limit and ZIP64 markers are refused", () => {
  const data = zip({ "a.txt": "x" });
  const end = data.length - 22;
  const tooMany = Buffer.from(data);
  tooMany.writeUInt16LE(MAX_ENTRIES + 1, end + 10);
  assert.throws(() => open(tooMany), { errorCode: "DOCX_TOO_LARGE" });
  const sixtyFour = Buffer.from(data);
  sixtyFour.writeUInt16LE(0xffff, end + 10);
  assert.throws(() => open(sixtyFour), { errorCode: "DOCX_TOO_LARGE", message: /ZIP64/ });
});

test("a multi-part archive is refused", () => {
  const data = zip({ "a.txt": "x" });
  data.writeUInt16LE(1, data.length - 22 + 4);
  assert.throws(() => open(data), { errorCode: "DOCX_CORRUPT_ARCHIVE", message: /multi-part/ });
});

test("crc32 matches the known check value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  assert.equal(open(zip({ "empty.txt": "" })).read("empty.txt").length, 0);
});
