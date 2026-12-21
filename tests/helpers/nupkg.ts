import { crc32 } from "node:zlib";
import {
  type ExecResult,
  type Run,
  run as realRun,
} from "../../scripts/exec.ts";

const DOS_TIME = 0;
const DOS_DATE = (2026 - 1980) * 512 + 1 * 32 + 1;

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}

function unicodePathField(name: string, unicodeName: string): Buffer {
  const text = Buffer.from(unicodeName);
  return Buffer.concat([
    u16(0x7075),
    u16(5 + text.length),
    Buffer.from([1]),
    u32(crc32(Buffer.from(name))),
    text,
  ]);
}

export function zipOf(
  entries: Record<string, string | Uint8Array>,
  unicodePaths: Record<string, string> = {},
): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const unicodeName = Object.hasOwn(unicodePaths, name)
      ? unicodePaths[name]
      : undefined;
    const extra =
      unicodeName === undefined
        ? Buffer.alloc(0)
        : unicodePathField(name, unicodeName);
    // Info-ZIP unzip ignores the unicode path field when the UTF-8 name flag is set.
    const flags = unicodeName === undefined ? 0x0800 : 0;
    const crc = crc32(data);
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(flags),
      u16(0),
      u16(DOS_TIME),
      u16(DOS_DATE),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(extra.length),
      nameBytes,
      extra,
      data,
    ]);
    central.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(0),
        u16(DOS_TIME),
        u16(DOS_DATE),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(nameBytes.length),
        u16(extra.length),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes,
        extra,
      ]),
    );
    parts.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  return Buffer.concat([
    ...parts,
    directory,
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(central.length),
    u16(central.length),
    u32(directory.length),
    u32(offset),
    u16(0),
  ]);
}

export const nupkgEntries = (
  manifest: unknown,
  name = "content/uipath-extensions.json",
): Record<string, string> => ({
  "[Content_Types].xml": "<Types/>",
  "package.json": '{"name":"uipath-extensions.acme.data-cleanup"}',
  [name]: typeof manifest === "string" ? manifest : JSON.stringify(manifest),
});

export const NODE_MANIFEST = {
  nodeType: "uipath-extensions.function.acme.data-cleanup",
  version: "0.1.0",
  license: "MIT",
  maestro: { min: "2026.10" },
  display: {
    label: "Data Cleanup",
    description: "Trim and normalize one record.",
    icon: "assets/icon.png",
    iconBackground: "#E8F1FF",
    iconBackgroundDark: "#0B2A4A",
    iconColor: "#0B5CAD",
  },
  tags: ["text", "cleanup"],
  operations: [{ name: "run", description: "Trim and normalize one record." }],
  egress: [],
};

export const NODE_DISPLAY = {
  label: "Data Cleanup",
  description: "Trim and normalize one record.",
  tags: ["text", "cleanup"],
  iconBackground: "#E8F1FF",
  iconBackgroundDark: "#0B2A4A",
  iconColor: "#0B5CAD",
};

export const dispatchingRun =
  (git: ExecResult = { code: 0, stdout: "", stderr: "" }): Run =>
  async (command, args, options) =>
    command === "unzip" ? realRun(command, args, options) : git;
