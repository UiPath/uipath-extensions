import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { generateMany } from "./_generate.ts";
import { entropyBits, resolvePolicy, type PolicyInput } from "./_policy.ts";

export default defineFunction({
  name: "passwordGenerator",
  description:
    "Generates one or more random passwords that follow a policy: length, character classes, minimum counts, excluded characters, no repeats and a leading letter.",
  input: {
    type: "object",
    properties: {
      length: {
        type: "integer",
        minimum: 1,
        maximum: 128,
        description: "Characters in each password. Default 16, at most 128.",
      },
      count: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description: "How many passwords to return. Default 1, at most 100.",
      },
      uppercase: {
        type: "boolean",
        default: true,
        description: "Allow uppercase letter (A-Z) characters. Default true.",
      },
      lowercase: {
        type: "boolean",
        default: true,
        description: "Allow lowercase letter (a-z) characters. Default true.",
      },
      digits: {
        type: "boolean",
        default: true,
        description: "Allow digit (0-9) characters. Default true.",
      },
      symbols: {
        type: "boolean",
        default: true,
        description: "Allow symbol characters. Default true.",
      },
      minUppercase: {
        type: "integer",
        minimum: 0,
        maximum: 128,
        description: "Fewest uppercase characters each password must hold. Default 1 when uppercase is on. Use 0 to allow none.",
      },
      minLowercase: {
        type: "integer",
        minimum: 0,
        maximum: 128,
        description: "Fewest lowercase characters each password must hold. Default 1 when lowercase is on. Use 0 to allow none.",
      },
      minDigits: {
        type: "integer",
        minimum: 0,
        maximum: 128,
        description: "Fewest digit characters each password must hold. Default 1 when digit is on. Use 0 to allow none.",
      },
      minSymbols: {
        type: "integer",
        minimum: 0,
        maximum: 128,
        description: "Fewest symbol characters each password must hold. Default 1 when symbol is on. Use 0 to allow none.",
      },
      customSymbols: {
        type: "string",
        description:
          "Symbols to use instead of the default set !@#$%^&*()-_=+[]{};:,.? Letters, digits and spaces are not allowed here. Empty means the default set.",
      },
      excludeAmbiguous: {
        type: "boolean",
        description: "Leave out look-alike characters 0 O o 1 l I and |. Default false.",
      },
      excludeCharacters: {
        type: "string",
        description: "Characters that must never appear, for example a quote or a backslash that the target system rejects.",
      },
      noRepeatedCharacters: {
        type: "boolean",
        description: "Use each character at most once per password. Needs length to fit the character pool. Default false.",
      },
      startWithLetter: {
        type: "boolean",
        description: "Make the first character a letter. Needs uppercase or lowercase on. Default false.",
      },
    },
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      passwords: {
        type: "array",
        items: { type: "string" },
        description:
          "The generated passwords, count of them. These are secrets: the job output and any flow variable that holds them are readable by whoever can see the job.",
      },
      length: { type: "integer", description: "Characters in each password." },
      poolSize: { type: "integer", description: "Different characters the policy allows after exclusions." },
      entropyBits: {
        type: "number",
        description:
          "Estimated entropy of one password in bits, from length and pool size. It is an upper bound because minimum counts remove a few combinations.",
      },
    },
    required: ["passwords", "length", "poolSize", "entropyBits"],
    additionalProperties: false,
  },
  handler: (input: PolicyInput) => {
    const policy = resolvePolicy(input);
    return {
      passwords: generateMany(policy),
      length: policy.length,
      poolSize: policy.union.length,
      entropyBits: entropyBits(policy),
    };
  },
});
