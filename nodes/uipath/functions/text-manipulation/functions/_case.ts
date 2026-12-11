import { fail } from "./_errors.ts";

export const CASE_TYPES = [
  "upper",
  "lower",
  "localeUpper",
  "localeLower",
  "capitalize",
  "title",
  "camel",
  "pascal",
  "kebab",
  "snake",
  "constant",
  "start",
] as const;

export type CaseType = (typeof CASE_TYPES)[number];

const UPPER = String.raw`(?:[\p{Lu}\p{Lt}]\p{M}*)`;
const LOWER = String.raw`(?:\p{Ll}\p{M}*)`;
const OTHER = String.raw`(?:[\p{Lo}\p{Lm}]\p{M}*)`;
const WORD = new RegExp(
  `${UPPER}+(?!${LOWER}|\\p{M})|${UPPER}?${LOWER}+|${UPPER}+|${OTHER}+|\\p{Nd}+|\\p{N}`,
  "gu",
);
const APOSTROPHES = /['‘’ʼ]/gu;
const TITLE_WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu;

export function splitWords(text: string): string[] {
  return text.replace(APOSTROPHES, "").match(WORD) ?? [];
}

function firstUpperRestLower(word: string): string {
  const first = String.fromCodePoint(word.codePointAt(0) ?? 0x20);
  const rest = word.slice(first.length);
  return first.toUpperCase() + rest.toLowerCase();
}

export function checkLocale(locale: string): string {
  try {
    const [canonical] = Intl.getCanonicalLocales(locale);
    if (canonical === undefined) throw new RangeError("empty");
    return canonical;
  } catch {
    fail("INVALID_LOCALE", `"${locale}" is not a valid BCP 47 language tag. Use a tag such as "tr", "de-DE" or "en-US".`);
  }
}

export function changeCase(text: string, type: CaseType, locale: string | undefined): string {
  switch (type) {
    case "upper":
      return text.toUpperCase();
    case "lower":
      return text.toLowerCase();
    case "localeUpper":
      return locale === undefined ? text.toLocaleUpperCase() : text.toLocaleUpperCase(checkLocale(locale));
    case "localeLower":
      return locale === undefined ? text.toLocaleLowerCase() : text.toLocaleLowerCase(checkLocale(locale));
    case "capitalize":
      return text === "" ? "" : firstUpperRestLower(text);
    case "title":
      return text.replace(TITLE_WORD, firstUpperRestLower);
    case "camel":
      return splitWords(text)
        .map((word, index) => (index === 0 ? word.toLowerCase() : firstUpperRestLower(word)))
        .join("");
    case "pascal":
      return splitWords(text).map(firstUpperRestLower).join("");
    case "kebab":
      return splitWords(text)
        .map((word) => word.toLowerCase())
        .join("-");
    case "snake":
      return splitWords(text)
        .map((word) => word.toLowerCase())
        .join("_");
    case "constant":
      return splitWords(text)
        .map((word) => word.toUpperCase())
        .join("_");
    case "start":
      return splitWords(text).map(firstUpperRestLower).join(" ");
  }
}
