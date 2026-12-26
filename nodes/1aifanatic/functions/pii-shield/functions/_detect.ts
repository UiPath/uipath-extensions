import { type CountryCode, findPhoneNumbersInText } from "libphonenumber-js";

export const TYPES = [
  "EMAIL",
  "IBAN",
  "CARD",
  "US_SSN",
  "ACCOUNT_NUMBER",
  "PHONE",
] as const;
export type PiiType = (typeof TYPES)[number];

export interface Finding {
  type: PiiType;
  start: number;
  end: number;
}

interface Group {
  start: number;
  end: number;
  text: string;
}

function groupsOf(run: RegExpMatchArray, part: RegExp): Group[] {
  const offset = run.index ?? 0;
  return [...run[0].matchAll(part)].map((g) => ({
    start: offset + (g.index ?? 0),
    end: offset + (g.index ?? 0) + g[0].length,
    text: g[0],
  }));
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const EMAIL =
  /(?<![\w.%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9_%+-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![\w-])/g;

function emails(text: string): Finding[] {
  return [...text.matchAll(EMAIL)].map((m) => ({
    type: "EMAIL",
    start: m.index,
    end: m.index + m[0].length,
  }));
}

// Visa, Mastercard (51-55 and 2221-2720), American Express, Diners Club, Discover, JCB and UnionPay.
const CARD_PREFIX =
  /^(?:4|5[1-5]|2(?:22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720)|3[47]|30[0-5]|3[68]|6011|64[4-9]|65|35(?:2[89]|[3-8]\d)|62)/;
const DIGIT_RUN = /(?<!\d)\d+(?:[ -]\d+)*/g;

// A card is one group of digits or several groups split by single spaces or hyphens. A group is
// never split, so a longer reference number cannot hide a card, and the longest valid span wins.
function cards(text: string): Finding[] {
  const found: Finding[] = [];
  for (const run of text.matchAll(DIGIT_RUN)) {
    const groups = groupsOf(run, /\d+/g);
    let i = 0;
    while (i < groups.length) {
      let end = -1;
      for (let j = Math.min(groups.length - 1, i + 18); j >= i; j--) {
        const candidate = groups
          .slice(i, j + 1)
          .map((g) => g.text)
          .join("");
        if (candidate.length > 19) continue;
        if (candidate.length < 13) break;
        if (CARD_PREFIX.test(candidate) && luhn(candidate)) {
          end = j;
          break;
        }
      }
      if (end < 0) {
        i++;
        continue;
      }
      found.push({
        type: "CARD",
        start: groups[i].start,
        end: groups[end].end,
      });
      i = end + 1;
    }
  }
  return found;
}

function ibanChecks(iban: string): boolean {
  const check = iban.slice(2, 4);
  if (check === "00" || check === "01" || check === "99") return false;
  let rest = 0;
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    const value = ch >= "A" ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48;
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

const IBAN_RUN = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}[A-Z0-9]*(?: [A-Z0-9]+)*/g;

// An IBAN is written in capitals, either in one piece or in groups of four with a shorter last group.
function ibans(text: string): Finding[] {
  const found: Finding[] = [];
  for (const run of text.matchAll(IBAN_RUN)) {
    const groups = groupsOf(run, /[A-Z0-9]+/g);
    let i = 0;
    while (i < groups.length) {
      let end = -1;
      const head = groups[i].text;
      if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(head) && ibanChecks(head)) {
        end = i;
      } else if (/^[A-Z]{2}\d{2}$/.test(head)) {
        for (let j = Math.min(groups.length - 1, i + 8); j > i; j--) {
          const parts = groups.slice(i, j + 1).map((g) => g.text);
          const middleOk = parts.slice(1, -1).every((p) => p.length === 4);
          const lastOk = parts[parts.length - 1].length <= 4;
          const candidate = parts.join("");
          if (
            middleOk &&
            lastOk &&
            candidate.length >= 15 &&
            candidate.length <= 34 &&
            ibanChecks(candidate)
          ) {
            end = j;
            break;
          }
        }
      }
      if (end < 0) {
        i++;
        continue;
      }
      found.push({
        type: "IBAN",
        start: groups[i].start,
        end: groups[end].end,
      });
      i = end + 1;
    }
  }
  return found;
}

function ssnOk(area: string, group: string, serial: string): boolean {
  return (
    area !== "000" &&
    area !== "666" &&
    area[0] !== "9" &&
    group !== "00" &&
    serial !== "0000"
  );
}

const SSN = /(?<![\d-])(\d{3})([- ])(\d{2})\2(\d{4})(?![\d-])/g;
const SSN_LABELLED =
  /\b(?:ssn|ss#|social security(?: (?:number|no\.?|#))?)(?:\s+(?:is|was))?\s*(?:[:#.-]\s*)?(\d{9})(?!\d)/dgi;

function ssns(text: string): Finding[] {
  const found: Finding[] = [];
  for (const m of text.matchAll(SSN)) {
    if (ssnOk(m[1], m[3], m[4])) {
      found.push({
        type: "US_SSN",
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }
  for (const m of text.matchAll(SSN_LABELLED)) {
    const digits = m[1];
    const [start, end] = m.indices?.[1] ?? [0, 0];
    if (ssnOk(digits.slice(0, 3), digits.slice(3, 5), digits.slice(5))) {
      found.push({ type: "US_SSN", start, end });
    }
  }
  return found;
}

const ACCOUNT =
  /\b(?:account|acct|a\/c)(\s+(?:number|num|no\.?)|\s*#)?(?:\s+(?:is|was|(ending in|ends in|ending with)))?\s*(?:[:#.]\s*)?(\d(?:[ -]?\d){3,16})(?!\d)/dgi;

function accounts(text: string): Finding[] {
  const found: Finding[] = [];
  for (const m of text.matchAll(ACCOUNT)) {
    const [, numberWord, ending, digits] = m;
    // After a bare "account", four or five digits are often a year or an amount.
    if (!numberWord && !ending && digits.replace(/\D/g, "").length < 6) {
      continue;
    }
    const [start, end] = m.indices?.[3] ?? [0, 0];
    found.push({ type: "ACCOUNT_NUMBER", start, end });
  }
  return found;
}

function phones(text: string, defaultCountry: CountryCode): Finding[] {
  return findPhoneNumbersInText(text, { defaultCountry }).map((m) => ({
    type: "PHONE",
    start: m.startsAt,
    end: m.endsAt,
  }));
}

export function detect(
  text: string,
  types: ReadonlySet<PiiType>,
  defaultCountry: CountryCode,
): Finding[] {
  const finders: [PiiType, () => Finding[]][] = [
    ["EMAIL", () => emails(text)],
    ["IBAN", () => ibans(text)],
    ["CARD", () => cards(text)],
    ["US_SSN", () => ssns(text)],
    ["ACCOUNT_NUMBER", () => accounts(text)],
    ["PHONE", () => phones(text, defaultCountry)],
  ];
  const taken = new Uint8Array(text.length);
  const kept: Finding[] = [];
  for (const [type, find] of finders) {
    if (!types.has(type)) continue;
    for (const finding of find()) {
      if (taken.subarray(finding.start, finding.end).includes(1)) continue;
      taken.fill(1, finding.start, finding.end);
      kept.push(finding);
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}

// Numbers of eight digits or more keep their last four digits. An IBAN keeps its country code and
// its last four characters. An email keeps the first character of its local part and its domain.
export function mask(type: PiiType, value: string): string {
  if (type === "EMAIL") {
    const at = value.indexOf("@");
    return value[0] + "*".repeat(at - 1) + value.slice(at);
  }
  if (type === "IBAN") {
    const total = value.replace(/ /g, "").length;
    let seen = 0;
    return value.replace(/[A-Z0-9]/g, (ch) => {
      seen++;
      return seen <= 2 || seen > total - 4 ? ch : "*";
    });
  }
  const total = value.replace(/\D/g, "").length;
  const keep = total >= 8 ? 4 : 0;
  let seen = 0;
  return value.replace(/\d/g, (d) => {
    seen++;
    return seen > total - keep ? d : "*";
  });
}
