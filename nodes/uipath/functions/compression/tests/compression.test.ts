import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import compression from "../functions/compression.ts";

type Input = Parameters<typeof compression.handler>[0];
type Output = { contentBase64: string; size: number; files: { name: string; contentBase64: string; size: number }[] };
const ctx = {} as Parameters<typeof compression.handler>[1];
const run = (input: Input) => compression.handler(input, ctx) as Promise<Output>;
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64");

const fixtures = join(import.meta.dirname, "..", "fixtures");

describe("fixtures", () => {
  for (const file of readdirSync(fixtures).filter((name) => !name.endsWith(".fault.json"))) {
    const fixture = JSON.parse(readFileSync(join(fixtures, file), "utf8"));
    it(file, async () => {
      assert.deepEqual(await run(fixture.input), { ...fixture.output, operation: fixture.input.operation });
    });
  }
});

describe("gzip", () => {
  it("round trips through gunzip", async () => {
    const text = "repeat ".repeat(1000);
    const packed = await run({ operation: "gzip", contentBase64: b64(text) });
    assert.ok(packed.size < text.length);
    const unpacked = await run({ operation: "gunzip", contentBase64: packed.contentBase64 });
    assert.equal(Buffer.from(unpacked.contentBase64, "base64").toString(), text);
  });

  it("compresses empty data", async () => {
    const packed = await run({ operation: "gzip", contentBase64: "" });
    assert.equal((await run({ operation: "gunzip", contentBase64: packed.contentBase64 })).size, 0);
  });

  it("stops a gzip bomb at the output limit", async () => {
    const zeros = new Blob([Buffer.alloc(60 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream("gzip"));
    const bomb = Buffer.from(await new Response(zeros).arrayBuffer());
    assert.ok(bomb.length < 1024 * 1024);
    await assert.rejects(run({ operation: "gunzip", contentBase64: bomb.toString("base64") }), /The result is larger than/);
  });

  it("rejects data that is not gzip", async () => {
    await assert.rejects(run({ operation: "gunzip", contentBase64: b64("plain text") }), /not valid gzip data/);
  });
});

describe("zip", () => {
  const files = [
    { name: "a.txt", contentBase64: b64("alpha ".repeat(200)) },
    { name: "dir/b.bin", contentBase64: Buffer.from([0, 1, 2, 255]).toString("base64") },
    { name: "empty.txt", contentBase64: "" },
  ];

  it("round trips through unzip", async () => {
    const archive = await run({ operation: "zip", files });
    const { files: out } = await run({ operation: "unzip", contentBase64: archive.contentBase64 });
    assert.deepEqual(
      out.map(({ name, contentBase64 }) => ({ name, contentBase64 })),
      files,
    );
  });

  it("writes an archive that the system unzip accepts", async (t) => {
    const archive = await run({ operation: "zip", files });
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    writeFileSync(join(dir, "out.zip"), Buffer.from(archive.contentBase64, "base64"));
    try {
      execFileSync("unzip", ["-tq", join(dir, "out.zip")]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return t.skip("unzip is not installed");
      throw error;
    }
  });

  it("rejects unsafe or duplicate names", async () => {
    for (const name of ["/abs.txt", "../up.txt", "a/../b", "C:/x", "a\\b", "dup", ""]) {
      const list = name === "dup" ? [{ name, contentBase64: "" }, { name, contentBase64: "" }] : [{ name, contentBase64: "" }];
      await assert.rejects(run({ operation: "zip", files: list }), /File name/);
    }
  });

  it("rejects files over the total input limit", async () => {
    const chunk = Buffer.alloc(9 * 1024 * 1024).toString("base64");
    const list = ["a", "b", "c"].map((name) => ({ name, contentBase64: chunk }));
    await assert.rejects(run({ operation: "zip", files: list }), /files are larger than 26214400 bytes in total\./);
  });

  it("requires at least one file", async () => {
    await assert.rejects(run({ operation: "zip", files: [] }), /files must hold at least one file for zip\./);
    await assert.rejects(run({ operation: "zip" }), /files is required for zip\./);
  });
});

describe("unzip", () => {
  const archiveOf = async () =>
    Buffer.from((await run({ operation: "zip", files: [{ name: "a.txt", contentBase64: b64("alpha ".repeat(200)) }] })).contentBase64, "base64");

  it("rejects data that is not a zip archive", async () => {
    await assert.rejects(run({ operation: "unzip", contentBase64: b64("not a zip") }), /not a zip archive/);
  });

  it("rejects an encrypted entry", async () => {
    const archive = await archiveOf();
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt16LE(archive.readUInt16LE(central + 8) | 1, central + 8);
    await assert.rejects(run({ operation: "unzip", contentBase64: archive.toString("base64") }), /encrypted/);
  });

  it("rejects an entry that is larger than its header says", async () => {
    const archive = await archiveOf();
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(10, central + 24);
    await assert.rejects(run({ operation: "unzip", contentBase64: archive.toString("base64") }), /larger than the archive says/);
  });

  it("rejects an archive whose entry count leaves part of the directory unread", async () => {
    const twoFiles = [
      { name: "a.txt", contentBase64: b64("alpha") },
      { name: "b.txt", contentBase64: b64("beta") },
    ];
    const archive = Buffer.from((await run({ operation: "zip", files: twoFiles })).contentBase64, "base64");
    const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    archive.writeUInt16LE(1, end + 8);
    archive.writeUInt16LE(1, end + 10);
    await assert.rejects(run({ operation: "unzip", contentBase64: archive.toString("base64") }), /The zip archive is damaged\./);
  });

  it("decodes a name as UTF-8 only when the archive flags it", async () => {
    const archive = await archiveOf();
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt16LE(archive.readUInt16LE(central + 8) & ~0x0800, central + 8);
    const named = Buffer.from((await run({ operation: "zip", files: [{ name: "é.txt", contentBase64: "" }] })).contentBase64, "base64");
    assert.equal((await run({ operation: "unzip", contentBase64: named.toString("base64") })).files[0].name, "é.txt");
    assert.equal((await run({ operation: "unzip", contentBase64: archive.toString("base64") })).files[0].name, "a.txt");
  });

  it("rejects a CRC-32 mismatch", async () => {
    const archive = await archiveOf();
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(archive.readUInt32LE(central + 16) ^ 1, central + 16);
    await assert.rejects(run({ operation: "unzip", contentBase64: archive.toString("base64") }), /CRC-32/);
  });
});

describe("base64", () => {
  it("accepts line breaks and rejects malformed input", async () => {
    const wrapped = b64("hello world, wrapped").replace(/(.{8})/g, "$1\n");
    assert.equal((await run({ operation: "gzip", contentBase64: wrapped })).size > 0, true);
    for (const bad of ["A", "=", "QUJD=", "@@@@"]) {
      await assert.rejects(run({ operation: "gzip", contentBase64: bad }), /contentBase64 is not valid base64\./);
    }
  });

  it("requires contentBase64", async () => {
    await assert.rejects(run({ operation: "gunzip" }), /contentBase64 is required for gunzip\./);
  });
});

it("reopens the Node's gzip output at the uncompressed size limit", async () => {
  const bytes = randomBytes(25 * 1024 * 1024);
  const packed = await run({ operation: "gzip", contentBase64: b64(bytes) });
  assert.ok(packed.size > bytes.length);
  const unpacked = await run({ operation: "gunzip", contentBase64: packed.contentBase64 });
  assert.equal(unpacked.contentBase64, b64(bytes));
});
