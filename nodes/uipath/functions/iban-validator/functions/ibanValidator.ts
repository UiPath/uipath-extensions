import { defineFunction } from "@uipath/coded-functions-js-sdk";

// IBAN length for each country code, from the SWIFT IBAN registry.
const LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27,
  JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25,
  MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18,
  NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33,
  SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28,
  TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

type Reason = "" | "format" | "length" | "checksum";

function reasonFor(iban: string): Reason {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return "format";
  const length = LENGTHS[iban.slice(0, 2)];
  if (length !== undefined && iban.length !== length) return "length";
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1 ? "" : "checksum";
}

export default defineFunction({
  name: "ibanValidator",
  description:
    "Checks an International Bank Account Number (IBAN): the format, the length for its country and the mod-97 check digits.",
  input: {
    type: "object",
    properties: {
      iban: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "The IBAN to check. Spaces and lowercase letters are accepted.",
      },
    },
    required: ["iban"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      valid: { type: "boolean", description: "True when the format, the country length and the check digits are all correct." },
      iban: { type: "string", description: "The IBAN in uppercase with no spaces." },
      formatted: { type: "string", description: "The IBAN in uppercase in groups of four characters." },
      countryCode: { type: "string", description: "The first two characters of the IBAN in uppercase, or an empty string when they are not two letters." },
      reason: {
        type: "string",
        enum: ["", "format", "length", "checksum"],
        description:
          "Why the IBAN is not valid: format (wrong characters or size), length (wrong length for the country) or checksum (wrong check digits). Empty when valid.",
      },
    },
    required: ["valid", "iban", "formatted", "countryCode", "reason"],
    additionalProperties: false,
  },
  handler: (input: { iban: string }) => {
    const iban = input.iban.replace(/\s+/g, "").toUpperCase();
    const reason = reasonFor(iban);
    return {
      valid: reason === "",
      iban,
      formatted: iban.replace(/(.{4})(?=.)/g, "$1 "),
      countryCode: /^[A-Z]{2}/.test(iban) ? iban.slice(0, 2) : "",
      reason,
    };
  },
});
