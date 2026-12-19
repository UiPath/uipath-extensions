import { type Matcher, RE2JS, RE2JSException } from "re2js";
import { fail } from "./_errors.ts";
import { MAX_OUTPUT_LENGTH } from "./_text.ts";

export const MAX_PATTERN_LENGTH = 2_000;
export const MAX_MATCHES = 50_000;

const ALLOWED_FLAGS = "imsuvd";
// One search costs about the pattern's program size times the characters it scans.
const MAX_WORK = 50_000_000;
const MAX_PROGRAM_SIZE = 10_000;
const MAX_RUN_MS = 5_000;
const BACKREFERENCE = /(?:^|[^\\])(?:\\\\)*\\[1-9]/;
const PROPERTY = /(?<!\\)((?:\\\\)*)\\([pP])\{([^}]*)\}/g;
// RE2 knows general categories only by their short names and scripts only by their long names.
const GENERAL_CATEGORIES = new Map<string, string>([
  ["Letter", "L"], ["Cased_Letter", "LC"], ["Uppercase_Letter", "Lu"], ["Lowercase_Letter", "Ll"],
  ["Titlecase_Letter", "Lt"], ["Modifier_Letter", "Lm"], ["Other_Letter", "Lo"], ["Mark", "M"],
  ["Combining_Mark", "M"], ["Nonspacing_Mark", "Mn"], ["Spacing_Mark", "Mc"], ["Enclosing_Mark", "Me"],
  ["Number", "N"], ["Decimal_Number", "Nd"], ["digit", "Nd"], ["Letter_Number", "Nl"], ["Other_Number", "No"],
  ["Punctuation", "P"], ["punct", "P"], ["Connector_Punctuation", "Pc"], ["Dash_Punctuation", "Pd"],
  ["Open_Punctuation", "Ps"], ["Close_Punctuation", "Pe"], ["Initial_Punctuation", "Pi"],
  ["Final_Punctuation", "Pf"], ["Other_Punctuation", "Po"], ["Symbol", "S"], ["Math_Symbol", "Sm"],
  ["Currency_Symbol", "Sc"], ["Modifier_Symbol", "Sk"], ["Other_Symbol", "So"], ["Separator", "Z"],
  ["Space_Separator", "Zs"], ["Line_Separator", "Zl"], ["Paragraph_Separator", "Zp"], ["Other", "C"],
  ["Control", "Cc"], ["cntrl", "Cc"], ["Format", "Cf"], ["Surrogate", "Cs"], ["Private_Use", "Co"],
  ["Unassigned", "Cn"],
]);

function re2Properties(source: string): string {
  return source.replace(PROPERTY, (whole, run: string, kind: string, body: string) => {
    const [key, value] = body.includes("=") ? body.split("=", 2) : [undefined, body];
    let name: string | undefined;
    if (key === undefined) name = GENERAL_CATEGORIES.get(body);
    else if (key === "General_Category" || key === "gc") name = GENERAL_CATEGORIES.get(value ?? "") ?? value;
    else if (key === "Script" || key === "sc") name = value;
    return name === undefined ? whole : `${run}\\${kind}{${name}}`;
  });
}

function unsupported(reason: string): never {
  return fail(
    "UNSAFE_REGEX",
    `The regex pattern uses a feature this node does not run (${reason}). Patterns run on an engine that cannot backtrack, so backreferences (\\1, \\k<name>), lookaheads ((?=...), (?!...)), captures inside a lookbehind, repeat counts over 1000 and the class set syntax of the v flag are not supported. Unicode properties work for general categories (\\p{L}, \\p{Letter}), scripts by their full name (\\p{Script=Greek}) and some binary properties (\\p{Alphabetic}, \\p{White_Space}), but not for others such as \\p{ASCII} or \\p{ID_Start}, Script_Extensions or four-letter script codes. Rewrite the pattern without them, for example extract the text first and compare it in a later step.`,
  );
}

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

// User patterns run on RE2, which matches in linear time, so no pattern can backtrack.
export type Prepared = { re: RE2JS; names: string[] };
type Run = { prepared: Prepared; matcher: Matcher; input: string; deadline: number };

export function prepare(pattern: string, flags: string): Prepared {
  if (pattern === "") fail("INVALID_REGEX", "The regex pattern is empty. Write a pattern, or use a plain-text operation instead.");
  if (pattern.length > MAX_PATTERN_LENGTH) {
    fail("INVALID_REGEX", `The regex pattern has ${pattern.length} characters. The limit is ${MAX_PATTERN_LENGTH}.`);
  }
  let native: RegExp;
  try {
    native = new RegExp(pattern, flags);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail("INVALID_REGEX", `The regex pattern is not valid. ${reason}. Flags used: "${flags}" (the u flag is added when you give neither u nor v).`);
  }
  // The translation reads \8 and \9 as literal digits, so refuse every numbered backreference first.
  if (BACKREFERENCE.test(pattern)) unsupported("a numbered backreference");
  let re: RE2JS;
  try {
    re = RE2JS.compile(re2Properties(RE2JS.translateRegExp(native)), RE2JS.LOOKBEHINDS);
  } catch (error) {
    if (!(error instanceof RE2JSException)) throw error;
    unsupported(error.message);
  }
  // Compiling comes before this check. RE2's repeat limit of 1000 and the 2000-character pattern limit bound it:
  // the largest program, a{1000} repeated 285 times, takes about 125 ms and 150 MB of heap to build.
  if (re.programSize() > MAX_PROGRAM_SIZE) {
    fail(
      "INVALID_REGEX",
      `The regex pattern compiles to ${re.programSize()} steps. The limit is ${MAX_PROGRAM_SIZE}. Use smaller repeat counts, such as a{1,100} instead of a{1,1000}, or split the pattern.`,
    );
  }
  const names = Object.entries(re.namedGroups())
    .sort((a, b) => a[1] - b[1])
    .map(([name]) => name);
  return { re, names };
}

export function groupInfo(prepared: Prepared): { count: number; names: string[] } {
  return { count: prepared.re.groupCount(), names: prepared.names };
}

function start(prepared: Prepared, input: string): Run {
  const size = prepared.re.programSize();
  if (size * input.length > MAX_WORK) {
    fail(
      "INPUT_TOO_LARGE",
      `This regex pattern is too large to run on ${input.length} characters. A pattern of its size may run on text of up to ${Math.floor(MAX_WORK / size)} characters. Split the text first (for example by lines with the split operation), or use a shorter pattern.`,
    );
  }
  return { prepared, matcher: prepared.re.matcher(input), input, deadline: Date.now() + MAX_RUN_MS };
}

// A single search is bounded by MAX_WORK; the deadline bounds many searches that each scan to the end.
function execAt(run: Run, from: number): RegExpExecArray | null {
  const { prepared, matcher, input } = run;
  if (from > input.length) return null;
  if (Date.now() > run.deadline) {
    fail(
      "INPUT_TOO_LARGE",
      `The regex ran for more than ${MAX_RUN_MS / 1000} seconds on this text and was stopped. Split the text first, or use a pattern whose matches do not depend on the rest of the text, for example without a .* alternative.`,
    );
  }
  if (!matcher.find(from)) return null;
  const values: (string | undefined)[] = [];
  for (let i = 0; i <= prepared.re.groupCount(); i += 1) values.push(matcher.group(i) ?? undefined);
  let groups: Record<string, string | undefined> | undefined;
  if (prepared.names.length > 0) {
    groups = Object.create(null) as Record<string, string | undefined>;
    for (const name of prepared.names) groups[name] = matcher.group(name) ?? undefined;
  }
  return Object.assign(values, { index: matcher.start(), input, groups }) as unknown as RegExpExecArray;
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
  const run = start(prepared, input);
  let out = "";
  let last = 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const match = execAt(run, from);
    if (match === null) break;
    count += 1;
    if (count > MAX_MATCHES) tooMany();
    out += input.slice(last, match.index) + expand(replacement, match, input);
    if (out.length > MAX_OUTPUT_LENGTH) {
      fail("OUTPUT_TOO_LARGE", `The result would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units. Use a shorter replacement or a shorter text.`);
    }
    last = match.index + match[0].length;
    if (!all) break;
    from = match[0].length === 0 ? advance(input, last) : last;
  }
  out += input.slice(last);
  if (out.length > MAX_OUTPUT_LENGTH) {
    fail("OUTPUT_TOO_LARGE", `The result would pass ${MAX_OUTPUT_LENGTH} UTF-16 code units. Use a shorter replacement or a shorter text.`);
  }
  return { text: out, count };
}

export function regexExtract(prepared: Prepared, input: string, all: boolean, group: number, groupName: string | null) {
  const run = start(prepared, input);
  const items: string[] = [];
  let matched = 0;
  let total = 0;
  let from = 0;
  for (;;) {
    const match = execAt(run, from);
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
    const end = match.index + match[0].length;
    from = match[0].length === 0 ? advance(input, end) : end;
  }
  return { items, matched };
}

export function regexSplit(prepared: Prepared, input: string, limit: number): string[] {
  const run = start(prepared, input);
  const parts: string[] = [];
  let last = 0;
  let from = 0;
  while (from <= input.length) {
    const match = execAt(run, from);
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
