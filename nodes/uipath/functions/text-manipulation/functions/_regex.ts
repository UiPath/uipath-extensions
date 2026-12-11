import { fail } from "./_errors.ts";
import { MAX_OUTPUT_LENGTH } from "./_text.ts";

export const MAX_PATTERN_LENGTH = 2_000;
export const MAX_MATCHES = 50_000;

const ALLOWED_FLAGS = "imsuvd";
const INFINITE = Number.POSITIVE_INFINITY;

const INPUT_LIMITS = [1_000_000, 50_000, 2_000, 300, 100] as const;
const MAX_CHAIN = INPUT_LIMITS.length;

export function normalizeFlags(flags: string | undefined): string {
  const given = flags ?? "";
  const seen = new Set<string>();
  for (const flag of given) {
    if (flag === "g") continue;
    if (!ALLOWED_FLAGS.includes(flag)) {
      fail(
        "INVALID_REGEX_FLAGS",
        `Regex flag "${flag}" is not supported. Allowed flags are i (ignore case), m (multiline), s (dot matches newline), u (Unicode), v (Unicode sets) and d (indices). The g flag is set for you when the operation needs it.`,
      );
    }
    if (seen.has(flag)) fail("INVALID_REGEX_FLAGS", `Regex flag "${flag}" is repeated in "${given}".`);
    seen.add(flag);
  }
  if (seen.has("u") && seen.has("v")) {
    fail("INVALID_REGEX_FLAGS", 'The regex flags "u" and "v" cannot be used together. Use only one of them.');
  }
  if (!seen.has("u") && !seen.has("v")) seen.add("u");
  return [...seen].join("");
}

type Kind = "char" | "zero" | "group" | "opaque";
type Item = { min: number; max: number; kind: Kind; source: string; group: Group | null };
type Group = { branches: Item[][] };

function parseQuantifier(pattern: string, at: number): { min: number; max: number; next: number } | null {
  const char = pattern.charAt(at);
  let min: number;
  let max: number;
  let next = at + 1;
  if (char === "*") [min, max] = [0, INFINITE];
  else if (char === "+") [min, max] = [1, INFINITE];
  else if (char === "?") [min, max] = [0, 1];
  else if (char === "{") {
    const found = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(at, at + 40));
    if (found === null) return null;
    min = Number(found[1]);
    max = found[2] === undefined ? min : found[3] === "" ? INFINITE : Number(found[3]);
    next = at + found[0].length;
  } else return null;
  if (pattern.charAt(next) === "?") next += 1;
  return { min, max, next };
}

function escapeEnd(pattern: string, at: number): { end: number; kind: Kind } {
  const kind = pattern.charAt(at + 1);
  if ((kind === "p" || kind === "P" || kind === "u") && pattern.charAt(at + 2) === "{") {
    const close = pattern.indexOf("}", at + 3);
    return { end: close === -1 ? pattern.length : close + 1, kind: "char" };
  }
  if (kind === "k" && pattern.charAt(at + 2) === "<") {
    const close = pattern.indexOf(">", at + 3);
    return { end: close === -1 ? pattern.length : close + 1, kind: "opaque" };
  }
  if (kind === "b" || kind === "B") return { end: at + 2, kind: "zero" };
  if (/[1-9]/.test(kind)) {
    let end = at + 2;
    while (/[0-9]/.test(pattern.charAt(end))) end += 1;
    return { end, kind: "opaque" };
  }
  if (kind === "x") return { end: at + 4, kind: "char" };
  if (kind === "u") return { end: at + 6, kind: "char" };
  if (kind === "c") return { end: at + 3, kind: "char" };
  return { end: at + 2, kind: "char" };
}

function parseGroup(pattern: string, start: number, nested: boolean, sets: boolean): { group: Group; next: number } {
  const branches: Item[][] = [[]];
  let index = start;
  while (index < pattern.length) {
    const char = pattern.charAt(index);
    if (char === ")") {
      if (nested) return { group: { branches }, next: index + 1 };
      index += 1;
      continue;
    }
    if (char === "|") {
      branches.push([]);
      index += 1;
      continue;
    }
    const atomStart = index;
    let kind: Kind = "char";
    let group: Group | null = null;
    if (char === "(") {
      let open = index + 1;
      let look = false;
      if (pattern.charAt(open) === "?") {
        const prefix = /^\?(?:<=|<!|<(?=[^=!])[^>]*>|[:=!])/.exec(pattern.slice(open, open + 80));
        open += prefix === null ? 1 : prefix[0].length;
        look = prefix !== null && /^\?(?:<=|<!|=|!)$/.test(prefix[0]);
      }
      const inner = parseGroup(pattern, open, true, sets);
      group = inner.group;
      index = inner.next;
      kind = look ? "zero" : "group";
    } else if (char === "[") {
      let depth = 1;
      index += 1;
      while (index < pattern.length && depth > 0) {
        const c = pattern.charAt(index);
        if (c === "\\") index += 1;
        else if (c === "[" && sets) depth += 1;
        else if (c === "]") depth -= 1;
        index += 1;
      }
    } else if (char === "\\") {
      const escape = escapeEnd(pattern, index);
      index = escape.end;
      kind = escape.kind;
    } else if (char === "^" || char === "$") {
      index += 1;
      kind = "zero";
    } else {
      index += (pattern.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
    }
    const source = pattern.slice(atomStart, index);
    const quantifier = parseQuantifier(pattern, index);
    const item: Item = { min: 1, max: 1, kind, source, group };
    if (quantifier !== null) {
      item.min = quantifier.min;
      item.max = quantifier.max;
      index = quantifier.next;
    }
    (branches[branches.length - 1] as Item[]).push(item);
  }
  return { group: { branches }, next: index };
}

const PROBES = [
  ...Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)),
  "\u00A0",
  "é",
  "́",
  "Ж",
  "٣",
  "\u2003",
  "\u200D",
  "中",
  "\u{1f600}",
  "\u017F",
  "\u212A",
  "\u1680",
  "\u2000",
  "\u200A",
  "\u2028",
  "\u2029",
  "\u202F",
  "\u205F",
  "\u3000",
  "\uFEFF",
];

const UNRESOLVED_ESCAPE = /\\[pPkq]/;

function isResolvable(source: string, flags: string): boolean {
  if (UNRESOLVED_ESCAPE.test(source)) return false;
  return !(flags.includes("v") && source.startsWith("[") && /\[|&&|--/.test(source.slice(1)));
}

function mentionedPoints(source: string, flags: string): Set<number> {
  const mentioned: number[] = Array.from(source, (char) => char.codePointAt(0) as number);
  for (const found of source.matchAll(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g)) {
    mentioned.push(Number.parseInt(found[1] ?? found[2] ?? found[3] ?? "0", 16));
  }
  const points = new Set<number>();
  const addNeighbours = (code: number): void => {
    for (const point of [code - 1, code, code + 1]) if (point >= 0 && point <= 0x10ffff) points.add(point);
  };
  for (const code of mentioned) {
    if (code > 0x10ffff) continue;
    addNeighbours(code);
    if (!flags.includes("i")) continue;
    const char = String.fromCodePoint(code);
    for (const folded of [char.toLowerCase(), char.toUpperCase()]) {
      if (Array.from(folded).length === 1) addNeighbours(folded.codePointAt(0) as number);
    }
  }
  return points;
}

const probeTests = new Map<string, RegExp | null>();
export const probeCacheSize = (): number => probeTests.size;

export function probe(source: string, flags: string): RegExp | null {
  const key = `${flags}/${source}`;
  if (!probeTests.has(key)) {
    if (probeTests.size >= 1024) probeTests.delete(probeTests.keys().next().value as string);
    try {
      probeTests.set(key, new RegExp(`^(?:${source})$`, flags.replace(/[gyd]/g, "")));
    } catch {
      probeTests.set(key, null);
    }
  }
  return probeTests.get(key) ?? null;
}

function overlaps(a: Item, b: Item, flags: string): boolean {
  if (a.kind !== "char" || b.kind !== "char") return true;
  const left = probe(a.source, flags);
  const right = probe(b.source, flags);
  if (left === null || right === null) return true;
  if (!isResolvable(a.source, flags) || !isResolvable(b.source, flags)) return true;
  const derived = [...mentionedPoints(a.source, flags), ...mentionedPoints(b.source, flags)].map((code) => String.fromCodePoint(code));
  return PROBES.some((char) => left.test(char) && right.test(char)) || derived.some((char) => left.test(char) && right.test(char));
}

const isVariable = (item: Item): boolean => item.kind !== "zero" && item.min < item.max;
const isNullable = (branch: Item[]): boolean => branch.every((item) => item.min === 0 || item.kind === "zero");

function hasUnbounded(group: Group): boolean {
  return group.branches.some((branch) =>
    branch.some((item) => item.max === INFINITE || (item.group !== null && hasUnbounded(item.group))),
  );
}

function tailIsGreedy(group: Group): boolean {
  return group.branches.some((branch) => {
    const last = branch[branch.length - 1];
    if (last === undefined) return false;
    if (last.min === 0 || last.max === INFINITE) return true;
    return last.group !== null && tailIsGreedy(last.group);
  });
}

function variableTailRestarts(group: Group, flags: string): boolean {
  const heads = group.branches.map((branch) => branch[0]);
  return group.branches.some((branch) => {
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      const item = branch[i] as Item;
      if (isVariable(item) && heads.some((head) => head === undefined || head.min === 0 || overlaps(item, head, flags))) return true;
      if (item.min !== 0 && item.kind !== "zero" && !heads.some((head) => head === undefined || overlaps(item, head, flags))) return false;
    }
    return false;
  });
}

function ambiguousAlternation(group: Group, flags: string): boolean {
  const { branches } = group;
  if (branches.length < 2) return false;
  for (let i = 0; i < branches.length; i += 1) {
    const first = (branches[i] as Item[])[0];
    if (first === undefined || first.min === 0) return true;
    for (let j = i + 1; j < branches.length; j += 1) {
      const other = (branches[j] as Item[])[0];
      if (other === undefined || other.min === 0 || overlaps(first, other, flags)) return true;
    }
  }
  return false;
}

function exponentialShape(group: Group, flags: string): string | null {
  for (const branch of group.branches) {
    for (const item of branch) {
      if (item.group === null) continue;
      if (item.max > 1 && item.kind === "group") {
        if (item.group.branches.some(isNullable)) {
          return "a repeated group that can match nothing, such as (a*)* or (a?){30}";
        }
        if (hasUnbounded(item.group) && tailIsGreedy(item.group)) {
          return "a repeated group whose body already repeats without a fixed ending, such as (a+)+ or (\\w+\\s?)*";
        }
        if (variableTailRestarts(item.group, flags)) {
          return "a repeated group that ends in a variable-length part which can also begin the next repetition, such as (a{1,2})+ or (\\d{1,3}\\d?)*";
        }
        if (ambiguousAlternation(item.group, flags)) {
          return "a repeated alternation whose branches can start with the same character, such as (a|a)*, (a|ab)+ or (\\w|\\d)*";
        }
      }
      const inner = exponentialShape(item.group, flags);
      if (inner !== null) return inner;
    }
  }
  return null;
}

function chainLength(group: Group, flags: string): number {
  let longest = 0;
  for (const branch of group.branches) {
    let run = 0;
    let previous: Item | null = null;
    for (const item of branch) {
      if (item.group !== null) longest = Math.max(longest, chainLength(item.group, flags));
      if (!isVariable(item)) {
        run = 0;
        previous = null;
        continue;
      }
      run = previous !== null && overlaps(previous, item, flags) ? run + 1 : 1;
      previous = item;
      longest = Math.max(longest, run);
    }
  }
  return longest;
}

function backtrackProne(group: Group, top: boolean): boolean {
  return group.branches.some((branch) =>
    branch.some((item, index) => {
      if (item.group !== null && backtrackProne(item.group, false)) return true;
      return isVariable(item) && (!top || index < branch.length - 1 || item.kind === "group");
    }),
  );
}

export type Prepared = { pattern: string; flags: string; inputLimit: number };

export function prepare(pattern: string, flags: string): Prepared {
  if (pattern === "") fail("INVALID_REGEX", "The regex pattern is empty. Write a pattern, or use a plain-text operation instead.");
  if (pattern.length > MAX_PATTERN_LENGTH) {
    fail("INVALID_REGEX", `The regex pattern has ${pattern.length} characters. The limit is ${MAX_PATTERN_LENGTH}.`);
  }
  try {
    new RegExp(pattern, flags);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail("INVALID_REGEX", `The regex pattern is not valid. ${reason}. Flags used: "${flags}" (the u flag is added when you give neither u nor v).`);
  }
  const root = parseGroup(pattern, 0, false, flags.includes("v")).group;
  const shape = exponentialShape(root, flags);
  if (shape !== null) {
    fail(
      "UNSAFE_REGEX",
      `The regex pattern holds ${shape}. Such patterns can take exponential time on some inputs. Rewrite it so that each repeated part has a fixed separator or ending, for example (\\w+\\s)+ instead of (\\w+\\s?)+, or merge alternatives into one character class.`,
    );
  }
  const chain = chainLength(root, flags);
  if (chain >= MAX_CHAIN + 1) {
    fail(
      "UNSAFE_REGEX",
      `The regex pattern repeats ${chain} neighbouring parts that can match the same characters, such as a*a*a*a*a*a*b. The run time grows with the text length to the power ${chain + 1}. Merge the neighbouring parts into one.`,
    );
  }
  const degree = chain >= 2 ? chain : backtrackProne(root, true) ? 1 : 0;
  return { pattern, flags, inputLimit: INPUT_LIMITS[Math.min(degree, INPUT_LIMITS.length - 1)] as number };
}

function checkInput(prepared: Prepared, input: string): void {
  if (input.length > prepared.inputLimit) {
    fail(
      "INPUT_TOO_LARGE",
      `This regex can backtrack, so it may only run on text of up to ${prepared.inputLimit} characters. The text has ${input.length}. Split the text first (for example by lines with the split operation), or write a pattern that does not repeat neighbouring parts.`,
    );
  }
}

export function groupInfo(pattern: string, flags: string): { count: number; names: string[] } {
  const probeMatch = new RegExp(`(?:${pattern})|`, flags).exec("");
  const count = probeMatch === null ? 0 : probeMatch.length - 1;
  return { count, names: Object.keys(probeMatch?.groups ?? {}) };
}

function advance(input: string, at: number): number {
  if (at >= input.length) return at + 1;
  const high = input.charCodeAt(at);
  if (high >= 0xd800 && high <= 0xdbff && at + 1 < input.length) {
    const low = input.charCodeAt(at + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return at + 2;
  }
  return at + 1;
}

export function expand(template: string, match: RegExpExecArray, input: string): string {
  let out = "";
  const append = (value: string): void => {
    if (out.length + value.length > MAX_OUTPUT_LENGTH) {
      fail("OUTPUT_TOO_LARGE", `The result would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units. Use a shorter replacement or a shorter text.`);
    }
    out += value;
  };
  let i = 0;
  const groups = match.length - 1;
  while (i < template.length) {
    const char = template.charAt(i);
    if (char !== "$" || i === template.length - 1) {
      append(char);
      i += 1;
      continue;
    }
    const next = template.charAt(i + 1);
    if (next === "$") {
      append("$");
      i += 2;
    } else if (next === "&") {
      append(match[0]);
      i += 2;
    } else if (next === "`") {
      append(input.slice(0, match.index));
      i += 2;
    } else if (next === "'") {
      append(input.slice(match.index + match[0].length));
      i += 2;
    } else if (next >= "0" && next <= "9") {
      const two = template.slice(i + 1, i + 3);
      const twoDigits = /^[0-9]{2}$/.test(two) ? Number.parseInt(two, 10) : -1;
      const oneDigit = Number.parseInt(next, 10);
      if (twoDigits >= 1 && twoDigits <= groups) {
        append(match[twoDigits] ?? "");
        i += 3;
      } else if (oneDigit >= 1 && oneDigit <= groups) {
        append(match[oneDigit] ?? "");
        i += 2;
      } else {
        append("$");
        i += 1;
      }
    } else if (next === "<" && match.groups !== undefined) {
      const close = template.indexOf(">", i + 2);
      if (close === -1) {
        append("$");
        i += 1;
      } else {
        append(match.groups[template.slice(i + 2, close)] ?? "");
        i = close + 1;
      }
    } else {
      append("$");
      i += 1;
    }
  }
  return out;
}

function tooMany(): never {
  return fail("TOO_MANY_MATCHES", `The pattern found more than ${MAX_MATCHES} matches. Use a more specific pattern or a shorter text.`);
}

export function regexReplace(prepared: Prepared, input: string, replacement: string, all: boolean) {
  checkInput(prepared, input);
  const re = new RegExp(prepared.pattern, all ? `${prepared.flags}g` : prepared.flags);
  let out = "";
  let last = 0;
  let count = 0;
  for (;;) {
    const match = re.exec(input);
    if (match === null) break;
    count += 1;
    if (count > MAX_MATCHES) tooMany();
    out += input.slice(last, match.index) + expand(replacement, match, input);
    if (out.length > MAX_OUTPUT_LENGTH) {
      fail("OUTPUT_TOO_LARGE", `The result would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units. Use a shorter replacement or a shorter text.`);
    }
    last = match.index + match[0].length;
    if (!all) break;
    if (match[0].length === 0) re.lastIndex = advance(input, re.lastIndex);
  }
  out += input.slice(last);
  if (out.length > MAX_OUTPUT_LENGTH) {
    fail("OUTPUT_TOO_LARGE", `The result would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units. Use a shorter replacement or a shorter text.`);
  }
  return { text: out, count };
}

export function regexExtract(prepared: Prepared, input: string, all: boolean, group: number, groupName: string | null) {
  checkInput(prepared, input);
  const re = new RegExp(prepared.pattern, all ? `${prepared.flags}g` : prepared.flags);
  const items: string[] = [];
  let matched = 0;
  let total = 0;
  for (;;) {
    const match = re.exec(input);
    if (match === null) break;
    matched += 1;
    if (matched > MAX_MATCHES) tooMany();
    const value = groupName !== null ? match.groups?.[groupName] : match[group];
    if (value !== undefined) {
      total += value.length;
      if (total > MAX_OUTPUT_LENGTH) {
        fail("OUTPUT_TOO_LARGE", `The extracted values would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units in total. Use a more specific pattern or a shorter text.`);
      }
      items.push(value);
    }
    if (!all) break;
    if (match[0].length === 0) re.lastIndex = advance(input, re.lastIndex);
  }
  return { items, matched };
}

export function regexSplit(prepared: Prepared, input: string, limit: number): string[] {
  checkInput(prepared, input);
  const re = new RegExp(prepared.pattern, `${prepared.flags}g`);
  const parts: string[] = [];
  let last = 0;
  let from = 0;
  while (from <= input.length) {
    re.lastIndex = from;
    const match = re.exec(input);
    if (match === null) break;
    const end = match.index + match[0].length;
    if (match[0].length === 0 && (match.index === 0 || match.index >= input.length || match.index === last)) {
      from = advance(input, match.index);
      continue;
    }
    if (limit > 0 && parts.length >= limit - 1) break;
    parts.push(input.slice(last, match.index));
    if (parts.length > MAX_MATCHES) tooMany();
    last = end;
    from = match[0].length === 0 ? advance(input, end) : end;
  }
  parts.push(input.slice(last));
  return parts;
}
