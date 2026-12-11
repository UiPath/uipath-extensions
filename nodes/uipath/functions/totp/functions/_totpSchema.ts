import type { JsonSchema } from "@uipath/coded-functions-js-sdk";

// `const S` keeps the literal types the handler is inferred from; `as const` would
// make the arrays readonly, which the SDK's JsonSchema rejects.
const schema = <const S extends JsonSchema>(value: S): S => value;

export const totpInput = schema({
  type: "object",
  definitions: {
    "orchestrator-asset": {
      "x-uipath-resource-kind": "Asset",
      type: "object",
      properties: {
        name: { type: "string", description: "Asset name." },
        folderPath: {
          type: "string",
          description: "Folder of the asset.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  properties: {
    secret: {
      $ref: "#/definitions/orchestrator-asset",
      description:
        'Orchestrator secret asset that holds the Base32 shared secret of the account, the key shown when you set up the authenticator app. In Flow, type the asset reference as JSON, for example { "name": "GitHubTotp" } or { "name": "GitHubTotp", "folderPath": "Shared" }. Do not pick the asset with Insert, Assets: that sends the secret value itself to the job instead of the asset name.',
    },
    algorithm: {
      type: "string",
      enum: ["", "SHA1", "SHA256", "SHA512"],
      description:
        "Hash algorithm of the account. Empty uses SHA1, which most apps use.",
    },
    digits: {
      type: "integer",
      minimum: 6,
      maximum: 8,
      default: 6,
      description: "Number of digits in the code. Defaults to 6.",
    },
    period: {
      type: "integer",
      minimum: 1,
      maximum: 300,
      default: 30,
      description: "Seconds each code stays valid. Defaults to 30.",
    },
  },
  required: ["secret"],
  additionalProperties: false,
});

export const totpOutput = schema({
  type: "object",
  properties: {
    code: {
      type: "string",
      pattern: "^[0-9]{6,8}$",
      description: "The current one-time code.",
    },
    secondsRemaining: {
      type: "integer",
      minimum: 1,
      description: "Seconds until the code changes.",
    },
    validUntil: {
      type: "string",
      description: "Time the code stops being valid, in ISO 8601 UTC.",
    },
  },
  required: ["code", "secondsRemaining", "validUntil"],
  additionalProperties: false,
});
