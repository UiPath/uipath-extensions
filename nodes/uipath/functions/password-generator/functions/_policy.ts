import { FunctionError } from "@uipath/coded-functions-js-sdk";

export const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const LOWER = "abcdefghijklmnopqrstuvwxyz";
export const DIGITS = "0123456789";
export const DEFAULT_SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?";
export const AMBIGUOUS = "0Oo1lI|";

export const DEFAULT_LENGTH = 16;
export const MAX_LENGTH = 128;
export const MAX_COUNT = 100;

export interface PolicyInput {
  length?: number;
  count?: number;
  uppercase?: boolean;
  lowercase?: boolean;
  digits?: boolean;
  symbols?: boolean;
  minUppercase?: number;
  minLowercase?: number;
  minDigits?: number;
  minSymbols?: number;
  customSymbols?: string;
  excludeAmbiguous?: boolean;
  excludeCharacters?: string;
  noRepeatedCharacters?: boolean;
  startWithLetter?: boolean;
}

export interface CharClass {
  name: string;
  letter: boolean;
  pool: string[];
  min: number;
}

export interface Policy {
  length: number;
  count: number;
  classes: CharClass[];
  union: string[];
  letters: Set<string>;
  noRepeat: boolean;
  startWithLetter: boolean;
  extraLetterSlot: boolean;
}

function fail(code: string, message: string): never {
  throw new FunctionError(message, { errorCode: code });
}

function intOption(value: number | undefined, field: string, fallback: number, min: number, max: number): number {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < min || n > max) {
    fail("INVALID_POLICY", `${field} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

function chars(text: string): string[] {
  return [...new Set(Array.from(text))];
}

const NOT_A_SYMBOL = /[\p{L}\p{N}\p{M}\p{Z}\p{C}]/u;

function symbolSet(custom: string | undefined, enabled: boolean): string {
  if (custom === undefined || custom === "") return DEFAULT_SYMBOLS;
  if (!enabled) fail("INVALID_POLICY", "customSymbols is set but symbols is false.");
  const bad = Array.from(custom).find((c) => NOT_A_SYMBOL.test(c));
  if (bad !== undefined) {
    fail("INVALID_POLICY", "customSymbols may hold only symbols. Letters, digits, spaces and control characters are not allowed.");
  }
  return custom;
}

export function resolvePolicy(input: PolicyInput): Policy {
  const length = intOption(input.length, "length", DEFAULT_LENGTH, 1, MAX_LENGTH);
  const count = intOption(input.count, "count", 1, 1, MAX_COUNT);
  const noRepeat = input.noRepeatedCharacters === true;
  const startWithLetter = input.startWithLetter === true;

  const excluded = new Set(Array.from(input.excludeCharacters ?? ""));
  if (input.excludeAmbiguous === true) for (const c of AMBIGUOUS) excluded.add(c);

  const symbolsEnabled = input.symbols !== false;
  const specs = [
    { name: "uppercase", letter: true, enabled: input.uppercase !== false, chars: UPPER, min: input.minUppercase, field: "minUppercase" },
    { name: "lowercase", letter: true, enabled: input.lowercase !== false, chars: LOWER, min: input.minLowercase, field: "minLowercase" },
    { name: "digits", letter: false, enabled: input.digits !== false, chars: DIGITS, min: input.minDigits, field: "minDigits" },
    { name: "symbols", letter: false, enabled: symbolsEnabled, chars: symbolSet(input.customSymbols, symbolsEnabled), min: input.minSymbols, field: "minSymbols" },
  ];

  const classes: CharClass[] = [];
  for (const spec of specs) {
    const explicitMin = spec.min === undefined ? undefined : intOption(spec.min, spec.field, 0, 0, MAX_LENGTH);
    if (!spec.enabled) {
      if (explicitMin) fail("INVALID_POLICY", `${spec.field} is ${explicitMin} but ${spec.name} is turned off.`);
      continue;
    }
    const pool = chars(spec.chars).filter((c) => !excluded.has(c));
    if (pool.length === 0) {
      if (explicitMin) fail("IMPOSSIBLE_POLICY", `${spec.field} is ${explicitMin} but every ${spec.name} character is excluded.`);
      continue;
    }
    classes.push({ name: spec.name, letter: spec.letter, pool, min: explicitMin ?? 1 });
  }

  const union = classes.flatMap((c) => c.pool);
  if (union.length === 0) fail("IMPOSSIBLE_POLICY", "No characters are left to choose from. Turn on a character class or exclude fewer characters.");

  const letters = new Set(classes.filter((c) => c.letter).flatMap((c) => c.pool));
  if (startWithLetter && letters.size === 0) {
    fail("IMPOSSIBLE_POLICY", "startWithLetter needs uppercase or lowercase letters, but none are available.");
  }

  const letterMin = classes.filter((c) => c.letter).reduce((sum, c) => sum + c.min, 0);
  const extraLetterSlot = startWithLetter && letterMin === 0;
  const required = classes.reduce((sum, c) => sum + c.min, 0) + (extraLetterSlot ? 1 : 0);
  if (required > length) {
    fail(
      "IMPOSSIBLE_POLICY",
      `The minimum counts need ${required} characters${extraLetterSlot ? " (including the leading letter)" : ""}, but length is ${length}.`,
    );
  }

  if (noRepeat) {
    if (length > union.length) {
      fail("IMPOSSIBLE_POLICY", `length is ${length} but only ${union.length} different characters are available, so none can be repeated.`);
    }
    for (const c of classes) {
      if (c.min > c.pool.length) {
        fail("IMPOSSIBLE_POLICY", `The minimum for ${c.name} is ${c.min} but only ${c.pool.length} different ${c.name} characters are available, so none can be repeated.`);
      }
    }
  }

  return { length, count, classes, union, letters, noRepeat, startWithLetter, extraLetterSlot };
}

export function entropyBits(policy: Policy): number {
  let bits = 0;
  for (let i = 0; i < policy.length; i++) {
    const free = policy.noRepeat ? policy.union.length - i : policy.union.length;
    const choices = i === 0 && policy.startWithLetter ? policy.letters.size : free;
    bits += Math.log2(choices);
  }
  return Math.round(bits * 10) / 10;
}
