import { FunctionError } from "@uipath/coded-functions-js-sdk";
import type { Block, Cell, DocxImage, Format, Inline, Note } from "./_model.ts";

export type ImageMode = "reference" | "inline" | "omit";

export const MAX_INLINE_IMAGE_CHARS = 8 * 1024 * 1024;
export const MAX_OUTPUT_CHARS = 32 * 1024 * 1024;
const INLINE_IMAGE_TYPES = new Set([
  "image/png", "image/jpeg", "image/gif", "image/bmp", "image/tiff", "image/webp", "image/svg+xml",
]);

export interface RenderContext {
  images: DocxImage[];
  mode: ImageMode;
  warn: (message: string) => void;
  inlineLeft: number;
  outputLeft: number;
}

const HARD_BREAK = "\\\n";

function spend(ctx: RenderContext, chars: number): void {
  ctx.outputLeft -= chars;
  if (ctx.outputLeft < 0) {
    throw new FunctionError(`The converted text is larger than ${MAX_OUTPUT_CHARS} characters.`, { errorCode: "DOCX_TOO_LARGE" });
  }
}

function collapseNewlines(text: string): string {
  return text.replace(/\s+/g, (run) => (/[\r\n]/.test(run) ? " " : run));
}

function longestRun(runs: string[], floor: number): number {
  let longest = floor;
  for (const run of runs) if (run.length > longest) longest = run.length;
  return longest;
}

function escapeText(text: string, inTable: boolean): string {
  let out = collapseNewlines(
    text
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/\u00a0/g, " "),
  )
    .replace(/[\\`*[\]<~]/g, "\\$&")
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
    .replace(/&(?=#?[A-Za-z0-9]+;)/g, "\\&");
  if (inTable) out = out.replace(/\|/g, "\\|");
  return out;
}

function escapeTrailingHashes(text: string): string {
  let start = text.length;
  while (start > 0 && text[start - 1] === "#") start--;
  return start === text.length ? text : `${text.slice(0, start)}${"\\#".repeat(text.length - start)}`;
}

function escapeLineStarts(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
        .replace(/^(\s*)([-+])(?=\s|$)/, "$1\\$2")
        .replace(/^(\s*)(\d+)([.)])(?=\s|$)/, "$1$2\\$3")
        .replace(/^(\s*)>/, "$1\\>")
        .replace(/^(\s*)([-=])(?=[-=]*\s*$)/, "$1\\$2"),
    )
    .join("\n");
}

function codeSpan(raw: string): string {
  const runs = raw.match(/`+/g) ?? [];
  const fence = "`".repeat(longestRun(runs, 0) + 1);
  const pad = raw.startsWith("`") || raw.endsWith("`") ? " " : "";
  return `${fence}${pad}${raw}${pad}${fence}`;
}

function styled(text: string, fmt: Format, inTable: boolean): string {
  const core = text.trim();
  if (core === "") return escapeText(text, inTable);
  const lead = text.slice(0, text.length - text.trimStart().length);
  const trail = text.slice(lead.length + core.length);
  let body = fmt.code ? codeSpan(collapseNewlines(core)) : escapeText(core, inTable);
  if (fmt.code && inTable) body = body.replace(/\|/g, "\\|");
  const marks = (fmt.bold && fmt.italic ? "***" : fmt.bold ? "**" : fmt.italic ? "*" : "");
  if (marks) body = `${marks}${body}${marks}`;
  if (fmt.strike) body = `~~${body}~~`;
  if (fmt.sup) body = `<sup>${body}</sup>`;
  else if (fmt.sub) body = `<sub>${body}</sub>`;
  return `${escapeText(lead, inTable)}${body}${escapeText(trail, inTable)}`;
}

function destination(url: string): string {
  return url.replace(/[ ()<>\\\n\r|]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

function altText(alt: string): string {
  return alt.replace(/[\r\n]+/g, " ").replace(/[\\[\]|]/g, "\\$&").trim();
}

function renderImage(inline: Extract<Inline, { t: "image" }>, ctx: RenderContext): string {
  const image = ctx.images[inline.index];
  if (!image || ctx.mode === "omit") return "";
  const alt = altText(inline.alt);
  if (image.linked) return `![${alt}](${destination(image.path)})`;
  if (ctx.mode === "inline") {
    if (!INLINE_IMAGE_TYPES.has(image.contentType)) {
      ctx.warn(`The image ${image.path} has the type ${image.contentType}, which cannot be inlined, so it is referenced by path.`);
    } else if (Math.ceil(image.bytes / 3) * 4 + image.contentType.length + 13 > ctx.inlineLeft) {
      ctx.warn("Inline images passed the 8 MiB limit, so the remaining images are referenced by path.");
    } else {
      const uri = `data:${image.contentType};base64,${image.read().toString("base64")}`;
      ctx.inlineLeft -= uri.length;
      return `![${alt}](${uri})`;
    }
  }
  return `![${alt}](${destination(image.path)})`;
}

function escapeTrailingBang(parts: string[]): void {
  const last = parts.length - 1;
  if (last >= 0 && parts[last].endsWith("!")) parts[last] = `${parts[last].slice(0, -1)}\\!`;
}

function renderInlines(inlines: Inline[], ctx: RenderContext, lineBreak: string, inTable: boolean): string {
  const parts: string[] = [];
  const append = (piece: string): void => {
    if (piece !== "") parts.push(piece);
  };
  for (const inline of inlines) {
    switch (inline.t) {
      case "text": {
        const piece = styled(inline.text, inline.fmt, inTable);
        spend(ctx, piece.length);
        append(piece);
        break;
      }
      case "tab":
        spend(ctx, 1);
        append(" ");
        break;
      case "br":
        spend(ctx, lineBreak.length);
        append(lineBreak);
        break;
      case "image": {
        const piece = renderImage(inline, ctx);
        spend(ctx, piece.length);
        append(piece);
        break;
      }
      case "note": {
        const piece = `[^${inline.label}]`;
        spend(ctx, piece.length);
        escapeTrailingBang(parts);
        append(piece);
        break;
      }
      case "link": {
        const inner = renderInlines(inline.children, ctx, lineBreak, inTable);
        const core = inner.trim();
        if (core === "") {
          append(inner);
          break;
        }
        const lead = inner.slice(0, inner.length - inner.trimStart().length);
        const trail = inner.slice(lead.length + core.length);
        const href = destination(inline.href);
        spend(ctx, href.length + 4);
        if (lead === "") escapeTrailingBang(parts);
        append(`${lead}[${core}](${href})${trail}`);
        break;
      }
    }
  }
  return parts.join("");
}

function blankInline(inline: Inline): boolean {
  return inline.t === "br" || inline.t === "tab" || (inline.t === "text" && inline.text.trim() === "");
}

function withoutEdgeBreaks(inlines: Inline[]): Inline[] {
  let start = 0;
  let end = inlines.length;
  while (start < end && blankInline(inlines[start])) start++;
  while (end > start && blankInline(inlines[end - 1])) end--;
  return inlines.slice(start, end);
}

function paragraphMarkdown(inlines: Inline[], ctx: RenderContext, lineBreak: string): string {
  return renderInlines(withoutEdgeBreaks(inlines), ctx, lineBreak, false).trim();
}

function fenced(text: string): string {
  const runs = text.match(/`{3,}/g) ?? [];
  const fence = "`".repeat(longestRun(runs, 2) + 1);
  return `${fence}\n${text}\n${fence}`;
}

function cellMarkdown(cell: Cell, ctx: RenderContext): string {
  return cell
    .map((paragraph) => renderInlines(withoutEdgeBreaks(paragraph), ctx, "<br>", true).trim())
    .filter((text) => text !== "")
    .join("<br>");
}

function tableMarkdown(rows: Cell[][], ctx: RenderContext): string {
  const lines = rows.map((row) => `| ${row.map((cell) => cellMarkdown(cell, ctx)).join(" | ")} |`);
  const separator = `| ${rows[0].map(() => "---").join(" | ")} |`;
  return [lines[0], separator, ...lines.slice(1)].join("\n");
}

function indentContinuation(text: string, indent: string): string {
  return text.split("\n").map((line, i) => (i === 0 || line === "" ? line : `${indent}${line}`)).join("\n");
}

function blocksMarkdown(blocks: Block[], ctx: RenderContext): string {
  let out = "";
  let previous: Block | undefined;
  let root: { ordered: boolean; listId: string } | undefined;
  for (const block of blocks) {
    let chunk = "";
    if (block.t === "heading") {
      const text = escapeTrailingHashes(paragraphMarkdown(block.inlines, ctx, " "));
      if (text !== "") chunk = `${"#".repeat(block.level)} ${text}`;
    } else if (block.t === "para") {
      const text = paragraphMarkdown(block.inlines, ctx, HARD_BREAK);
      if (text !== "") chunk = escapeLineStarts(text);
    } else if (block.t === "quote") {
      const text = paragraphMarkdown(block.inlines, ctx, HARD_BREAK);
      if (text !== "") chunk = escapeLineStarts(text).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
    } else if (block.t === "code") {
      chunk = fenced(block.text.trimEnd());
    } else if (block.t === "item") {
      const text = escapeLineStarts(paragraphMarkdown(block.inlines, ctx, HARD_BREAK));
      const marker = block.ordered ? `${block.number}.` : "-";
      const indent = "    ".repeat(block.depth);
      chunk = `${indent}${marker} ${indentContinuation(text, `${indent}${" ".repeat(marker.length + 1)}`)}`;
    } else {
      chunk = tableMarkdown(block.rows, ctx);
    }
    if (chunk === "") continue;
    const tight = previous?.t === "item" && block.t === "item" && (block.depth > 0 || block.ordered === root?.ordered);
    const newList = tight && block.t === "item" && block.depth === 0 && block.ordered && block.listId !== root?.listId;
    if (block.t === "item" && block.depth === 0) root = { ordered: block.ordered, listId: block.listId };
    out += out === "" ? chunk : `${newList ? "\n\n<!-- -->\n\n" : tight ? "\n" : "\n\n"}${chunk}`;
    previous = block;
  }
  return out;
}

export function renderMarkdown(blocks: Block[], notes: Note[], ctx: RenderContext): string {
  let out = blocksMarkdown(blocks, ctx);
  const lines: string[] = [];
  for (const note of notes) {
    const text = blocksMarkdown(note.blocks, ctx);
    lines.push(`[^${note.label}]: ${indentContinuation(text, "    ")}`);
  }
  if (lines.length > 0) out += `${out === "" ? "" : "\n\n"}${lines.join("\n\n")}`;
  return out;
}

function textInlines(inlines: Inline[], lineBreak: string): string {
  let out = "";
  for (const inline of inlines) {
    if (inline.t === "text") out += inline.text.replace(/\u00a0/g, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    else if (inline.t === "tab") out += "\t";
    else if (inline.t === "br") out += lineBreak;
    else if (inline.t === "note") out += `[${inline.label}]`;
    else if (inline.t === "link") out += textInlines(inline.children, lineBreak);
  }
  return out;
}

function blocksText(blocks: Block[]): string {
  let out = "";
  let previous: Block | undefined;
  let rootOrdered: boolean | undefined;
  for (const block of blocks) {
    let chunk = "";
    if (block.t === "heading" || block.t === "para" || block.t === "quote") {
      chunk = textInlines(block.inlines, block.t === "heading" ? " " : "\n").trim();
    } else if (block.t === "code") {
      chunk = block.text.trimEnd();
    } else if (block.t === "item") {
      const marker = block.ordered ? `${block.number}.` : "-";
      const indent = "  ".repeat(block.depth);
      chunk = `${indent}${marker} ${indentContinuation(textInlines(block.inlines, "\n").trim(), `${indent}${" ".repeat(marker.length + 1)}`)}`;
    } else {
      chunk = block.rows
        .map((row) => row.map((cell) => cell.map((paragraph) => textInlines(paragraph, " ").trim()).filter(Boolean).join(" ")).join("\t"))
        .join("\n");
    }
    if (chunk.trim() === "") continue;
    const tight = previous?.t === "item" && block.t === "item" && (block.depth > 0 || block.ordered === rootOrdered);
    if (block.t === "item" && block.depth === 0) rootOrdered = block.ordered;
    out += out === "" ? chunk : `${tight ? "\n" : "\n\n"}${chunk}`;
    previous = block;
  }
  return out;
}

export function renderText(blocks: Block[], notes: Note[]): string {
  let out = blocksText(blocks);
  const lines = notes.map((note) => `[${note.label}] ${indentContinuation(blocksText(note.blocks), "    ")}`);
  if (lines.length > 0) out += `${out === "" ? "" : "\n\n"}${lines.join("\n")}`;
  return out;
}
