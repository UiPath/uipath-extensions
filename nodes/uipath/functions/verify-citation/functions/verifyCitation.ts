import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { inputProblem, type VerifyInput, verify } from "./_verify.ts";

export default defineFunction({
  name: "verifyCitation",
  description:
    "Check one scholarly reference against Crossref and OpenAlex and say whether a matching record exists, with per-field scores.",
  input: {
    type: "object",
    properties: {
      title: {
        type: "string",
        minLength: 1,
        maxLength: 1000,
        pattern: "\\S",
        description: "Title of the cited work as the reference gives it.",
      },
      doi: {
        type: "string",
        maxLength: 300,
        description:
          "DOI as cited, bare (10.1038/nature14539) or as a doi.org link. Leave empty when the reference has none.",
      },
      authors: {
        type: "array",
        maxItems: 50,
        items: { type: "string", maxLength: 200 },
        description:
          "Author names as cited, one per item, for example Yann LeCun or LeCun, Y. Every listed author is checked.",
      },
      year: {
        type: "integer",
        minimum: 1000,
        maximum: 2100,
        description:
          "Publication year as cited. A year one off from the record still passes.",
      },
      venue: {
        type: "string",
        maxLength: 500,
        description:
          "Journal, conference or preprint server as cited. Scored and reported, but a venue difference alone never fails the check.",
      },
      contactEmail: {
        type: "string",
        maxLength: 200,
        pattern: "^$|^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
        description:
          "Optional contact email sent to Crossref so the calls use its polite pool with higher rate limits.",
      },
      openAlexApiKey: {
        type: "string",
        maxLength: 200,
        description:
          "Optional free OpenAlex API key (openalex.org/settings/api). On UiPath serverless the shared keyless OpenAlex budget is often exhausted, so pass one; without it, references with no DOI rely on Crossref alone.",
      },
    },
    required: ["title"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      verdict: {
        type: "string",
        enum: ["verified", "mismatch", "not_found", "unverifiable"],
        description:
          "verified: a record matches. mismatch: a record or the DOI exists but a field disagrees. not_found: no record matches. unverifiable: a source failed or the record lacks evidence needed to check the citation.",
      },
      summary: {
        type: "string",
        description: "One sentence explaining the verdict.",
      },
      matched: {
        type: "boolean",
        description:
          "True when the first candidate is the record the reference describes.",
      },
      reasons: {
        type: "array",
        description:
          "Machine-readable reasons, for example doi_other_work, authors_mismatch, year_partial, no_candidate, source_error.",
        items: {
          type: "object",
          properties: {
            code: { type: "string", description: "Reason code." },
            field: {
              type: "string",
              description: "Field the reason is about, or empty.",
            },
            message: { type: "string", description: "Readable explanation." },
          },
          required: ["code", "field", "message"],
          additionalProperties: false,
        },
      },
      fieldScores: {
        type: "array",
        description:
          "Per-field comparison against the matched or closest record.",
        items: {
          type: "object",
          properties: {
            field: {
              type: "string",
              description:
                "Field compared: title, authors, year, venue or doi.",
            },
            status: {
              type: "string",
              enum: ["match", "partial", "mismatch", "unknown"],
              description:
                "match, partial (inside tolerance), mismatch, or unknown when either side has no value.",
            },
            score: {
              type: "number",
              description:
                "Similarity from 0 to 1. Authors: share of claimed authors found on the record.",
            },
            claimed: { type: "string", description: "Value from the input." },
            found: {
              type: "string",
              description: "Value on the record, or empty.",
            },
          },
          required: ["field", "status", "score", "claimed", "found"],
          additionalProperties: false,
        },
      },
      candidates: {
        type: "array",
        description: "Up to three closest records, best first.",
        items: {
          type: "object",
          properties: {
            source: { type: "string", description: "crossref or openalex." },
            doi: {
              type: "string",
              description: "DOI of the record, or empty.",
            },
            title: { type: "string", description: "Title of the record." },
            authors: {
              type: "array",
              items: { type: "string" },
              description: "Up to ten author names.",
            },
            year: {
              type: "integer",
              description: "Publication year, or 0 when unknown.",
            },
            venue: {
              type: "string",
              description: "Journal, conference or repository, or empty.",
            },
            score: {
              type: "number",
              description: "Weighted match score from 0 to 1.",
            },
            titleScore: {
              type: "number",
              description: "Title similarity from 0 to 1.",
            },
          },
          required: [
            "source",
            "doi",
            "title",
            "authors",
            "year",
            "venue",
            "score",
            "titleScore",
          ],
          additionalProperties: false,
        },
      },
      sourcesChecked: {
        type: "array",
        description: "Every lookup made, in order.",
        items: {
          type: "object",
          properties: {
            source: { type: "string", description: "crossref or openalex." },
            call: {
              type: "string",
              description: "doi, search or author_search.",
            },
            status: { type: "string", description: "ok, not_found or error." },
            detail: {
              type: "string",
              description: "HTTP status or error detail.",
            },
          },
          required: ["source", "call", "status", "detail"],
          additionalProperties: false,
        },
      },
      elapsedMs: {
        type: "integer",
        description: "Time spent checking this reference, in milliseconds.",
      },
    },
    required: [
      "verdict",
      "summary",
      "matched",
      "reasons",
      "fieldScores",
      "candidates",
      "sourcesChecked",
      "elapsedMs",
    ],
    additionalProperties: false,
  },
  handler: async (input) => {
    const problem = inputProblem(input as VerifyInput);
    if (problem) {
      throw new FunctionError(problem, { errorCode: "INVALID_INPUT" });
    }
    return verify(input as VerifyInput);
  },
});
