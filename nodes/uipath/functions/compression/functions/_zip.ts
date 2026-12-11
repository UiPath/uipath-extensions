import { type Bytes, concat, MAX_OUTPUT_BYTES, tooLarge, transform } from "./_bytes.ts";

export const MAX_ENTRIES = 1000;
export const MAX_NAME_BYTES = 1024;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const SIGNATURE = 0x05054b50;
const UTF8_FLAG = 0x0800;
const DOS_DATE = 0x0021;
const STORED = 0;
const DEFLATED = 8;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Bytes): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipFile {
  name: string;
  data: Bytes;
}

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder();
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

function decodeName(bytes: Bytes, flags: number): string {
  if (flags & UTF8_FLAG) return utf8Decoder.decode(bytes);
  return Array.from(bytes, (byte) => (byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80])).join("");
}

function header(size: number, fill: (view: DataView) => void): Bytes {
  const bytes = new Uint8Array(size);
  fill(new DataView(bytes.buffer));
  return bytes;
}

export function checkName(name: string, seen: Set<string>): Bytes {
  const bytes = utf8.encode(name);
  const parts = name.split("/");
  if (bytes.length === 0 || bytes.length > MAX_NAME_BYTES) {
    throw new Error(`File name "${name}" must be 1 to ${MAX_NAME_BYTES} bytes.`);
  }
  if (name.startsWith("/") || name.includes("\\") || name.includes("\0") || /^[A-Za-z]:/.test(name)) {
    throw new Error(`File name "${name}" must be a relative path that uses / between folders.`);
  }
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`File name "${name}" must not have empty, . or .. parts.`);
  }
  if (seen.has(name)) throw new Error(`File name "${name}" appears more than once.`);
  seen.add(name);
  return bytes;
}

export async function writeZip(files: ZipFile[]): Promise<Bytes> {
  const seen = new Set<string>();
  const locals: Bytes[] = [];
  const centrals: Bytes[] = [];
  let offset = 0;
  for (const file of files) {
    const name = checkName(file.name, seen);
    const crc = crc32(file.data);
    const deflated = await transform(
      file.data,
      new CompressionStream("deflate-raw"),
      MAX_OUTPUT_BYTES,
      tooLarge,
      `File "${file.name}" could not be compressed.`,
    );
    const method = deflated.length < file.data.length ? DEFLATED : STORED;
    const body = method === DEFLATED ? deflated : file.data;
    const local = header(30, (v) => {
      v.setUint32(0, LOCAL, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, UTF8_FLAG, true);
      v.setUint16(8, method, true);
      v.setUint16(12, DOS_DATE, true);
      v.setUint32(14, crc, true);
      v.setUint32(18, body.length, true);
      v.setUint32(22, file.data.length, true);
      v.setUint16(26, name.length, true);
    });
    const central = header(46, (v) => {
      v.setUint32(0, CENTRAL, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, 20, true);
      v.setUint16(8, UTF8_FLAG, true);
      v.setUint16(10, method, true);
      v.setUint16(14, DOS_DATE, true);
      v.setUint32(16, crc, true);
      v.setUint32(20, body.length, true);
      v.setUint32(24, file.data.length, true);
      v.setUint16(28, name.length, true);
      v.setUint32(42, offset, true);
    });
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
    if (offset > MAX_OUTPUT_BYTES) throw tooLarge();
  }
  const directory = concat(centrals);
  const end = header(22, (v) => {
    v.setUint32(0, END, true);
    v.setUint16(8, files.length, true);
    v.setUint16(10, files.length, true);
    v.setUint32(12, directory.length, true);
    v.setUint32(16, offset, true);
  });
  return concat([...locals, directory, end]);
}

function findEnd(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= lowest; at--) {
    if (view.getUint32(at, true) === END && at + 22 + view.getUint16(at + 20, true) === view.byteLength) return at;
  }
  throw new Error("contentBase64 is not a zip archive.");
}

export async function readZip(data: Bytes): Promise<ZipFile[]> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = findEnd(view);
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0) {
    throw new Error("Split zip archives are not supported.");
  }
  if (count === 0xffff || start === 0xffffffff || size === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported.");
  }
  if (count > MAX_ENTRIES) throw new Error(`The archive has more than ${MAX_ENTRIES} entries.`);
  if (start + size > end) throw new Error("The zip archive is damaged.");

  const directoryEnd = start + size;
  const files: ZipFile[] = [];
  let total = 0;
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directoryEnd || view.getUint32(at, true) !== CENTRAL) throw new Error("The zip archive is damaged.");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const unpacked = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > directoryEnd) throw new Error("The zip archive is damaged.");
    const name = decodeName(data.subarray(at + 46, at + 46 + nameLength), flags);
    at = next;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error(`File "${name}" is encrypted, and encrypted archives are not supported.`);
    if (packed === 0xffffffff || unpacked === 0xffffffff || local === 0xffffffff) {
      throw new Error("ZIP64 archives are not supported.");
    }
    total += unpacked;
    if (total > MAX_OUTPUT_BYTES) throw tooLarge();
    if (local + 30 > start || view.getUint32(local, true) !== LOCAL) throw new Error("The zip archive is damaged.");
    const body = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (body + packed > start) throw new Error("The zip archive is damaged.");
    const raw = data.subarray(body, body + packed);
    let content: Bytes;
    if (method === STORED) {
      content = raw;
    } else if (method === DEFLATED) {
      content = await transform(
        raw,
        new DecompressionStream("deflate-raw"),
        unpacked,
        () => new Error(`File "${name}" is larger than the archive says.`),
        `File "${name}" is not valid deflate data.`,
      );
    } else {
      throw new Error(`File "${name}" uses compression method ${method}, and only stored and deflate are supported.`);
    }
    if (content.length !== unpacked || crc32(content) !== crc) {
      throw new Error(`File "${name}" fails its size or CRC-32 check.`);
    }
    files.push({ name, data: content });
  }
  const signed =
    at + 6 <= directoryEnd && view.getUint32(at, true) === SIGNATURE && at + 6 + view.getUint16(at + 4, true) === directoryEnd;
  if (at !== directoryEnd && !signed) throw new Error("The zip archive is damaged.");
  return files;
}
