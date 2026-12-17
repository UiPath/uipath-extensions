import {
  disagreements,
  type FieldScore,
  field,
  isDoi,
  isNearMiss,
  isSameWork,
  normalize,
  normalizeDoi,
  type Reference,
  rank,
  type Scored,
  type Verdict,
  type WorkRecord,
} from "./_match.ts";
import {
  type Access,
  type Call,
  lookupCrossrefDoi,
  lookupOpenAlexDoi,
  searchCrossref,
  searchOpenAlex,
  searchOpenAlexByAuthor,
} from "./_sources.ts";

export interface VerifyInput extends Reference {
  contactEmail?: string;
  openAlexApiKey?: string;
}

export interface Reason {
  code: string;
  field: string;
  message: string;
}

export interface Candidate {
  source: string;
  doi: string;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  score: number;
  titleScore: number;
}

export interface VerifyOutput {
  verdict: Verdict;
  summary: string;
  matched: boolean;
  reasons: Reason[];
  fieldScores: FieldScore[];
  candidates: Candidate[];
  sourcesChecked: {
    source: string;
    call: string;
    status: string;
    detail: string;
  }[];
  elapsedMs: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function inputProblem(input: VerifyInput): string | undefined {
  if (typeof input.title !== "string" || input.title.trim() === "") {
    return "title must not be blank.";
  }
  const contact = input.contactEmail;
  if (
    contact !== undefined &&
    contact.trim() !== "" &&
    (/[\r\n]/.test(contact) || !EMAIL.test(contact.trim()))
  ) {
    return "contactEmail must be a single email address.";
  }
  return undefined;
}

const KEY_HINT =
  "Check the key, or leave openAlexApiKey empty to use the keyless budget.";

const NO_DOI = /^\s*(?:|n\/?a|none|null|unknown|not available|-+)\s*$/i;

export const TIME_BUDGET_MS = 13_000;

function cleanReference(input: VerifyInput): Reference {
  const authors = (input.authors ?? [])
    .map((name) => String(name).trim())
    .filter(Boolean);
  const year =
    Number.isInteger(input.year) && (input.year as number) > 0
      ? input.year
      : undefined;
  return {
    title: input.title.trim(),
    doi: NO_DOI.test(input.doi ?? "") ? undefined : input.doi?.trim(),
    authors: authors.length > 0 ? authors : undefined,
    year,
    venue: input.venue?.trim() || undefined,
  };
}

function candidate(scored: Scored): Candidate {
  const { record } = scored;
  return {
    source: record.source,
    doi: record.doi,
    title: record.title,
    authors: record.authors.slice(0, 10),
    year: record.year,
    venue: record.venue,
    score: scored.total,
    titleScore: field(scored, "title").score,
  };
}

const describe = (item: FieldScore): string =>
  item.found
    ? `claimed "${item.claimed}", record has "${item.found}"`
    : `claimed "${item.claimed}"`;

function fieldReasons(scored: Scored, reference: Reference): Reason[] {
  const reasons: Reason[] = [];
  for (const item of scored.fields) {
    if (item.status === "unknown") {
      const missing =
        item.field === "title" ||
        !(item.field === "authors" ? reference.authors : reference[item.field]);
      reasons.push({
        code: `${item.field}_unknown`,
        field: item.field,
        message: missing
          ? `No ${item.field} given, so it was not compared.`
          : `The record has no ${item.field}, so it was not compared.`,
      });
    } else if (item.status === "mismatch") {
      reasons.push({
        code: `${item.field}_mismatch`,
        field: item.field,
        message: `${item.field} disagrees: ${describe(item)}.`,
      });
    } else if (item.status === "partial") {
      const message =
        item.field === "year"
          ? `Year is off by one (${describe(item)}), inside the tolerance band.`
          : `${item.field} only partly agrees (score ${item.score}): ${describe(item)}.`;
      reasons.push({
        code: `${item.field}_partial`,
        field: item.field,
        message,
      });
    }
  }
  return reasons;
}

function sourceReasons(calls: Call[]): Reason[] {
  return calls
    .filter((call) => call.status === "error")
    .map((call) => ({
      code: call.keyRejected ? "openalex_key_rejected" : "source_error",
      field: "",
      message: `${call.source} ${call.call} lookup failed (${call.detail}).`,
    }));
}

function doiScore(
  claimed: string,
  found: string,
  status: FieldScore["status"],
): FieldScore {
  return {
    field: "doi",
    status,
    score: status === "match" ? 1 : 0,
    claimed,
    found,
  };
}

async function all(calls: (Promise<Call> | undefined)[]): Promise<Call[]> {
  return Promise.all(
    calls.filter((call): call is Promise<Call> => call !== undefined),
  );
}

export async function verify(
  input: VerifyInput,
  now: () => number = Date.now,
): Promise<VerifyOutput> {
  const started = now();
  const reference = cleanReference(input);
  if (!normalize(reference.title)) {
    return {
      verdict: "unverifiable",
      summary:
        "The title has no letters or digits, so there is nothing to search for.",
      matched: false,
      reasons: [
        {
          code: "title_empty",
          field: "title",
          message: "The title has no letters or digits.",
        },
      ],
      fieldScores: [],
      candidates: [],
      sourcesChecked: [],
      elapsedMs: Math.max(0, Math.round(now() - started)),
    };
  }
  const access: Access = {
    contactEmail: input.contactEmail,
    openAlexApiKey: input.openAlexApiKey,
    deadline: started + TIME_BUDGET_MS,
    now,
  };
  const claimedDoi = normalizeDoi(reference.doi);
  const calls: Call[] = [];
  const reasons: Reason[] = [];

  let doiRecords: WorkRecord[] = [];
  let doiState: "none" | "invalid" | "resolved" | "not_found" | "error" =
    "none";
  if (reference.doi) {
    if (!isDoi(claimedDoi)) {
      doiState = "invalid";
    } else {
      const lookups = await all([
        lookupCrossrefDoi(claimedDoi, access),
        lookupOpenAlexDoi(claimedDoi, access),
      ]);
      calls.push(...lookups);
      doiRecords = lookups.flatMap((call) => call.records);
      doiState =
        doiRecords.length > 0
          ? "resolved"
          : lookups.every((call) => call.status === "not_found")
            ? "not_found"
            : "error";
    }
  }

  const doiRanked = rank(reference, doiRecords);
  const doiIdentified = doiRanked.find(isSameWork);
  let ranked = doiRanked;
  if (!doiIdentified) {
    for (const next of [
      searchCrossref,
      searchOpenAlex,
      searchOpenAlexByAuthor,
    ]) {
      const found = ranked.find(isSameWork);
      if (
        found &&
        disagreements(found).length === 0 &&
        (!reference.authors || field(found, "authors").status !== "unknown")
      ) break;
      calls.push(...(await all([next(reference, access)])));
      ranked = rank(
        reference,
        calls.flatMap((call) => call.records),
      );
    }
  }

  const identified = doiIdentified ?? ranked.find(isSameWork);
  const best = identified ?? ranked[0];
  const fieldScores = best ? [...best.fields] : [];
  let verdict: Verdict;
  let summary: string;

  const doiFound = doiRanked[0]?.record;
  const doiAgrees = Boolean(
    identified &&
      claimedDoi &&
      (identified.record.doi === claimedDoi || identified === doiIdentified),
  );
  if (claimedDoi) {
    if (doiAgrees) {
      fieldScores.push(doiScore(claimedDoi, claimedDoi, "match"));
    } else if (doiState === "invalid") {
      fieldScores.push(doiScore(reference.doi ?? "", "", "mismatch"));
      reasons.push({
        code: "doi_invalid",
        field: "doi",
        message: `"${reference.doi}" is not a DOI.`,
      });
    } else if (doiState === "resolved" && doiFound) {
      fieldScores.push(doiScore(claimedDoi, doiFound.title, "mismatch"));
      reasons.push({
        code: "doi_other_work",
        field: "doi",
        message: `DOI ${claimedDoi} belongs to a different work: "${doiFound.title}" (${doiFound.year || "no year"}).`,
      });
    } else if (doiState === "not_found") {
      fieldScores.push(doiScore(claimedDoi, "", "mismatch"));
      reasons.push({
        code: "doi_not_found",
        field: "doi",
        message: `DOI ${claimedDoi} is not registered with Crossref or OpenAlex.`,
      });
    } else {
      fieldScores.push(doiScore(claimedDoi, "", "unknown"));
      reasons.push({
        code: "doi_unchecked",
        field: "doi",
        message: `DOI ${claimedDoi} could not be checked.`,
      });
    }
  }
  const doiDisagrees = fieldScores.some(
    (item) => item.field === "doi" && item.status === "mismatch",
  );

  if (identified) {
    reasons.unshift(...fieldReasons(identified, reference));
    const wrong = disagreements(identified).map((item) => item.field);
    if (doiDisagrees) wrong.push("doi");
    const failedSearches = calls.filter(
      (call) => call.call !== "doi" && call.status === "error",
    );
    const searchFailed = failedSearches.length > 0;
    if (
      wrong.length > 0 &&
      !doiDisagrees &&
      identified !== doiIdentified &&
      searchFailed
    ) {
      verdict = "unverifiable";
      summary = failedSearches.some((call) => call.keyRejected)
        ? `The closest record disagrees on ${wrong.join(", ")}, and OpenAlex rejected openAlexApiKey, so a better record could not be searched for. ${KEY_HINT}`
        : failedSearches.every((call) => call.budgetSpent)
          ? `The closest record disagrees on ${wrong.join(", ")}, and the OpenAlex daily budget ran out before a better record could be searched for. Pass openAlexApiKey (free) or retry after midnight UTC.`
          : `The closest record disagrees on ${wrong.join(", ")}, but a search failed, so a better record may exist.`;
    } else if (wrong.length > 0) {
      verdict = "mismatch";
      summary = `A matching record exists, but ${wrong.join(", ")} disagree${wrong.length === 1 ? "s" : ""}.`;
    } else if (claimedDoi && !doiAgrees) {
      verdict = "unverifiable";
      summary = calls.some((call) => call.keyRejected)
        ? `The title matches a record, but the DOI could not be checked because OpenAlex rejected openAlexApiKey. ${KEY_HINT}`
        : "The title matches a record, but the DOI could not be checked.";
    } else if (reference.authors && field(identified, "authors").status === "unknown") {
      verdict = "unverifiable";
      summary = "The title matches a record, but the record has no author evidence for the supplied authors.";
    } else {
      verdict = "verified";
      summary = `Matches ${identified.record.source} record "${identified.record.title}"${identified.record.doi ? ` (DOI ${identified.record.doi})` : ""}.`;
    }
  } else if (doiState === "resolved") {
    verdict = "mismatch";
    summary =
      "The DOI does not point to this work, and no record matches the title.";
    if (best) reasons.unshift(...fieldReasons(best, reference));
  } else if (doiState === "not_found") {
    verdict = "mismatch";
    summary = calls.some((call) => call.status === "error")
      ? "The cited DOI is not registered with Crossref or OpenAlex. The title search was incomplete, but the DOI alone rules the reference out as cited."
      : "The cited DOI is not registered with Crossref or OpenAlex, and no record matches the title.";
    reasons.push({
      code: "no_candidate",
      field: "title",
      message: best
        ? `The closest title scored ${field(best, "title").score}, below the match threshold.`
        : "The searches returned no records.",
    });
  } else if (calls.some((call) => call.status === "error")) {
    verdict = "unverifiable";
    const errors = calls.filter((call) => call.status === "error");
    summary = errors.some((call) => call.keyRejected)
      ? `No matching record was found because OpenAlex rejected openAlexApiKey. ${KEY_HINT}`
      : errors.every((call) => call.budgetSpent)
        ? "No matching record was found before the OpenAlex daily budget ran out. Pass openAlexApiKey (free) or retry after midnight UTC."
        : "No matching record was found, but a source failed, so the reference cannot be ruled out.";
  } else if (best && isNearMiss(best)) {
    verdict = "mismatch";
    summary = `The closest record has the same authors but a different title: "${best.record.title}".`;
    reasons.unshift(...fieldReasons(best, reference));
  } else {
    verdict = "not_found";
    summary = "No Crossref or OpenAlex record matches this reference.";
    reasons.push({
      code: "no_candidate",
      field: "title",
      message: best
        ? `The closest title scored ${field(best, "title").score}, below the match threshold.`
        : "The searches returned no records.",
    });
  }
  reasons.push(...sourceReasons(calls));

  return {
    verdict,
    summary,
    matched: identified !== undefined,
    reasons,
    fieldScores:
      identified || (best && verdict === "mismatch")
        ? fieldScores
        : fieldScores.filter((item) => item.field === "doi"),
    candidates: (identified
      ? [identified, ...ranked.filter((item) => item !== identified)]
      : ranked
    )
      .slice(0, 3)
      .map(candidate),
    sourcesChecked: calls.map(({ source, call, status, detail }) => ({
      source,
      call,
      status,
      detail,
    })),
    elapsedMs: Math.max(0, Math.round(now() - started)),
  };
}
