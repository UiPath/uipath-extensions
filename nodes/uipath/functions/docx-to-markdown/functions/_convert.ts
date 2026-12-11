import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { inlineText, type Block, type Note } from "./_model.ts";
import { parseDocx } from "./_parse.ts";
import { MAX_INLINE_IMAGE_CHARS, MAX_OUTPUT_CHARS, renderMarkdown, renderText, type ImageMode } from "./_render.ts";
import { MAX_ARCHIVE_BYTES } from "./_zip.ts";

export interface ImageInfo {
  path: string;
  contentType: string;
  bytes: number;
  altText: string;
  linked: boolean;
}

export interface ConversionResult {
  body: string;
  title: string;
  wordCount: number;
  footnoteCount: number;
  tableCount: number;
  images: ImageInfo[];
  warnings: string[];
}

const MAX_BASE64_CHARS = Math.ceil(MAX_ARCHIVE_BYTES / 3) * 4;

function startsWith(data: Buffer, bytes: number[]): boolean {
  return bytes.every((byte, i) => data[i] === byte);
}

export function decodeInput(value: unknown): Buffer {
  if (typeof value !== "string") {
    throw new FunctionError("contentBase64 must be a string with the Base64 content of a .docx file.", {
      errorCode: "DOCX_INPUT_INVALID",
    });
  }
  if (value.length > MAX_BASE64_CHARS * 1.05 + 1024) {
    throw new FunctionError(`The file is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MiB.`, { errorCode: "DOCX_TOO_LARGE" });
  }
  const compact = value
    .replace(/^\s*data:[^,]*;base64,/i, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (compact === "") {
    throw new FunctionError("contentBase64 is empty.", { errorCode: "DOCX_INPUT_INVALID" });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    throw new FunctionError("contentBase64 is not valid Base64. Pass the file bytes as a Base64 string, with or without a data: prefix.", {
      errorCode: "DOCX_INPUT_INVALID",
    });
  }
  const data = Buffer.from(compact, "base64");
  if (data.length > MAX_ARCHIVE_BYTES) {
    throw new FunctionError(`The file is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MiB.`, { errorCode: "DOCX_TOO_LARGE" });
  }
  if (startsWith(data, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new FunctionError(
      "The file is an old binary Word file (.doc) or a password-protected DOCX. Save it as an unprotected .docx and try again.",
      { errorCode: "DOCX_LEGACY_OR_ENCRYPTED" },
    );
  }
  if (startsWith(data, [0x25, 0x50, 0x44, 0x46])) {
    throw new FunctionError("The file is a PDF, not a DOCX.", { errorCode: "DOCX_NOT_DOCX" });
  }
  if (!startsWith(data, [0x50, 0x4b])) {
    throw new FunctionError("The file is not a DOCX. A DOCX is a ZIP archive and starts with the bytes PK.", {
      errorCode: "DOCX_NOT_DOCX",
    });
  }
  return data;
}

function blockText(block: Block): string {
  if (block.t === "code") return block.text;
  if (block.t === "table") return block.rows.flat().map((cell) => cell.map((paragraph) => inlineText(paragraph)).join(" ")).join(" ");
  return inlineText(block.inlines);
}

function countWords(blocks: Block[], notes: Note[]): number {
  const all = [...blocks, ...notes.flatMap((note) => note.blocks)];
  let count = 0;
  for (const block of all) {
    for (const word of blockText(block).split(/\s+/)) if (/[\p{L}\p{N}]/u.test(word)) count++;
  }
  return count;
}

export function convertDocx(contentBase64: unknown, format: "markdown" | "text", images: ImageMode = "reference"): ConversionResult {
  const model = parseDocx(decodeInput(contentBase64));
  const warnings = [...model.warnings];
  const body =
    format === "text"
      ? renderText(model.blocks, model.notes)
      : renderMarkdown(model.blocks, model.notes, {
          images: model.images,
          mode: images,
          warn: (message) => {
            if (warnings.length < 50 && !warnings.includes(message)) warnings.push(message);
          },
          inlineLeft: MAX_INLINE_IMAGE_CHARS,
          outputLeft: MAX_OUTPUT_CHARS,
        });
  if (body.trim() === "" && model.images.length === 0) warnings.push("The document has no text.");
  return {
    body,
    title: model.title,
    wordCount: countWords(model.blocks, model.notes),
    footnoteCount: model.notes.length,
    tableCount: model.tableCount,
    images: model.images.map(({ path, contentType, bytes, altText, linked }) => ({ path, contentType, bytes, altText, linked })),
    warnings,
  };
}
