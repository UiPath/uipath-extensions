import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { type CountryCode, isSupportedCountry } from "libphonenumber-js";
import { detect, mask, type PiiType, TYPES } from "./_detect.ts";

const MAX_TEXT = 100_000;
// Each token stands for a different non-empty span of the text, so mask never returns more than this.
const MAX_TOKENS = MAX_TEXT;
const TOKEN =
  /\[(?:EMAIL|IBAN|CARD|US_SSN|ACCOUNT_NUMBER|PHONE)_[1-9]\d{0,5}\]/g;

interface Finding {
  type: PiiType;
  start: number;
  end: number;
  replacement: string;
}

interface Result {
  operation: "mask" | "restore";
  text: string;
  findings: Finding[];
  tokens: Record<string, string>;
  unknownTokens: string[];
}

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

function maskText(
  text: string,
  mode: unknown,
  types: unknown,
  defaultCountry: unknown,
): Result {
  const style = mode ?? "";
  if (style !== "" && style !== "token" && style !== "mask") {
    fail("Set mode to token or mask, or leave it empty.", "INVALID_MODE");
  }
  const chosen = types ?? [];
  if (
    !Array.isArray(chosen) ||
    chosen.some((t) => !(TYPES as readonly unknown[]).includes(t))
  ) {
    fail(`Choose types from ${TYPES.join(", ")}.`, "INVALID_TYPES");
  }
  const country = defaultCountry || "US";
  if (typeof country !== "string" || !isSupportedCountry(country)) {
    fail(
      "Set defaultCountry to a two-letter country code such as US or GB, or leave it empty.",
      "INVALID_COUNTRY",
    );
  }
  const wanted = new Set<PiiType>(chosen.length ? chosen : TYPES);
  const found = detect(text, wanted, country as CountryCode);

  const existing = new Set(text.match(TOKEN) ?? []);
  const tokens: Record<string, string> = {};
  if (style !== "mask") {
    for (const token of existing) tokens[token] = token;
  }
  const counters = new Map<PiiType, number>();
  const tokenOf = new Map<string, string>();
  const findings: Finding[] = [];
  let out = "";
  let last = 0;
  for (const f of found) {
    const value = text.slice(f.start, f.end);
    let replacement: string;
    if (style === "mask") {
      replacement = mask(f.type, value);
    } else {
      const id = `${f.type}:${value}`;
      replacement = tokenOf.get(id) ?? "";
      if (!replacement) {
        do {
          const n = (counters.get(f.type) ?? 0) + 1;
          counters.set(f.type, n);
          replacement = `[${f.type}_${n}]`;
        } while (existing.has(replacement));
        tokenOf.set(id, replacement);
        tokens[replacement] = value;
      }
    }
    findings.push({ type: f.type, start: f.start, end: f.end, replacement });
    out += text.slice(last, f.start) + replacement;
    last = f.end;
  }
  out += text.slice(last);
  return { operation: "mask", text: out, findings, tokens, unknownTokens: [] };
}

function restoreText(text: string, tokens: unknown): Result {
  if (
    tokens === null ||
    typeof tokens !== "object" ||
    Array.isArray(tokens) ||
    Object.keys(tokens).length > MAX_TOKENS ||
    Object.values(tokens).some((v) => typeof v !== "string")
  ) {
    fail(
      `Pass the tokens map from mask, an object of up to ${MAX_TOKENS} text values.`,
      "INVALID_TOKENS",
    );
  }
  const map = tokens as Record<string, string>;
  const unknown = new Set<string>();
  const out = text.replace(TOKEN, (token) => {
    if (Object.hasOwn(map, token)) return map[token];
    unknown.add(token);
    return token;
  });
  return {
    operation: "restore",
    text: out,
    findings: [],
    tokens: {},
    unknownTokens: [...unknown],
  };
}

export default defineFunction({
  name: "shieldText",
  description:
    "Find card numbers, IBANs, US social security numbers, account numbers, email addresses and phone numbers in text, and replace them with tokens or masks before the text reaches an agent or a log. Restore puts the original values back.",
  input: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["mask", "restore"],
        description:
          "mask finds personal data and replaces it. restore puts the original values back in place of the tokens that mask made.",
      },
      text: {
        type: "string",
        maxLength: 100000,
        description: "The text to mask or restore, up to 100,000 characters.",
      },
      mode: {
        anyOf: [
          { type: "string", enum: ["", "token", "mask"] },
          { type: "null" },
        ],
        description:
          "For mask only. Leave empty for token. token replaces each value with a token such as [CARD_1], the same text always with the same token, and returns the tokens map that restore needs. mask hides the value in place and cannot be restored: numbers of eight digits or more keep their last four digits, an IBAN keeps its country code and last four characters, and an email keeps the first letter and the domain.",
      },
      types: {
        anyOf: [
          {
            type: "array",
            items: {
              type: "string",
              enum: [
                "EMAIL",
                "IBAN",
                "CARD",
                "US_SSN",
                "ACCOUNT_NUMBER",
                "PHONE",
              ],
            },
            uniqueItems: true,
            maxItems: 6,
          },
          { type: "null" },
        ],
        description:
          "For mask only. The kinds of data to find, from EMAIL, IBAN, CARD, US_SSN, ACCOUNT_NUMBER, PHONE. Leave empty to find all of them.",
      },
      defaultCountry: {
        anyOf: [{ type: "string", pattern: "^([A-Z]{2})?$" }, { type: "null" }],
        description:
          "For mask only. Two-letter country code used to read phone numbers written without a + and country code. Leave empty for US.",
      },
      tokens: {
        anyOf: [
          { type: "object", additionalProperties: { type: "string" } },
          { type: "null" },
        ],
        description:
          "Required for restore. The tokens map that mask returned. Keep it in the flow, and do not send it to an agent or a log, because it holds the original values.",
      },
    },
    required: ["operation", "text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["mask", "restore"],
        description: "The operation that ran.",
      },
      text: {
        type: "string",
        description: "The masked or restored text.",
      },
      findings: {
        type: "array",
        description:
          "For mask, one entry for each value found, in text order. start and end are character positions in the input text. Empty for restore.",
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: [
                "EMAIL",
                "IBAN",
                "CARD",
                "US_SSN",
                "ACCOUNT_NUMBER",
                "PHONE",
              ],
            },
            start: { type: "integer" },
            end: { type: "integer" },
            replacement: { type: "string" },
          },
          required: ["type", "start", "end", "replacement"],
          additionalProperties: false,
        },
      },
      tokens: {
        type: "object",
        additionalProperties: { type: "string" },
        description:
          "For mask in token mode, each token and the original value it stands for. A token that the input text already held, such as [CARD_1], stands for itself. Empty otherwise.",
      },
      unknownTokens: {
        type: "array",
        items: { type: "string" },
        description:
          "For restore, tokens in the text that the map does not hold, such as one an agent made up. They stay in the text unchanged.",
      },
    },
    required: ["operation", "text", "findings", "tokens", "unknownTokens"],
    additionalProperties: false,
  },
  handler: ({ operation, text, mode, types, defaultCountry, tokens }) => {
    if (typeof text !== "string" || text.length > MAX_TEXT) {
      fail(`Pass text of up to ${MAX_TEXT} characters.`, "INVALID_TEXT");
    }
    if (operation === "mask") {
      return maskText(text, mode, types, defaultCountry);
    }
    if (operation === "restore") {
      return restoreText(text, tokens);
    }
    return fail("Set operation to mask or restore.", "INVALID_OPERATION");
  },
});
