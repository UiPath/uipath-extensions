import {
  EAST_ASIAN,
  normalize,
  normalizeDoi,
  type Reference,
  type Source,
  surname,
  type WorkRecord,
} from "./_match.ts";

export type CallKind = "doi" | "search" | "author_search";
export type CallStatus = "ok" | "not_found" | "error";

export interface Call {
  source: Source;
  call: CallKind;
  status: CallStatus;
  detail: string;
  records: WorkRecord[];
  budgetSpent?: boolean;
  keyRejected?: boolean;
}

export interface Access {
  contactEmail?: string;
  openAlexApiKey?: string;
  deadline: number;
  now: () => number;
  openAlexBudgetUsd?: number;
}

const OPENALEX_COST_USD: Record<CallKind, number> = {
  doi: 0,
  search: 0.001,
  author_search: 0.001,
};
const BUDGET_SPENT =
  "OpenAlex daily budget spent; pass openAlexApiKey or retry after midnight UTC";

const CALL_TIMEOUT_MS = 8_000;
const MIN_CALL_MS = 1_500;
const ROWS = 5;
const CROSSREF_SELECT =
  "DOI,title,subtitle,original-title,author,issued,container-title,type";
const OPENALEX_SELECT =
  "id,doi,display_name,publication_year,authorships,primary_location,type";
const KEYWORD_STOP = new Set([
  "with",
  "from",
  "into",
  "using",
  "towards",
  "toward",
  "through",
  "their",
  "about",
  "based",
  "study",
  "analysis",
]);

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
const first = (value: unknown): string =>
  Array.isArray(value) ? text(value[0]) : text(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

function dateYear(value: unknown): number {
  const year = Number(list(list(record(value)["date-parts"])[0])[0]);
  return Number.isInteger(year) && year > 0 ? year : 0;
}

export function fromCrossref(item: unknown): WorkRecord | undefined {
  const work = record(item);
  const title = first(work.title);
  if (!title) return undefined;
  const subtitle = first(work.subtitle);
  const altTitles = [
    ...(subtitle ? [`${title}: ${subtitle}`] : []),
    ...list(work.title).slice(1).map(text),
    ...list(work["original-title"]).map(text),
  ].filter(Boolean);
  const authors = list(work.author)
    .map((author) => {
      const entry = record(author);
      const family = text(entry.family);
      if (!family) return text(entry.name);
      return EAST_ASIAN.test(family)
        ? `${family}${text(entry.given)}`
        : `${text(entry.given)} ${family}`.trim();
    })
    .filter(Boolean);
  return {
    source: "crossref",
    doi: normalizeDoi(text(work.DOI)),
    title,
    altTitles,
    authors,
    year: dateYear(work.issued),
    venue: first(work["container-title"]),
  };
}

export function fromOpenAlex(item: unknown): WorkRecord | undefined {
  const work = record(item);
  const title = text(work.display_name);
  if (!title) return undefined;
  const year = Number(work.publication_year);
  const location = record(work.primary_location);
  const authors = list(work.authorships)
    .map((authorship) => {
      const entry = record(authorship);
      return (
        text(record(entry.author).display_name) || text(entry.raw_author_name)
      );
    })
    .filter(Boolean);
  return {
    source: "openalex",
    doi: normalizeDoi(text(work.doi)),
    title,
    altTitles: [],
    authors,
    year: Number.isInteger(year) && year > 0 ? year : 0,
    venue:
      text(record(location.source).display_name) ||
      text(location.raw_source_name),
  };
}

function doiPath(doi: string): string {
  return doi
    .split("/")
    .map((part) =>
      part === "." || part === ".."
        ? part.replaceAll(".", "%2E")
        : encodeURIComponent(part),
    )
    .join("/");
}

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return search.toString();
}

function headers(access: Access): Record<string, string> {
  const contact = access.contactEmail?.trim();
  return {
    Accept: "application/json",
    "User-Agent": contact
      ? `uipath-verify-citation/1.0 (mailto:${contact})`
      : "uipath-verify-citation/1.0",
  };
}

function signal(access: Access): AbortSignal | undefined {
  const left = access.deadline - access.now();
  return left < MIN_CALL_MS
    ? undefined
    : AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left));
}

function failure(source: Source, call: CallKind, detail: string): Call {
  return { source, call, status: "error", detail, records: [] };
}

function remainingUsd(response: Response): number | undefined {
  const value = Number.parseFloat(
    response.headers.get("x-ratelimit-remaining-usd") ?? "",
  );
  return Number.isFinite(value) ? value : undefined;
}

async function finish(
  source: Source,
  call: CallKind,
  response: Response,
  parse: (body: unknown) => WorkRecord[] | undefined,
  access: Access,
): Promise<Call> {
  const budget = source === "openalex" ? remainingUsd(response) : undefined;
  if (budget !== undefined) access.openAlexBudgetUsd = budget;
  if (response.status === 404) {
    await response.body?.cancel();
    return {
      source,
      call,
      status: "not_found",
      detail: "HTTP 404",
      records: [],
    };
  }
  if (!response.ok) {
    await response.body?.cancel();
    const retry = response.headers.get("retry-after");
    if (
      source === "openalex" &&
      (response.status === 401 || response.status === 403) &&
      access.openAlexApiKey?.trim()
    ) {
      return {
        ...failure(
          source,
          call,
          `HTTP ${response.status}, OpenAlex rejected openAlexApiKey; check the key`,
        ),
        keyRejected: true,
      };
    }
    if (
      response.status === 429 &&
      budget !== undefined &&
      budget < Math.max(OPENALEX_COST_USD[call], Number.MIN_VALUE)
    ) {
      return {
        ...failure(source, call, `HTTP 429, ${BUDGET_SPENT}`),
        budgetSpent: true,
      };
    }
    return failure(
      source,
      call,
      `HTTP ${response.status}${retry ? `, retry after ${retry} s` : ""}`,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return failure(source, call, "response was not JSON");
  }
  const records = parse(body);
  if (records === undefined) {
    return failure(source, call, `HTTP ${response.status}, record unusable`);
  }
  const detail = `HTTP ${response.status}${budget !== undefined ? `, $${budget} of daily budget left` : ""}`;
  return {
    source,
    call,
    status: records.length > 0 ? "ok" : "not_found",
    detail,
    records,
  };
}

function errorDetail(error: unknown): string {
  if (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  )
    return "timed out";
  return `network error: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`;
}

async function crossref(
  call: CallKind,
  path: string,
  access: Access,
  parse: (body: unknown) => WorkRecord[] | undefined,
): Promise<Call> {
  const abort = signal(access);
  if (!abort) return failure("crossref", call, "skipped: time budget spent");
  try {
    const response = await fetch(`https://api.crossref.org/${path}`, {
      headers: headers(access),
      signal: abort,
    });
    return await finish("crossref", call, response, parse, access);
  } catch (error) {
    return failure("crossref", call, errorDetail(error));
  }
}

async function openAlex(
  call: CallKind,
  path: string,
  access: Access,
  parse: (body: unknown) => WorkRecord[] | undefined,
): Promise<Call> {
  const cost = OPENALEX_COST_USD[call];
  if (
    access.openAlexBudgetUsd !== undefined &&
    cost > 0 &&
    access.openAlexBudgetUsd < cost
  ) {
    return {
      ...failure("openalex", call, `skipped: ${BUDGET_SPENT}`),
      budgetSpent: true,
    };
  }
  const abort = signal(access);
  if (!abort) return failure("openalex", call, "skipped: time budget spent");
  try {
    const response = await fetch(`https://api.openalex.org/${path}`, {
      headers: headers(access),
      signal: abort,
    });
    return await finish("openalex", call, response, parse, access);
  } catch (error) {
    return failure("openalex", call, errorDetail(error));
  }
}

const one =
  (from: (item: unknown) => WorkRecord | undefined) =>
  (body: unknown): WorkRecord[] | undefined => {
    const work = from(record(body).message ?? body);
    return work ? [work] : undefined;
  };

const many =
  (from: (item: unknown) => WorkRecord | undefined) =>
  (body: unknown): WorkRecord[] | undefined => {
    const root = record(body);
    const items = record(root.message).items ?? root.results;
    if (!Array.isArray(items)) return undefined;
    return items
      .map(from)
      .filter((work): work is WorkRecord => work !== undefined);
  };

function yearRange(year: number | undefined): string | undefined {
  return year ? `publication_year:${year - 1}-${year + 1}` : undefined;
}

export function lookupCrossrefDoi(doi: string, access: Access): Promise<Call> {
  return crossref(
    "doi",
    `works/${doiPath(doi)}?${query({ mailto: access.contactEmail?.trim() })}`,
    access,
    one(fromCrossref),
  );
}

export function lookupOpenAlexDoi(doi: string, access: Access): Promise<Call> {
  const params = query({
    select: OPENALEX_SELECT,
    api_key: access.openAlexApiKey?.trim(),
  });
  return openAlex(
    "doi",
    `works/doi:${doiPath(doi)}?${params}`,
    access,
    one(fromOpenAlex),
  );
}

export function bibliographic(reference: Reference): string {
  const names = (reference.authors ?? [])
    .slice(0, 3)
    .map(surname)
    .filter(Boolean);
  return [
    reference.title.trim(),
    ...names,
    reference.year ? String(reference.year) : "",
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 500);
}

export function searchCrossref(
  reference: Reference,
  access: Access,
): Promise<Call> | undefined {
  if (!normalize(reference.title)) return undefined;
  const params = query({
    "query.bibliographic": bibliographic(reference),
    rows: String(ROWS),
    select: CROSSREF_SELECT,
    mailto: access.contactEmail?.trim(),
  });
  return crossref("search", `works?${params}`, access, many(fromCrossref));
}

export function searchOpenAlex(
  reference: Reference,
  access: Access,
): Promise<Call> | undefined {
  const term = normalize(reference.title).slice(0, 300).trim();
  if (!term) return undefined;
  const params = query({
    search: term,
    filter: yearRange(reference.year),
    per_page: String(ROWS),
    select: OPENALEX_SELECT,
    api_key: access.openAlexApiKey?.trim(),
  });
  return openAlex("search", `works?${params}`, access, many(fromOpenAlex));
}

export function keywords(title: string, count = 2): string[] {
  const words = [...new Set(normalize(title).split(" "))].filter(
    (word) =>
      word.length >= 4 && !KEYWORD_STOP.has(word) && !/^\d+$/.test(word),
  );
  return words.sort((a, b) => b.length - a.length).slice(0, count);
}

export function authorAnchoredFilter(reference: Reference): string | undefined {
  const author = surname(reference.authors?.[0] ?? "");
  const words = keywords(reference.title);
  if (!author || words.length === 0) return undefined;
  return [
    `raw_author_name.search:${author}`,
    yearRange(reference.year),
    `title.search:${words.join(" ")}`,
  ]
    .filter(Boolean)
    .join(",");
}

export function searchOpenAlexByAuthor(
  reference: Reference,
  access: Access,
): Promise<Call> | undefined {
  const filter = authorAnchoredFilter(reference);
  if (!filter) return undefined;
  const params = query({
    filter,
    per_page: String(ROWS),
    select: OPENALEX_SELECT,
    api_key: access.openAlexApiKey?.trim(),
  });
  return openAlex(
    "author_search",
    `works?${params}`,
    access,
    many(fromOpenAlex),
  );
}
