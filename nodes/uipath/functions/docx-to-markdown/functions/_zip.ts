import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { InflateError, inflateRaw } from "./_inflate.ts";

export const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
export const MAX_ENTRIES = 5_000;
export const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function broken(detail: string): FunctionError {
  return new FunctionError(`The file is not a readable DOCX archive: ${detail}.`, {
    errorCode: "DOCX_CORRUPT_ARCHIVE",
  });
}

export class ZipArchive {
  readonly entries: ReadonlyMap<string, ZipEntry>;
  private readonly data: Buffer;
  private inflated = 0;

  constructor(data: Buffer) {
    this.data = data;
    this.entries = this.readDirectory();
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  size(name: string): number {
    return this.entries.get(name)?.size ?? 0;
  }

  private findEnd(): number {
    const lowest = Math.max(0, this.data.length - EOCD_MIN - MAX_COMMENT);
    for (let i = this.data.length - EOCD_MIN; i >= lowest; i--) {
      if (this.data.readUInt32LE(i) !== EOCD_SIGNATURE) continue;
      const commentLength = this.data.readUInt16LE(i + 20);
      if (i + EOCD_MIN + commentLength === this.data.length) return i;
    }
    throw broken("no end-of-archive record, the file is truncated or is not a ZIP file");
  }

  private readDirectory(): Map<string, ZipEntry> {
    if (this.data.length < EOCD_MIN) throw broken("the file is too small");
    const end = this.findEnd();
    const disk = this.data.readUInt16LE(end + 4);
    const directoryDisk = this.data.readUInt16LE(end + 6);
    const count = this.data.readUInt16LE(end + 10);
    const directorySize = this.data.readUInt32LE(end + 12);
    const directoryOffset = this.data.readUInt32LE(end + 16);
    if (disk !== 0 || directoryDisk !== 0) throw broken("multi-part archives are not supported");
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new FunctionError("ZIP64 archives are not supported. A DOCX file this large is over the 25 MiB limit.", {
        errorCode: "DOCX_TOO_LARGE",
      });
    }
    if (count > MAX_ENTRIES) {
      throw new FunctionError(`The archive has ${count} entries. The limit is ${MAX_ENTRIES}.`, {
        errorCode: "DOCX_TOO_LARGE",
      });
    }
    if (directoryOffset + directorySize > end) throw broken("the central directory is out of range");

    const entries = new Map<string, ZipEntry>();
    let at = directoryOffset;
    for (let i = 0; i < count; i++) {
      if (at + 46 > end || this.data.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
        throw broken(`central directory entry ${i + 1} is damaged`);
      }
      const flags = this.data.readUInt16LE(at + 8);
      const method = this.data.readUInt16LE(at + 10);
      const crc = this.data.readUInt32LE(at + 16);
      const compressedSize = this.data.readUInt32LE(at + 20);
      const size = this.data.readUInt32LE(at + 24);
      const nameLength = this.data.readUInt16LE(at + 28);
      const extraLength = this.data.readUInt16LE(at + 30);
      const commentLength = this.data.readUInt16LE(at + 32);
      const localOffset = this.data.readUInt32LE(at + 42);
      const next = at + 46 + nameLength + extraLength + commentLength;
      if (next > end) throw broken(`central directory entry ${i + 1} runs past the directory`);
      if (flags & 1) {
        throw new FunctionError(
          "The DOCX file is password protected or encrypted. Remove the password and try again.",
          { errorCode: "DOCX_ENCRYPTED" },
        );
      }
      const name = this.data.toString("utf8", at + 46, at + 46 + nameLength);
      if (entries.has(name)) throw broken(`the entry "${name.slice(0, 80)}" appears twice`);
      if (!name.endsWith("/")) entries.set(name, { name, method, crc, compressedSize, size, localOffset });
      at = next;
    }
    return entries;
  }

  read(name: string): Buffer {
    const entry = this.entries.get(name);
    if (!entry) throw broken(`the part "${name}" is missing`);
    if (entry.size > MAX_ENTRY_BYTES) {
      throw new FunctionError(`The part "${name}" would expand to ${entry.size} bytes. The limit is ${MAX_ENTRY_BYTES}.`, {
        errorCode: "DOCX_TOO_LARGE",
      });
    }
    if (this.inflated + entry.size > MAX_TOTAL_BYTES) {
      throw new FunctionError(`The DOCX expands to more than ${MAX_TOTAL_BYTES} bytes. Refusing to read it.`, {
        errorCode: "DOCX_TOO_LARGE",
      });
    }
    const local = entry.localOffset;
    if (local + 30 > this.data.length || this.data.readUInt32LE(local) !== LOCAL_SIGNATURE) {
      throw broken(`the header of "${name}" is damaged`);
    }
    const start = local + 30 + this.data.readUInt16LE(local + 26) + this.data.readUInt16LE(local + 28);
    const stop = start + entry.compressedSize;
    if (stop > this.data.length) throw broken(`the data of "${name}" runs past the end of the file`);
    const packed = this.data.subarray(start, stop);

    let content: Buffer;
    if (entry.method === 0) {
      content = Buffer.from(packed);
    } else if (entry.method === 8) {
      try {
        content = inflateRaw(packed, entry.size);
      } catch (error) {
        if (error instanceof InflateError && error.overflow) {
          throw broken(`"${name}" expands past its declared size, which looks like a zip bomb`);
        }
        throw broken(`"${name}" cannot be decompressed${error instanceof InflateError ? ` (${error.message})` : ""}`);
      }
    } else {
      throw broken(`"${name}" uses compression method ${entry.method}, which is not supported`);
    }
    if (content.length !== entry.size) throw broken(`"${name}" has the wrong size after decompression`);
    if (crc32(content) !== entry.crc) throw broken(`"${name}" fails its checksum`);
    this.inflated += content.length;
    return content;
  }

  readText(name: string): string {
    const bytes = this.read(name);
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return Buffer.from(bytes.subarray(2, 2 + (bytes.length - 2 - ((bytes.length - 2) % 2)))).swap16().toString("utf16le");
    }
    const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    return bytes.toString("utf8", hasBom ? 3 : 0);
  }
}
