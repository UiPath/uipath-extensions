import { CASE_TYPES, type CaseType, changeCase, checkLocale } from "./_case.ts";
import { type CodecOptions, FORMATS, type Format, decode, encode } from "./_codec.ts";
import { decodeEntities } from "./_entities.ts";
import { fail } from "./_errors.ts";
import { type Prepared, groupInfo, normalizeFlags, prepare, regexExtract, regexReplace, regexSplit } from "./_regex.ts";
import {
  MAX_TEXT_LENGTH,
  type Unit,
  checkOutput,
  checkSize,
  compareCodePoints,
  isWhitespace,
  joinLines,
  sentenceCount,
  splitLines,
  trimByTest,
  trimUnit,
  unescapeText,
  units,
  wordCount,
  NEWLINE,
  NEWLINE_GLOBAL,
} from "./_text.ts";

export const OPERATIONS = [
  "replace",
  "regexReplace",
  "regexExtract",
  "split",
  "join",
  "changeCase",
  "trim",
  "pad",
  "substring",
  "truncate",
  "repeat",
  "concat",
  "normalizeUnicode",
  "normalizeWhitespace",
  "reverse",
  "count",
  "sortLines",
  "uniqueLines",
  "removeEmptyLines",
  "reverseLines",
  "encode",
  "decode",
  "stripTags",
  "filterCharacters",
] as const;

export type Operation = (typeof OPERATIONS)[number];

export const SIDES = ["start", "end", "both"] as const;
export const UNITS = ["grapheme", "codePoint"] as const;
export const NORMALIZATION_FORMS = ["NFC", "NFD", "NFKC", "NFKD"] as const;
export const WHITESPACE_MODES = ["collapse", "removeAll", "newlines", "removeInvisible"] as const;
export const FILTER_CLASSES = ["letters", "digits", "whitespace", "punctuation", "symbols"] as const;

export interface TextInput {
  operation: Operation;
  text?: string;
  interpretEscapes?: boolean;
  search?: string;
  replacement?: string;
  replaceAll?: boolean;
  caseSensitive?: boolean;
  pattern?: string;
  flags?: string;
  extractAll?: boolean;
  group?: number;
  groupName?: string;
  separator?: string;
  useRegex?: boolean;
  limit?: number;
  trimParts?: boolean;
  removeEmpty?: boolean;
  items?: string[];
  skipEmpty?: boolean;
  blankIsEmpty?: boolean;
  caseType?: CaseType;
  locale?: string;
  side?: (typeof SIDES)[number];
  characters?: string;
  trimString?: string;
  targetLength?: number;
  padString?: string;
  unit?: Unit;
  start?: number;
  end?: number;
  length?: number;
  maxLength?: number;
  ellipsis?: string;
  wordBoundary?: boolean;
  times?: number;
  prefix?: string;
  suffix?: string;
  form?: (typeof NORMALIZATION_FORMS)[number];
  whitespaceMode?: (typeof WHITESPACE_MODES)[number];
  newline?: "lf" | "crlf";
  preserveNewlines?: boolean;
  descending?: boolean;
  sortMode?: "codePoint" | "locale";
  numeric?: boolean;
  format?: Format;
  charset?: string;
  addBom?: boolean;
  stripBom?: boolean;
  urlScope?: "component" | "uri";
  plusAsSpace?: boolean;
  entityScope?: "minimal" | "nonAscii";
  preserveLineBreaks?: boolean;
  decodeEntities?: boolean;
  filterMode?: "remove" | "keep";
  classes?: (typeof FILTER_CLASSES)[number][];
}

const UNSET_WHEN_EMPTY = [
  "caseType",
  "side",
  "unit",
  "form",
  "whitespaceMode",
  "newline",
  "sortMode",
  "format",
  "urlScope",
  "entityScope",
  "filterMode",
  "locale",
  "groupName",
  "charset",
  "flags",
  "padString",
  "characters",
  "trimString",
] as const;

export type RawTextInput = {
  [K in keyof TextInput]: K extends (typeof UNSET_WHEN_EMPTY)[number] ? TextInput[K] | "" : TextInput[K];
};

function clean(raw: RawTextInput): TextInput {
  const input: Record<string, unknown> = { ...raw };
  for (const key of UNSET_WHEN_EMPTY) if (input[key] === "") delete input[key];
  return input as unknown as TextInput;
}

export interface TextCounts {
  characters: number;
  codePoints: number;
  utf16Units: number;
  bytes: number;
  words: number;
  sentences: number;
  lines: number;
  paragraphs: number;
  occurrences?: number;
}

export interface TextOutput {
  operation: Operation;
  text?: string;
  changed?: boolean;
  count?: number;
  matched?: boolean;
  truncated?: boolean;
  items?: string[];
  counts?: TextCounts;
}

function required<T>(op: Operation, name: string, value: T | undefined): T {
  if (value === undefined) fail("INVALID_INPUT", `"${name}" is required for the operation "${op}".`);
  return value;
}

function integer(op: Operation, name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail("INVALID_INPUT", `"${name}" must be a whole number from ${min} to ${max} for the operation "${op}". Got ${value}.`);
  }
  return value;
}

function oneOf<T extends string>(op: Operation, name: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) {
    fail("INVALID_INPUT", `"${name}" must be one of ${allowed.join(", ")} for the operation "${op}". Got "${value}".`);
  }
  return value as T;
}

function textOf(input: TextInput): string {
  const text = required(input.operation, "text", input.text);
  checkSize("text", text);
  return text;
}

function literal(input: TextInput, name: string, value: string): string {
  return input.interpretEscapes === true ? unescapeText(name, value) : value;
}

function result(input: TextInput, text: string, extra: Partial<TextOutput> = {}): TextOutput {
  return { operation: input.operation, text, changed: text !== input.text, ...extra };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(text: string, search: string, caseSensitive: boolean): number {
  let count = 0;
  if (caseSensitive) {
    let at = text.indexOf(search);
    while (at !== -1) {
      count += 1;
      at = text.indexOf(search, at + search.length);
    }
    return count;
  }
  const re = new RegExp(escapeRegExp(search), "giu");
  while (re.exec(text) !== null) count += 1;
  return count;
}

function replaceLiteral(input: TextInput): TextOutput {
  const text = textOf(input);
  const search = literal(input, "search", required(input.operation, "search", input.search));
  if (search === "") fail("INVALID_INPUT", '"search" must not be empty. To insert text, use the operation "concat".');
  const replacement = literal(input, "replacement", input.replacement ?? "");
  const all = input.replaceAll ?? true;
  const caseSensitive = input.caseSensitive ?? true;
  const found = countOccurrences(text, search, caseSensitive);
  const count = all ? found : Math.min(found, 1);
  checkOutput(text.length - count * search.length + count * replacement.length);
  const re = new RegExp(escapeRegExp(search), caseSensitive ? (all ? "gu" : "u") : all ? "giu" : "iu");
  return result(input, text.replace(re, () => replacement), { count });
}

function patternOf(input: TextInput, name = "pattern"): Prepared {
  const pattern = required(input.operation, name, input.pattern);
  return prepare(pattern, normalizeFlags(input.flags));
}

function regexReplaceOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const prepared = patternOf(input);
  const replacement = literal(input, "replacement", input.replacement ?? "");
  const done = regexReplace(prepared, text, replacement, input.replaceAll ?? true);
  return result(input, done.text, { count: done.count });
}

function regexExtractOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const prepared = patternOf(input);
  const info = groupInfo(prepared.pattern, prepared.flags);
  const groupName = input.groupName ?? null;
  const group = input.group ?? 0;
  if (groupName !== null && !info.names.includes(groupName)) {
    fail(
      "INVALID_INPUT",
      info.names.length === 0
        ? `The pattern has no named group "${groupName}". Add (?<${groupName}>...) to it.`
        : `The pattern has no named group "${groupName}". Its named groups are ${info.names.join(", ")}.`,
    );
  }
  if (groupName === null && (!Number.isInteger(group) || group < 0 || group > info.count)) {
    fail("INVALID_INPUT", `"group" must be a whole number from 0 to ${info.count}, the number of capture groups in the pattern. Got ${group}.`);
  }
  const found = regexExtract(prepared, text, input.extractAll ?? false, group, groupName);
  return {
    operation: input.operation,
    matched: found.matched > 0,
    count: found.items.length,
    items: found.items,
    text: found.items[0] ?? "",
  };
}

function splitOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const limit = input.limit === undefined ? 0 : integer(input.operation, "limit", input.limit, 0, 100_000);
  const raw = required(input.operation, "separator", input.separator);
  let parts: string[];
  if (input.useRegex === true) {
    parts = regexSplit(patternOf({ ...input, pattern: raw }, "separator"), text, limit);
  } else {
    const separator = literal(input, "separator", raw);
    if (separator === "") fail("INVALID_INPUT", '"separator" must not be empty.');
    parts = [];
    let last = 0;
    let at = text.indexOf(separator);
    while (at !== -1 && (limit === 0 || parts.length < limit - 1)) {
      parts.push(text.slice(last, at));
      last = at + separator.length;
      at = text.indexOf(separator, last);
    }
    parts.push(text.slice(last));
  }
  if (input.trimParts === true) parts = parts.map((part) => trimByTest(part, "both", isWhitespace));
  if (input.removeEmpty === true) parts = parts.filter((part) => part !== "");
  return { operation: input.operation, items: parts, count: parts.length };
}

function joinOp(input: TextInput): TextOutput {
  let items = required(input.operation, "items", input.items);
  if (!Array.isArray(items) || items.some((item) => typeof item !== "string")) {
    fail("INVALID_INPUT", '"items" must be a list of strings.');
  }
  const separator = literal(input, "separator", input.separator ?? "");
  if (input.skipEmpty === true) items = items.filter((item) => item !== "");
  const size = items.reduce((sum, item) => sum + item.length, 0) + separator.length * Math.max(0, items.length - 1);
  checkOutput(size);
  return { operation: input.operation, text: items.join(separator), count: items.length };
}

function changeCaseOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const type = oneOf(input.operation, "caseType", required(input.operation, "caseType", input.caseType), CASE_TYPES);
  return result(input, changeCase(text, type, input.locale));
}

function trimOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const side = oneOf(input.operation, "side", input.side ?? "both", SIDES);
  if (input.characters !== undefined && input.trimString !== undefined) {
    fail("INVALID_INPUT", 'Set "characters" or "trimString", not both.');
  }
  if (input.trimString !== undefined) {
    return result(input, trimUnit(text, literal(input, "trimString", input.trimString), side));
  }
  if (input.characters !== undefined) {
    const set = new Set(Array.from(literal(input, "characters", input.characters)));
    return result(input, trimByTest(text, side, (char) => set.has(char)));
  }
  return result(input, trimByTest(text, side, isWhitespace));
}

function padOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const target = integer(op, "targetLength", required(op, "targetLength", input.targetLength), 0, MAX_TEXT_LENGTH);
  const side = oneOf(op, "side", input.side ?? "start", SIDES);
  const unit = oneOf(op, "unit", input.unit ?? "grapheme", UNITS);
  const fill = units(literal(input, "padString", input.padString ?? " "), unit);
  if (fill.length === 0) fail("INVALID_INPUT", '"padString" must not be empty.');
  const length = units(text, unit).length;
  const missing = target - length;
  if (missing <= 0) return result(input, text);
  const cycle = fill.join("").length;
  const emitted = (count: number): number => Math.floor(count / fill.length) * cycle + fill.slice(0, count % fill.length).join("").length;
  const before = side === "start" ? missing : side === "end" ? 0 : Math.floor(missing / 2);
  checkOutput(text.length + emitted(before) + emitted(missing - before));
  const make = (count: number): string => {
    let out = "";
    for (let i = 0; i < count; i += 1) out += fill[i % fill.length];
    return out;
  };
  const padded = make(before) + text + make(missing - before);
  if (unit === "grapheme" && units(padded, unit).length !== target) {
    fail("INVALID_INPUT", '"padString" merges with adjacent graphemes. Choose a different pad string.');
  }
  return result(input, padded);
}

function resolveIndex(value: number, length: number): number {
  return value < 0 ? Math.max(0, length + value) : Math.min(value, length);
}

function substringOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const unit = oneOf(op, "unit", input.unit ?? "grapheme", UNITS);
  if (input.end !== undefined && input.length !== undefined) fail("INVALID_INPUT", 'Set "end" or "length", not both.');
  const chars = units(text, unit);
  const from = resolveIndex(integer(op, "start", input.start ?? 0, -MAX_TEXT_LENGTH, MAX_TEXT_LENGTH), chars.length);
  let to = chars.length;
  if (input.end !== undefined) to = resolveIndex(integer(op, "end", input.end, -MAX_TEXT_LENGTH, MAX_TEXT_LENGTH), chars.length);
  if (input.length !== undefined) to = Math.min(chars.length, from + integer(op, "length", input.length, 0, MAX_TEXT_LENGTH));
  return result(input, to > from ? chars.slice(from, to).join("") : "");
}

function truncateOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const max = integer(op, "maxLength", required(op, "maxLength", input.maxLength), 0, MAX_TEXT_LENGTH);
  const unit = oneOf(op, "unit", input.unit ?? "grapheme", UNITS);
  const ellipsis = literal(input, "ellipsis", input.ellipsis ?? "…");
  const chars = units(text, unit);
  if (chars.length <= max) return result(input, text, { truncated: false });
  const ellipsisLength = units(ellipsis, unit).length;
  if (ellipsisLength > max) {
    fail("INVALID_INPUT", `"ellipsis" has ${ellipsisLength} characters, which is more than "maxLength" (${max}). Use a shorter ellipsis or a larger maxLength.`);
  }
  let keep = chars.slice(0, max - ellipsisLength);
  if (input.wordBoundary === true && keep.length > 0) {
    const next = chars[keep.length] as string;
    if (!isWhitespace(next) && !isWhitespace(keep[keep.length - 1] as string)) {
      let back = keep.length;
      while (back > 0 && !isWhitespace(keep[back - 1] as string)) back -= 1;
      if (back > 0) keep = keep.slice(0, back);
    }
    while (keep.length > 0 && isWhitespace(keep[keep.length - 1] as string)) keep.pop();
  }
  return result(input, keep.join("") + ellipsis, { truncated: true });
}

function repeatOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const times = integer(op, "times", required(op, "times", input.times), 0, 1_000_000);
  const separator = literal(input, "separator", input.separator ?? "");
  checkOutput(text.length * times + separator.length * Math.max(0, times - 1));
  if (times === 0) return result(input, "");
  return result(input, Array.from({ length: times }, () => text).join(separator));
}

function concatOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const prefix = literal(input, "prefix", input.prefix ?? "");
  const suffix = literal(input, "suffix", input.suffix ?? "");
  if (input.prefix === undefined && input.suffix === undefined) {
    fail("INVALID_INPUT", 'Set "prefix", "suffix" or both for the operation "concat".');
  }
  checkOutput(prefix.length + text.length + suffix.length);
  return result(input, prefix + text + suffix);
}

function normalizeUnicodeOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const form = oneOf(input.operation, "form", input.form ?? "NFC", NORMALIZATION_FORMS);
  const normalized = text.normalize(form);
  checkOutput(normalized.length);
  return result(input, normalized);
}

const INVISIBLE = /[\u00AD\u180E\u200B\u2060\uFEFF]/gu;
const WHITESPACE_RUN = /\p{White_Space}+/gu;
const HORIZONTAL_RUN = /[^\S\r\n\u0085\p{Zl}\p{Zp}]+/gu;

function normalizeWhitespaceOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const mode = oneOf(op, "whitespaceMode", required(op, "whitespaceMode", input.whitespaceMode), WHITESPACE_MODES);
  if (mode === "removeAll") return result(input, text.replace(WHITESPACE_RUN, ""));
  if (mode === "removeInvisible") return result(input, text.replace(INVISIBLE, ""));
  if (mode === "newlines") {
    const newline = oneOf(op, "newline", input.newline ?? "lf", ["lf", "crlf"] as const);
    const replacement = newline === "lf" ? "\n" : "\r\n";
    checkOutput(text.length * 2);
    return result(input, text.replace(NEWLINE_GLOBAL, replacement));
  }
  if (input.preserveNewlines === true) {
    const pieces = text.split(new RegExp(`(${NEWLINE.source})`, "u"));
    const cleaned = pieces.map((piece, index) =>
      index % 2 === 1 ? piece : trimByTest(piece.replace(HORIZONTAL_RUN, " "), "both", isWhitespace),
    );
    return result(input, cleaned.join(""));
  }
  return result(input, trimByTest(text.replace(WHITESPACE_RUN, " "), "both", isWhitespace));
}

function reverseOp(input: TextInput): TextOutput {
  return result(input, units(textOf(input), "grapheme").reverse().join(""));
}

function countOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const { lines } = splitLines(text);
  let paragraphs = 0;
  let inParagraph = false;
  for (const line of lines) {
    const blank = trimByTest(line, "both", isWhitespace) === "";
    if (!blank && !inParagraph) paragraphs += 1;
    inParagraph = !blank;
  }
  const counts: TextCounts = {
    characters: units(text, "grapheme").length,
    codePoints: Array.from(text).length,
    utf16Units: text.length,
    bytes: new TextEncoder().encode(text).length,
    words: wordCount(text),
    sentences: sentenceCount(text),
    lines: text === "" ? 0 : lines.length,
    paragraphs,
  };
  if (input.search !== undefined) {
    const search = literal(input, "search", input.search);
    if (search === "") fail("INVALID_INPUT", '"search" must not be empty.');
    counts.occurrences = countOccurrences(text, search, input.caseSensitive ?? true);
  }
  return { operation: input.operation, counts };
}

function lineOp(input: TextInput, transform: (lines: string[]) => string[], extra?: (before: number, after: number) => Partial<TextOutput>): TextOutput {
  const text = textOf(input);
  const { lines, newline, trailing } = splitLines(text);
  const next = transform(lines);
  return result(input, joinLines(next, newline, trailing), extra?.(lines.length, next.length));
}

function sortLinesOp(input: TextInput): TextOutput {
  const op = input.operation;
  const mode = oneOf(op, "sortMode", input.sortMode ?? "codePoint", ["codePoint", "locale"] as const);
  const sign = input.descending === true ? -1 : 1;
  let compare: (a: string, b: string) => number = compareCodePoints;
  if (mode === "locale") {
    const locale = input.locale === undefined ? undefined : checkLocale(input.locale);
    const collator = new Intl.Collator(locale, {
      numeric: input.numeric === true,
      sensitivity: (input.caseSensitive ?? true) ? "variant" : "accent",
    });
    compare = (a, b) => collator.compare(a, b);
  }
  return lineOp(input, (lines) => [...lines].sort((a, b) => sign * compare(a, b)));
}

function uniqueLinesOp(input: TextInput): TextOutput {
  const caseSensitive = input.caseSensitive ?? true;
  return lineOp(
    input,
    (lines) => {
      const seen = new Set<string>();
      return lines.filter((line) => {
        const key = caseSensitive ? line : line.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },
    (before, after) => ({ count: before - after }),
  );
}

function removeEmptyLinesOp(input: TextInput): TextOutput {
  const blankIsEmpty = input.blankIsEmpty ?? true;
  return lineOp(
    input,
    (lines) => lines.filter((line) => (blankIsEmpty ? trimByTest(line, "both", isWhitespace) !== "" : line !== "")),
    (before, after) => ({ count: before - after }),
  );
}

function reverseLinesOp(input: TextInput): TextOutput {
  return lineOp(input, (lines) => [...lines].reverse());
}

function codecOptions(input: TextInput): CodecOptions {
  const op = input.operation;
  return {
    charset: input.charset ?? "utf-8",
    addBom: input.addBom ?? false,
    stripBom: input.stripBom ?? true,
    urlScope: oneOf(op, "urlScope", input.urlScope ?? "component", ["component", "uri"] as const),
    plusAsSpace: input.plusAsSpace ?? false,
    entityScope: oneOf(op, "entityScope", input.entityScope ?? "minimal", ["minimal", "nonAscii"] as const),
  };
}

function encodeOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const format = oneOf(input.operation, "format", required(input.operation, "format", input.format), FORMATS);
  const out = encode(text, format, codecOptions(input));
  checkOutput(out.length);
  return result(input, out);
}

function decodeOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const format = oneOf(input.operation, "format", required(input.operation, "format", input.format), FORMATS);
  return result(input, decode(text, format, codecOptions(input)));
}

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption",
  "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p",
  "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

const SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />])/gi;
const STYLE_CLOSE = /<\/style(?=[\t\n\f\r />])/gi;

function tagEnd(text: string, from: number): number {
  let quote = "";
  for (let i = from; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return i;
  }
  return -1;
}

function stripTagsText(text: string, breakText: string, decodeText: boolean): string {
  let out = "";
  let chunk = "";
  const flush = () => {
    out += decodeText ? decodeEntities(chunk, "html") : chunk;
    chunk = "";
  };
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);
    if (char !== "<" || !/[A-Za-z/!?]/.test(next)) {
      chunk += char;
      index += 1;
      continue;
    }
    flush();
    if (text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      index = close === -1 ? text.length : close + 3;
      continue;
    }
    const end = tagEnd(text, index + 1);
    const name = /^<\/?([A-Za-z][A-Za-z0-9-]*)/.exec(text.slice(index, index + 40))?.[1]?.toLowerCase() ?? "";
    const closing = next === "/";
    if (!closing && (name === "script" || name === "style")) {
      if (end === -1) break;
      const closer = name === "script" ? SCRIPT_CLOSE : STYLE_CLOSE;
      closer.lastIndex = end + 1;
      const found = closer.exec(text);
      const after = found === null ? -1 : tagEnd(text, found.index + 1);
      index = after === -1 ? text.length : after + 1;
      continue;
    }
    if (BLOCK_TAGS.has(name) && out !== "" && !out.endsWith(breakText)) out += breakText;
    index = end === -1 ? text.length : end + 1;
  }
  flush();
  return out;
}

function stripTagsOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const breakText = (input.preserveLineBreaks ?? true) ? "\n" : " ";
  return result(input, stripTagsText(text, breakText, input.decodeEntities ?? true));
}

const CLASS_TESTS: Record<(typeof FILTER_CLASSES)[number], RegExp> = {
  letters: /^[\p{L}\p{M}]$/u,
  digits: /^\p{Nd}$/u,
  whitespace: /^\p{White_Space}$/u,
  punctuation: /^\p{P}$/u,
  symbols: /^\p{S}$/u,
};

function filterCharactersOp(input: TextInput): TextOutput {
  const text = textOf(input);
  const op = input.operation;
  const mode = oneOf(op, "filterMode", required(op, "filterMode", input.filterMode), ["remove", "keep"] as const);
  const classes = (input.classes ?? []).map((name) => oneOf(op, "classes", name, FILTER_CLASSES));
  const extra = new Set(Array.from(literal(input, "characters", input.characters ?? "")));
  if (classes.length === 0 && extra.size === 0) {
    fail("INVALID_INPUT", 'Set "classes", "characters" or both for the operation "filterCharacters".');
  }
  const matches = (char: string): boolean => extra.has(char) || classes.some((name) => CLASS_TESTS[name].test(char));
  const keepMatches = mode === "keep";
  let out = "";
  for (const char of text) if (matches(char) === keepMatches) out += char;
  return result(input, out);
}

const HANDLERS: Record<Operation, (input: TextInput) => TextOutput> = {
  replace: replaceLiteral,
  regexReplace: regexReplaceOp,
  regexExtract: regexExtractOp,
  split: splitOp,
  join: joinOp,
  changeCase: changeCaseOp,
  trim: trimOp,
  pad: padOp,
  substring: substringOp,
  truncate: truncateOp,
  repeat: repeatOp,
  concat: concatOp,
  normalizeUnicode: normalizeUnicodeOp,
  normalizeWhitespace: normalizeWhitespaceOp,
  reverse: reverseOp,
  count: countOp,
  sortLines: sortLinesOp,
  uniqueLines: uniqueLinesOp,
  removeEmptyLines: removeEmptyLinesOp,
  reverseLines: reverseLinesOp,
  encode: encodeOp,
  decode: decodeOp,
  stripTags: stripTagsOp,
  filterCharacters: filterCharactersOp,
};

export function run(raw: RawTextInput): TextOutput {
  const input = clean(raw);
  if (!Object.hasOwn(HANDLERS, input.operation)) {
    fail("INVALID_INPUT", `"operation" must be one of ${OPERATIONS.join(", ")}. Got "${String(input.operation)}".`);
  }
  const handler = HANDLERS[input.operation];
  return handler(input);
}
