import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_OUTPUT_CHARS = 1_000_000;
export const MAX_TEXT_CHARS = 1_000_000;
export const MAX_CHUNK_CHARS = 100_000;
// Every pass scans a window of up to maxChars characters, whether or not it yields a chunk. A
// text that fits the output cap scans at most about twice its length, so this bounds the work
// of a whitespace-only text with a large overlap, which yields no chunks and so never reaches
// the output cap.
export const MAX_SCAN_CHARS = 4 * MAX_OUTPUT_CHARS;

const BREAKS = ["\n\n", "\n", ". ", " "];

function splitsSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

export function chunkText(text: string, maxChars: number, overlap: number): string[] {
  if (overlap >= maxChars) {
    throw new FunctionError(`overlap (${overlap}) must be smaller than maxChars (${maxChars}).`, {
      errorCode: "OVERLAP_TOO_LARGE",
    });
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw new FunctionError(`The text has ${text.length} characters. The limit is ${MAX_TEXT_CHARS}. Split the text first.`, {
      errorCode: "INPUT_TOO_LARGE",
    });
  }
  const chunks: string[] = [];
  let outputChars = 0;
  let scannedChars = 0;
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    scannedChars += end - start;
    if (scannedChars > MAX_SCAN_CHARS) {
      throw new FunctionError(
        `Splitting this text would scan more than ${MAX_SCAN_CHARS} characters. Use a smaller overlap or split the text first.`,
        { errorCode: "INPUT_TOO_LARGE" },
      );
    }
    if (end < text.length) {
      const span = text.slice(start, end);
      for (const sep of BREAKS) {
        const at = span.lastIndexOf(sep);
        if (at > maxChars / 2) {
          end = start + at + sep.length;
          break;
        }
      }
      if (splitsSurrogatePair(text, end)) end -= 1;
    }
    const piece = text.slice(start, end).trim();
    if (piece !== "") {
      outputChars += piece.length;
      if (outputChars > MAX_OUTPUT_CHARS) {
        throw new FunctionError(
          `The chunks would hold more than ${MAX_OUTPUT_CHARS} characters (${outputChars} so far). Split the text first or use a smaller overlap.`,
          { errorCode: "OUTPUT_TOO_LARGE" },
        );
      }
      chunks.push(piece);
    }
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
    if (splitsSurrogatePair(text, start)) start += 1;
  }
  return chunks;
}

export default defineFunction({
  name: "text-chunk",
  description: "Splits text into chunks of at most a given number of characters.",
  input: {
    type: "object",
    properties: {
      text: { type: "string", maxLength: MAX_TEXT_CHARS, description: "The text to split, up to 1000000 characters." },
      maxChars: {
        type: "integer",
        minimum: 50,
        maximum: MAX_CHUNK_CHARS,
        default: 1000,
        description: "Longest chunk to return, in characters, from 50 to 100000. The default is 1000.",
      },
      overlap: {
        type: "integer",
        minimum: 0,
        maximum: MAX_CHUNK_CHARS - 1,
        default: 0,
        description:
          "Characters that each chunk repeats from the end of the one before. The repeat can be shorter because whitespace at the split is trimmed. It must be smaller than maxChars, or the call fails. The default is 0.",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      chunks: {
        type: "array",
        description:
          "The chunks in reading order. Empty when the text has only whitespace. The chunks hold at most 1000000 characters in total, or the call fails.",
        items: { type: "string", description: "One chunk of the text." },
      },
      count: { type: "integer", description: "Number of chunks." },
    },
    required: ["chunks", "count"],
    additionalProperties: false,
  },
  handler: (input) => {
    const maxChars = input.maxChars ?? 1000;
    const chunks = chunkText(input.text, maxChars, input.overlap ?? 0);
    return { chunks, count: chunks.length };
  },
});
