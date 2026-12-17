export type Verdict = "verified" | "mismatch" | "not_found" | "unverifiable";
export type FieldStatus = "match" | "partial" | "mismatch" | "unknown";
export type Source = "crossref" | "openalex";

export interface Reference {
  title: string;
  doi?: string;
  authors?: string[];
  year?: number;
  venue?: string;
}

export interface WorkRecord {
  source: Source;
  doi: string;
  title: string;
  altTitles: string[];
  authors: string[];
  year: number;
  venue: string;
}

export interface FieldScore {
  field: "title" | "authors" | "year" | "venue" | "doi";
  status: FieldStatus;
  score: number;
  claimed: string;
  found: string;
}

export interface Scored {
  record: WorkRecord;
  fields: FieldScore[];
  total: number;
}

export const TITLE_MATCH = 0.9;
export const TITLE_CLOSE = 0.8;
export const AUTHOR_MATCH = 0.5;
export const YEAR_BAND = 1;

const ABBREVIATIONS = new Map([
  ["net", "network"],
  ["info", "information"],
  ["intl", "international"],
  ["eval", "evaluation"],
]);
const ET_AL = /^(?:et\.?\s*al\.?|others|and others)$/i;
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);
const PARTICLES = new Set([
  "van",
  "von",
  "der",
  "den",
  "de",
  "del",
  "della",
  "da",
  "di",
  "du",
  "la",
  "le",
  "bin",
  "ibn",
]);
const STOP = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "and",
  "in",
  "on",
  "to",
  "with",
  "by",
  "at",
  "from",
  "via",
  "as",
  "into",
  "its",
  "is",
  "are",
  "proceedings",
  "conference",
  "journal",
  "international",
  "annual",
  "transactions",
  "advances",
  "workshop",
  "symposium",
]);

const FOLD: Record<string, string> = {
  ł: "l",
  ø: "o",
  đ: "d",
  ı: "i",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  þ: "th",
};

export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/<[^>]+>/g, " ")
    .toLowerCase()
    .replace(/[łøđıßæœþ]/g, (letter) => FOLD[letter] ?? letter)
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function normalizeDoi(doi: string | undefined): string {
  if (!doi) return "";
  let text = decode(doi.trim())
    .replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/^[([<"']+/, "")
    .trim();
  for (;;) {
    const unbalanced =
      text.endsWith(")") &&
      (text.match(/\(/g)?.length ?? 0) < (text.match(/\)/g)?.length ?? 0);
    if (!/[.,;\]]$/.test(text) && !unbalanced) break;
    text = text.slice(0, -1);
  }
  return text.toLowerCase();
}

export function isDoi(doi: string): boolean {
  return (
    /^10\.\d{4,9}\/\S+$/.test(doi) &&
    !doi.split("/").some((part) => part === "." || part === "..")
  );
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
}

function ratio(a: string, b: string): number {
  const length = Math.max(a.length, b.length);
  return length === 0 ? 1 : 1 - levenshtein(a, b) / length;
}

function sortedTokens(text: string): string {
  return text.split(" ").filter(Boolean).sort().join(" ");
}

function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies"))
    return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss"))
    return token.slice(0, -1);
  return token;
}

function sameToken(a: string, b: string): boolean {
  if (a === b) return true;
  const x = stem(a);
  const y = stem(b);
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (ABBREVIATIONS.get(short) === long) return true;
  if (short.length >= 4 && long.startsWith(short) && !/\d/.test(long))
    return true;
  return short.length >= 6 && ratio(x, y) >= 0.85;
}

function tokenDice(a: string, b: string): number {
  const left = a.split(" ").filter(Boolean);
  const right = b.split(" ").filter(Boolean);
  if (left.length === 0 || right.length === 0) return 0;
  const used = new Array(right.length).fill(false);
  let hits = 0;
  for (const token of left) {
    const index = right.findIndex(
      (other, i) => !used[i] && sameToken(token, other),
    );
    if (index >= 0) {
      used[index] = true;
      hits++;
    }
  }
  return (2 * hits) / (left.length + right.length);
}

function mainTitle(title: string): string {
  const cut = title.search(/[:?.]\s/);
  return cut > 0 ? title.slice(0, cut) : title;
}

export function titleSimilarity(claimed: string, candidates: string[]): number {
  const a = normalize(claimed);
  const aMain = normalize(mainTitle(claimed));
  let best = 0;
  for (const raw of candidates) {
    const b = normalize(raw);
    if (!a || !b) continue;
    const bMain = normalize(mainTitle(raw));
    const scores = [
      ratio(a, b),
      ratio(sortedTokens(a), sortedTokens(b)),
      tokenDice(a, b),
    ];
    if (aMain !== a || bMain !== b) {
      const shorter = Math.min(aMain.length, bMain.length);
      const main = ratio(aMain, bMain);
      if (shorter >= 12)
        scores.push(
          aMain === a ? main * 0.95 : Math.min(main, TITLE_MATCH - 0.001),
        );
    }
    best = Math.max(best, ...scores);
  }
  return Math.round(best * 1000) / 1000;
}

const INITIALS = /^(?:\p{Lu}\.?){1,3}$/u;
const UPPER_WORD = /^[\p{Lu}'.-]{2,}$/u;

function lastName(text: string): string {
  const tokens = normalize(text)
    .split(" ")
    .filter((token) => token && !SUFFIXES.has(token));
  const words = tokens.filter((token) => token.length > 1);
  return words.length > 0
    ? words[words.length - 1]
    : (tokens[tokens.length - 1] ?? "");
}

interface Reading {
  surname: string;
  given?: string;
  givenIsInitials?: boolean;
  hint?: string[];
}

interface RecordAuthor {
  keys: string[];
  given: string[];
}

const VOWEL = /[AEIOUY]/;

function hintOf(text: string, initials = false): string[] {
  const tokens = normalize(text)
    .split(" ")
    .filter((token) => token && !SUFFIXES.has(token) && !PARTICLES.has(token));
  return initials ? tokens.join("").split("") : tokens;
}

function plain(text: string): Reading {
  const family = lastName(text);
  return {
    surname: family,
    hint: hintOf(text).filter((token) => token !== family),
  };
}

function readings(name: string): Reading[] {
  const text = name.trim();
  if (!text) return [];
  if (text.includes(",")) {
    const [family, ...given] = text.split(",");
    return [{ surname: normalize(family), hint: hintOf(given.join(" ")) }];
  }
  const raw = text.split(/\s+/);
  const first = raw[0];
  const rest = raw.slice(1).join(" ");
  if (
    raw.length > 1 &&
    UPPER_WORD.test(first) &&
    !first.includes(".") &&
    !UPPER_WORD.test(rest.replace(/\s+/g, "")) &&
    VOWEL.test(first)
  ) {
    if (first.replace(/[^\p{L}]/gu, "").length >= 3) {
      return [
        { surname: normalize(first), hint: hintOf(rest) },
        { surname: lastName(rest), given: first },
      ];
    }
    return [
      { ...plain(rest), hint: hintOf(first, true) },
      { surname: normalize(first), given: raw[1] },
    ];
  }
  const last = raw[raw.length - 1];
  if (raw.length < 2 || !INITIALS.test(last)) return [plain(text)];
  const remaining = raw.slice(0, -1).join(" ");
  const stripped = surname(remaining);
  const initials = hintOf(last, true);
  if (last.includes(".")) return [{ surname: stripped, hint: initials }];
  const previous = raw[raw.length - 2];
  const familyLast =
    UPPER_WORD.test(text.replace(/\s+/g, "")) ||
    UPPER_WORD.test(previous) ||
    previous.includes("-");
  if (familyLast) {
    return [
      { surname: normalize(last), hint: hintOf(remaining) },
      { surname: stripped, given: last, givenIsInitials: true },
    ];
  }
  return VOWEL.test(last)
    ? [
        { surname: stripped, hint: initials },
        { surname: normalize(last), given: remaining },
      ]
    : [{ surname: stripped, hint: initials }];
}

export function surname(name: string): string {
  return readings(name)[0]?.surname ?? "";
}

export const EAST_ASIAN =
  /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function keysOf(full: string): string[] {
  return [
    ...new Set(
      [
        full,
        full.replace(/ /g, ""),
        ...full.split(" ").filter((part) => !PARTICLES.has(part)),
      ].filter(Boolean),
    ),
  ];
}

function cjkKeys(name: string): string[] {
  const tokens = normalize(name).split(" ").filter(Boolean);
  return [...new Set([tokens.join(""), ...tokens])];
}

function recordAuthor(name: string): RecordAuthor {
  if (EAST_ASIAN.test(name)) return { keys: cjkKeys(name), given: [] };
  const family = surname(name);
  const familyTokens = new Set(family.split(" "));
  return {
    keys: keysOf(family),
    given: normalize(name)
      .split(" ")
      .filter(
        (token) =>
          token &&
          !familyTokens.has(token) &&
          !PARTICLES.has(token) &&
          !SUFFIXES.has(token),
      ),
  };
}

function hintAgrees(hint: string[], given: string[]): boolean {
  if (hint.length === 0 || given.length === 0) return true;
  return hint.some((claimed) =>
    given.some(
      (found) =>
        claimed === found ||
        ((claimed.length === 1 || found.length === 1) &&
          claimed[0] === found[0]) ||
        (Math.min(claimed.length, found.length) >= 3 &&
          (claimed.startsWith(found) || found.startsWith(claimed))),
    ),
  );
}

function givenAgrees(reading: Reading, author: RecordAuthor): boolean {
  if (!reading.given) return hintAgrees(reading.hint ?? [], author.given);
  const claimed = normalize(reading.given).split(" ")[0] ?? "";
  const given = author.given.filter((token) => token.length > 1);
  if (!claimed || given.length === 0) return false;
  if (reading.givenIsInitials) return given[0][0] === claimed[0];
  return given.some(
    (token) =>
      token === claimed || (claimed.length === 1 && token[0] === claimed[0]),
  );
}

function authorFound(claimed: string, found: RecordAuthor[]): boolean {
  if (EAST_ASIAN.test(claimed)) {
    const keys = cjkKeys(claimed);
    return found.some((author) =>
      keys.some((key) => author.keys.includes(key)),
    );
  }
  return readings(claimed).some((reading) => {
    const keys = keysOf(reading.surname);
    return found.some(
      (author) =>
        keys.some((key) => author.keys.includes(key)) &&
        givenAgrees(reading, author),
    );
  });
}

function yearStatus(claimed: number | undefined, found: number): FieldScore {
  if (!claimed || !found) {
    return {
      field: "year",
      status: "unknown",
      score: 0.5,
      claimed: claimed ? String(claimed) : "",
      found: found ? String(found) : "",
    };
  }
  const gap = Math.abs(claimed - found);
  const status: FieldStatus =
    gap === 0 ? "match" : gap <= YEAR_BAND ? "partial" : "mismatch";
  return {
    field: "year",
    status,
    score: gap === 0 ? 1 : gap <= YEAR_BAND ? 0.8 : 0,
    claimed: String(claimed),
    found: String(found),
  };
}

const ARTICLES = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "and",
  "in",
  "on",
  "to",
  "with",
  "by",
  "at",
]);

function acronyms(text: string): string[] {
  const words = normalize(text)
    .split(" ")
    .filter((word) => !/^\d+$/.test(word));
  const initials = (keep: (word: string) => boolean) =>
    words
      .filter(keep)
      .map((word) => word[0])
      .join("");
  return [
    initials((word) => !ARTICLES.has(word)),
    initials((word) => !STOP.has(word)),
  ];
}

function venueTokens(text: string): string[] {
  return normalize(text)
    .split(" ")
    .filter(
      (word) => word.length > 2 && !STOP.has(word) && !/^\d+$/.test(word),
    );
}

export function venueSimilarity(claimed: string, found: string): number {
  const a = normalize(claimed);
  const b = normalize(found);
  if (!a || !b) return 0;
  if (a === b || a.includes(b) || b.includes(a)) return 1;
  const compactA = a.replace(/ /g, "");
  const compactB = b.replace(/ /g, "");
  const short = (compact: string, other: string) =>
    compact.length >= 2 &&
    compact.length <= 8 &&
    acronyms(other).some((initials) => initials.includes(compact));
  if (short(compactA, found) || short(compactB, claimed)) return 1;
  const tokensA = venueTokens(claimed);
  const tokensB = new Set(venueTokens(found));
  if (tokensA.length === 0 || tokensB.size === 0) return ratio(a, b);
  const shared = tokensA.filter((token) => tokensB.has(token)).length;
  return Math.max(shared / Math.min(tokensA.length, tokensB.size), ratio(a, b));
}

export function scoreRecord(reference: Reference, record: WorkRecord): Scored {
  const fields: FieldScore[] = [];
  const title = titleSimilarity(reference.title, [
    record.title,
    ...record.altTitles,
  ]);
  fields.push({
    field: "title",
    status:
      title >= TITLE_MATCH
        ? "match"
        : title >= TITLE_CLOSE
          ? "partial"
          : "mismatch",
    score: title,
    claimed: reference.title,
    found: record.title,
  });

  const claimedAuthors = (reference.authors ?? [])
    .map((name) => name.trim())
    .filter((name) => name && !ET_AL.test(name));
  const foundAuthors = record.authors
    .filter((name) => !ET_AL.test(name.trim()))
    .map(recordAuthor)
    .filter((author) => author.keys.length > 0);
  if (claimedAuthors.length === 0 || foundAuthors.length === 0) {
    fields.push({
      field: "authors",
      status: "unknown",
      score: 0.5,
      claimed: claimedAuthors.join("; "),
      found: record.authors.slice(0, 10).join("; "),
    });
  } else {
    const hits = claimedAuthors.filter((name) =>
      authorFound(name, foundAuthors),
    ).length;
    const truncated =
      record.authors.some((name) => ET_AL.test(name.trim())) &&
      foundAuthors.length < claimedAuthors.length &&
      authorFound(claimedAuthors[0], foundAuthors.slice(0, 1));
    const overlap =
      Math.round(
        Math.min(
          1,
          hits / (truncated ? foundAuthors.length : claimedAuthors.length),
        ) * 1000,
      ) / 1000;
    fields.push({
      field: "authors",
      status:
        overlap === 1
          ? "match"
          : overlap >= AUTHOR_MATCH &&
              authorFound(claimedAuthors[0], foundAuthors)
            ? "partial"
            : "mismatch",
      score: overlap,
      claimed: claimedAuthors.join("; "),
      found: record.authors.slice(0, 10).join("; "),
    });
  }

  fields.push(yearStatus(reference.year, record.year));

  const venue = reference.venue?.trim() ?? "";
  if (!venue || !record.venue) {
    fields.push({
      field: "venue",
      status: "unknown",
      score: 0.5,
      claimed: venue,
      found: record.venue,
    });
  } else {
    const similarity =
      Math.round(venueSimilarity(venue, record.venue) * 1000) / 1000;
    fields.push({
      field: "venue",
      status:
        similarity >= 0.8
          ? "match"
          : similarity >= 0.5
            ? "partial"
            : "mismatch",
      score: similarity,
      claimed: venue,
      found: record.venue,
    });
  }

  const weight = { title: 0.6, authors: 0.25, year: 0.1, venue: 0.05, doi: 0 };
  const total = fields.reduce(
    (sum, field) => sum + weight[field.field] * field.score,
    0,
  );
  return { record, fields, total: Math.round(total * 1000) / 1000 };
}

export function field(scored: Scored, name: FieldScore["field"]): FieldScore {
  return scored.fields.find((item) => item.field === name) as FieldScore;
}

export function isSameWork(scored: Scored): boolean {
  return field(scored, "title").status === "match";
}

export function isNearMiss(scored: Scored): boolean {
  const authors = field(scored, "authors").status;
  return (
    field(scored, "title").status === "partial" &&
    (authors === "match" || authors === "partial")
  );
}

export function rank(reference: Reference, records: WorkRecord[]): Scored[] {
  const seen = new Set<string>();
  const scored: Scored[] = [];
  for (const record of records) {
    if (record.doi) {
      const key = `${record.source}:${record.doi}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    scored.push(scoreRecord(reference, record));
  }
  const order = (item: Scored) =>
    isSameWork(item) ? (disagreements(item).length === 0 ? 2 : 1) : 0;
  return scored.sort((a, b) => order(b) - order(a) || b.total - a.total);
}

export function disagreements(scored: Scored): FieldScore[] {
  return scored.fields.filter(
    (item) =>
      (item.status === "mismatch" && item.field !== "venue") ||
      (item.status === "partial" && item.field === "authors"),
  );
}
