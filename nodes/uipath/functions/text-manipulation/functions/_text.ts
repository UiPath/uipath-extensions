import { fail } from "./_errors.ts";

export const MAX_TEXT_LENGTH = 1_000_000;
export const MAX_OUTPUT_LENGTH = 4_000_000;

export type Unit = "grapheme" | "codePoint";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const words = new Intl.Segmenter("en", { granularity: "word" });
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function units(text: string, unit: Unit): string[] {
  if (unit === "codePoint") return Array.from(text);
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

export function wordCount(text: string): number {
  let count = 0;
  for (const part of words.segment(text)) if (part.isWordLike) count += 1;
  return count;
}

export function sentenceCount(text: string): number {
  let count = 0;
  for (const part of sentences.segment(text)) if (part.segment.trim() !== "") count += 1;
  return count;
}

export function checkSize(name: string, text: string): void {
  if (text.length > MAX_TEXT_LENGTH) {
    fail(
      "INPUT_TOO_LARGE",
      `${name} has ${text.length} UTF-16 code units. The limit is ${MAX_TEXT_LENGTH}. Split the text into smaller parts first.`,
    );
  }
}

export function checkOutput(length: number): void {
  if (length > MAX_OUTPUT_LENGTH) {
    fail(
      "OUTPUT_TOO_LARGE",
      `The result would have ${length} UTF-16 code units. The limit is ${MAX_OUTPUT_LENGTH}. Use a smaller input or a smaller repeat count.`,
    );
  }
}

export function requireWellFormed(name: string, text: string): void {
  if (!text.isWellFormed()) {
    fail(
      "INVALID_UNICODE",
      `${name} holds a lone surrogate (an unpaired UTF-16 code unit), which cannot be converted. Remove or replace it first.`,
    );
  }
}

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
  "\\": "\\",
};

function hex(text: string, start: number, length: number, name: string): number {
  const digits = text.slice(start, start + length);
  if (digits.length !== length || !/^[0-9a-fA-F]+$/.test(digits)) {
    fail("INVALID_ESCAPE", `${name} has a bad escape sequence near "${text.slice(start - 2, start + length)}".`);
  }
  return Number.parseInt(digits, 16);
}

export function unescapeText(name: string, text: string): string {
  if (!text.includes("\\")) return text;
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char !== "\\") {
      out += char;
      index += 1;
      continue;
    }
    const next = text.charAt(index + 1);
    if (next === "") {
      fail("INVALID_ESCAPE", `${name} ends with a single backslash. Write \\\\ for a literal backslash.`);
    }
    if (Object.hasOwn(SIMPLE_ESCAPES, next)) {
      out += SIMPLE_ESCAPES[next];
      index += 2;
    } else if (next === "x") {
      out += String.fromCharCode(hex(text, index + 2, 2, name));
      index += 4;
    } else if (next === "u" && text.charAt(index + 2) === "{") {
      const close = text.indexOf("}", index + 3);
      if (close === -1) fail("INVALID_ESCAPE", `${name} has \\u{ without a closing brace.`);
      const code = hex(text, index + 3, close - index - 3, name);
      if (code > 0x10ffff) fail("INVALID_ESCAPE", `${name} has the code point \\u{${code.toString(16)}}, which is above U+10FFFF.`);
      out += String.fromCodePoint(code);
      index = close + 1;
    } else if (next === "u") {
      out += String.fromCharCode(hex(text, index + 2, 4, name));
      index += 6;
    } else {
      fail(
        "INVALID_ESCAPE",
        `${name} has the unknown escape \\${next}. Supported escapes are \\n \\r \\t \\b \\f \\v \\0 \\\\ \\xHH \\uHHHH \\u{H...}.`,
      );
    }
  }
  return out;
}

export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i) as number;
    const y = b.codePointAt(j) as number;
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

const WHITESPACE = /^[\p{White_Space}\uFEFF]$/u;

export function isWhitespace(char: string): boolean {
  return WHITESPACE.test(char);
}

export function trimByTest(text: string, side: "start" | "end" | "both", test: (char: string) => boolean): string {
  const chars = Array.from(text);
  let from = 0;
  let to = chars.length;
  if (side !== "end") while (from < to && test(chars[from] as string)) from += 1;
  if (side !== "start") while (to > from && test(chars[to - 1] as string)) to -= 1;
  return chars.slice(from, to).join("");
}

export function trimUnit(text: string, unit: string, side: "start" | "end" | "both"): string {
  if (unit === "") return text;
  let start = 0;
  let end = text.length;
  if (side !== "end") while (text.startsWith(unit, start) && start + unit.length <= end) start += unit.length;
  if (side !== "start") while (end - unit.length >= start && text.startsWith(unit, end - unit.length)) end -= unit.length;
  return text.slice(start, end);
}

export const NEWLINE = /\r\n|[\n\r\u0085\p{Zl}\p{Zp}]/u;
export const NEWLINE_GLOBAL = /\r\n|[\n\r\u0085\p{Zl}\p{Zp}]/gu;

export function splitLines(text: string): { lines: string[]; newline: string; trailing: boolean } {
  const first = NEWLINE.exec(text);
  const newline = first === null ? "\n" : first[0];
  const lines = text.split(NEWLINE);
  const trailing = text !== "" && lines[lines.length - 1] === "";
  if (trailing) lines.pop();
  return { lines, newline, trailing };
}

export function joinLines(lines: string[], newline: string, trailing: boolean): string {
  return lines.join(newline) + (trailing && lines.length > 0 ? newline : "");
}
