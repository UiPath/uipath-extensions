import type { RandomInt } from "../functions/_generate.ts";
import type { PolicyInput } from "../functions/_policy.ts";

export function seeded(seed: number): RandomInt {
  let a = seed >>> 0;
  return (max) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

export function violations(input: PolicyInput, password: string): string[] {
  const found: string[] = [];
  const chars = Array.from(password);
  const length = input.length ?? 16;
  if (chars.length !== length) found.push(`length ${chars.length} is not ${length}`);

  const classes = [
    { name: "uppercase", on: input.uppercase !== false, re: /[A-Z]/g, min: input.minUppercase },
    { name: "lowercase", on: input.lowercase !== false, re: /[a-z]/g, min: input.minLowercase },
    { name: "digits", on: input.digits !== false, re: /[0-9]/g, min: input.minDigits },
  ];
  for (const c of classes) {
    const n = count(password, c.re);
    if (!c.on && n > 0) found.push(`${c.name} is off but ${n} present`);
    if (c.on && n < (c.min ?? 1)) found.push(`${c.name} ${n} is below the minimum`);
  }
  const letterOrDigit = count(password, /[A-Za-z0-9]/g);
  const symbols = chars.length - letterOrDigit;
  if (input.symbols === false && symbols > 0) found.push("symbols are off but present");
  if (input.symbols !== false && symbols < (input.minSymbols ?? 1)) found.push(`symbols ${symbols} is below the minimum`);

  for (const c of Array.from(input.excludeCharacters ?? "")) if (password.includes(c)) found.push(`excluded ${c} present`);
  if (input.excludeAmbiguous && /[0Oo1lI|]/.test(password)) found.push("ambiguous character present");
  if (input.noRepeatedCharacters && new Set(chars).size !== chars.length) found.push("a character repeats");
  if (input.startWithLetter && !/^[A-Za-z]/.test(password)) found.push("does not start with a letter");
  if (input.customSymbols) {
    const allowed = new Set(Array.from(input.customSymbols));
    for (const c of chars) if (!/[A-Za-z0-9]/.test(c) && !allowed.has(c)) found.push(`${c} is not in customSymbols`);
  }
  return found;
}
