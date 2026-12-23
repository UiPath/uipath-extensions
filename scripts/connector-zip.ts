import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { CONNECTOR_DIR, CONNECTOR_KEY } from "./pack-node.ts";
import { SOURCE_LIMITS } from "./patterns.ts";
import { UIPATH_PUBLISHER } from "./validate-registration.ts";

export { CONNECTOR_KEY };

const TOP = /^periodic-([^/]+)\//;
const MAX_FILE_BYTES = SOURCE_LIMITS.fileBytes;
const ELEMENT = `${CONNECTOR_DIR}/element.json`;

const END_SIGNATURE = 0x06054b50;
const END_BYTES = 22;
const LOCATOR_SIGNATURE = 0x07064b50;
const LOCATOR_BYTES = 20;
const ENTRY_SIGNATURE = 0x02014b50;
const ENTRY_BYTES = 46;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_BYTES = 30;
const STORED = 0;
const DEFLATED = 8;

const KEY_PART = /^[a-z0-9]+$/;

// "uipath/websearch" -> "custom-community-websearch"
// "acme/websearch" -> "custom-community-websearch_acme"
export const connectorKeyFor = (node: string): string => {
  const parts = node.split("/");
  const [publisher, name] = parts;
  if (
    parts.length !== 2 ||
    !publisher ||
    !name ||
    !KEY_PART.test(publisher) ||
    !KEY_PART.test(name)
  ) {
    throw new Error(
      `the connector id ${JSON.stringify(node.slice(0, 80))} must be <publisher>/<name>, each part lowercase letters and digits only`,
    );
  }
  return publisher === UIPATH_PUBLISHER
    ? `custom-community-${name}`
    : `custom-community-${name}_${publisher}`;
};

export interface ConnectorZip {
  key: string;
  files: ReadonlyMap<string, Uint8Array>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface ZipEntry {
  name: string;
  method: number;
  size: number;
  packed: Buffer;
}

// Reads the central directory, as unzipSync does. The local headers can name other entries and sizes.
// Refuses what zipSync does not write for a connector: a zip comment, several disks, zip64, and bytes after the directory.
function* zipEntries(zip: Buffer): Generator<ZipEntry> {
  const malformed = () => new Error("the connector zip is malformed");
  const end = zip.length - END_BYTES;
  if (end < 0 || zip.readUInt32LE(end) !== END_SIGNATURE) throw malformed();
  const count = zip.readUInt16LE(end + 10);
  if (
    zip.readUInt32LE(end + 4) !== 0 ||
    zip.readUInt16LE(end + 8) !== count ||
    zip.readUInt16LE(end + 20) !== 0
  ) {
    throw malformed();
  }
  // An entry comment can hold this locator, and unzipSync then follows it to another directory.
  if (
    end >= LOCATOR_BYTES &&
    zip.readUInt32LE(end - LOCATOR_BYTES) === LOCATOR_SIGNATURE
  ) {
    throw malformed();
  }
  let at = zip.readUInt32LE(end + 16);
  // Some readers find the directory by its size, not its offset.
  if (at + zip.readUInt32LE(end + 12) !== end) throw malformed();
  for (let i = 0; i < count; i++) {
    if (at + ENTRY_BYTES > end || zip.readUInt32LE(at) !== ENTRY_SIGNATURE) {
      throw malformed();
    }
    const nameEnd = at + ENTRY_BYTES + zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    if (
      local + LOCAL_BYTES > end ||
      zip.readUInt32LE(local) !== LOCAL_SIGNATURE
    ) {
      throw malformed();
    }
    const start =
      local +
      LOCAL_BYTES +
      zip.readUInt16LE(local + 26) +
      zip.readUInt16LE(local + 28);
    const stop = start + zip.readUInt32LE(at + 20);
    if (stop > end) throw malformed();
    yield {
      // Every name that matters is ASCII, and latin1 never turns other bytes into ASCII.
      name: zip.toString("latin1", at + ENTRY_BYTES, nameEnd),
      method: zip.readUInt16LE(at + 10),
      size: zip.readUInt32LE(at + 24),
      packed: zip.subarray(start, stop),
    };
    at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (at !== end) throw malformed();
}

function readEntry(path: string, { method, size, packed }: ZipEntry): Buffer {
  const tooLarge = () =>
    new Error(
      `${path} in the connector zip is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MiB`,
    );
  if (size > MAX_FILE_BYTES) throw tooLarge();
  if (method !== STORED && method !== DEFLATED) {
    throw new Error(
      `${path} in the connector zip uses the unknown compression method ${method}`,
    );
  }
  let content = packed;
  if (method === DEFLATED) {
    try {
      content = inflateRawSync(packed, { maxOutputLength: MAX_FILE_BYTES });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
        throw tooLarge();
      }
      throw new Error(`${path} in the connector zip does not inflate`, {
        cause: error,
      });
    }
  }
  // Some readers cut the content at the declared size, so a wrong size means they read other bytes.
  if (content.length !== size) {
    throw new Error(
      `${path} in the connector zip declares ${size} bytes but holds ${content.length}`,
    );
  }
  return content;
}

export function readConnectorZip(
  bytes: Uint8Array,
  wanted: readonly string[] = [],
): ConnectorZip {
  const tops = new Set<string>();
  const files = new Map<string, Uint8Array>();
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const entry of zipEntries(zip)) {
    const top = TOP.exec(entry.name);
    tops.add(top?.[1] ?? "");
    const path = top ? entry.name.slice(top[0].length) : "";
    if (path !== ELEMENT && !wanted.includes(path)) continue;
    if (tops.size === 1 && files.has(path)) {
      throw new Error(`${path} is in the connector zip more than once`);
    }
    files.set(path, readEntry(path, entry));
  }
  const [key] = tops;
  if (tops.size !== 1 || !key || !CONNECTOR_KEY.test(key)) {
    throw new Error(
      "the connector zip must hold one top folder periodic-<custom key>/",
    );
  }
  const element = files.get(ELEMENT);
  let parsed: unknown;
  try {
    parsed = element && JSON.parse(new TextDecoder().decode(element));
  } catch {}
  if (!isRecord(parsed) || parsed.key !== key) {
    throw new Error(
      `${ELEMENT} in the connector zip does not name the key ${key}`,
    );
  }
  return { key, files };
}

export async function readFolderKey(dir: string): Promise<string | undefined> {
  try {
    const element: unknown = JSON.parse(
      await readFile(join(dir, ELEMENT), "utf8"),
    );
    return isRecord(element) && typeof element.key === "string"
      ? element.key
      : undefined;
  } catch {
    return undefined;
  }
}
