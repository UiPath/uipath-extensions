import { defineFunction, FunctionError, type JobContext } from "@uipath/coded-functions-js-sdk";
import { convertDocx, type ImageInfo } from "./_convert.ts";
import type { ImageMode } from "./_render.ts";
import { docxInput, docxOutput } from "./_schema.ts";

type Format = "markdown" | "text";

interface DocxToMarkdownInput {
  contentBase64: string;
  format?: Format | "";
  images?: ImageMode | "";
}

interface DocxToMarkdownOutput {
  content: string;
  format: Format;
  title: string;
  wordCount: number;
  footnoteCount: number;
  tableCount: number;
  images: ImageInfo[];
  warnings: string[];
}

const FORMATS: readonly string[] = ["markdown", "text"];
const IMAGE_MODES: readonly string[] = ["reference", "inline", "omit"];

export function main(input: DocxToMarkdownInput, _ctx?: JobContext): DocxToMarkdownOutput {
  const format = input.format || "markdown";
  const images = input.images || "reference";
  if (!FORMATS.includes(format)) {
    throw new FunctionError("format must be one of markdown, text", { errorCode: "DOCX_INPUT_INVALID" });
  }
  if (!IMAGE_MODES.includes(images)) {
    throw new FunctionError("images must be one of reference, inline, omit", { errorCode: "DOCX_INPUT_INVALID" });
  }
  const { body, ...rest } = convertDocx(input.contentBase64, format, images);
  return { content: body, format, ...rest };
}

export default defineFunction({
  name: "docxToMarkdown",
  description:
    "Converts a DOCX file to GitHub flavored Markdown or plain text. Keeps headings, lists, tables, bold, italic, strikethrough, links, images and footnotes in Markdown. Skips headers, footers, comments, hidden text and tracked deletions.",
  input: docxInput,
  output: docxOutput,
  handler: main,
});
