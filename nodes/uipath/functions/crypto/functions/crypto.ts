import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

const ALGORITHMS = ["md5", "sha1", "sha256", "sha384", "sha512", "sha3-256", "sha3-384", "sha3-512"] as const;
const OUTPUT_ENCODINGS = ["hex", "base64", "base64url"] as const;
const SECRET_ENCODINGS = ["utf8", "hex", "base64"] as const;

type Algorithm = (typeof ALGORITHMS)[number];
type OutputEncoding = (typeof OUTPUT_ENCODINGS)[number];
type SecretEncoding = (typeof SECRET_ENCODINGS)[number];

const HEX = /^(?:[0-9a-fA-F]{2})*$/;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;
const BEARER_PREFIX = /^bearer\s+/i;

function pick<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return value === undefined || value === "" ? fallback : (allowed.find((a) => a === value) ?? fallback);
}

function required(value: string | undefined, field: string, operation: string): string {
  if (value === undefined || value === "") {
    throw new Error(`${field} is required for ${operation}.`);
  }
  return value;
}

function given(value: string | undefined, operation: string): string {
  if (value === undefined) throw new Error(`value is required for ${operation}.`);
  return value;
}

function decode(text: string, encoding: SecretEncoding | OutputEncoding, field: string): Buffer {
  if (encoding === "utf8") return Buffer.from(text, "utf8");
  if (encoding === "hex") {
    if (!HEX.test(text)) throw new Error(`${field} is not valid hex.`);
    return Buffer.from(text, "hex");
  }
  const invalid = () => new Error(`${field} is not valid base64.`);
  if (!BASE64.test(text)) throw invalid();
  const unpadded = text.replace(/=+$/, "");
  const badPadding = unpadded.length !== text.length && text.length % 4 !== 0;
  if (unpadded.length % 4 === 1 || badPadding) throw invalid();
  return Buffer.from(text, "base64");
}

function hmac(algorithm: Algorithm, input: { value?: string; secret?: string; secretEncoding?: string }, operation: string): Buffer {
  const value = given(input.value, operation);
  const secret = required(input.secret, "secret", operation);
  const key = decode(secret, pick(input.secretEncoding, SECRET_ENCODINGS, "utf8"), "secret");
  if (key.length === 0) throw new Error("secret decodes to an empty key.");
  return createHmac(algorithm, key).update(value, "utf8").digest();
}

function verify(expected: Buffer, signature: string, algorithm: Algorithm, encoding: OutputEncoding): boolean {
  let text = signature.trim();
  if (text.toLowerCase().startsWith(`${algorithm}=`)) text = text.slice(algorithm.length + 1);
  const actual = decode(text, encoding, "signature");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function decodePart(part: string): Record<string, unknown> {
  const invalid = () => new FunctionError("JWT part is not valid base64url.", { errorCode: "JWT_PART_NOT_BASE64URL" });
  if (!BASE64URL.test(part)) throw invalid();
  const unpadded = part.replace(/=+$/, "");
  const hasPadding = unpadded.length !== part.length;
  if (unpadded.length % 4 === 1 || (hasPadding && part.length % 4 !== 0)) throw invalid();
  const padded = unpadded.replace(/-/g, "+").replace(/_/g, "/");
  let json: string;
  try {
    json = utf8.decode(Buffer.from(padded, "base64"));
  } catch {
    throw new FunctionError("JWT part is not valid UTF-8.", { errorCode: "JWT_PART_NOT_UTF8" });
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new FunctionError("JWT part is not valid JSON.", { errorCode: "JWT_PART_NOT_JSON" });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new FunctionError("JWT part is not a JSON object.", { errorCode: "JWT_PART_NOT_OBJECT" });
  }
  return value as Record<string, unknown>;
}

function expiryToIso(exp: unknown): string {
  if (typeof exp !== "number") return "";
  const date = new Date(exp * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

export default defineFunction({
  name: "crypto",
  description:
    "Hashes text, signs it with an HMAC, checks a webhook HMAC signature, generates random bytes and UUIDs, or decodes a JWT without verifying it.",
  input: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["hash", "hmac", "verifyHmac", "randomBytes", "uuid", "jwtDecode"],
        description:
          "hash digests value. hmac signs value with secret. verifyHmac checks signature against the HMAC of value. randomBytes returns length random bytes. uuid returns a random version 4 UUID. jwtDecode decodes token into header, payload and expiresAt. It does not verify the signature, so never use the claims to authorize anything.",
      },
      value: {
        type: "string",
        description:
          "Text to hash or sign, read as UTF-8. Required for hash, hmac and verifyHmac, and may be empty. For verifyHmac, the raw request body exactly as received.",
      },
      algorithm: {
        type: "string",
        enum: ["", "md5", "sha1", "sha256", "sha384", "sha512", "sha3-256", "sha3-384", "sha3-512"],
        description: "Hash algorithm for hash, hmac and verifyHmac. Empty means sha256.",
      },
      secret: {
        type: "string",
        description: "HMAC key for hmac and verifyHmac.",
      },
      secretEncoding: {
        type: "string",
        enum: ["", "utf8", "hex", "base64"],
        description: "How secret is written. Empty means utf8.",
      },
      signature: {
        type: "string",
        description:
          "Signature to check for verifyHmac, written in encoding. A leading algorithm prefix such as sha256= is removed.",
      },
      encoding: {
        type: "string",
        enum: ["", "hex", "base64", "base64url"],
        description: "Encoding of the result, and of signature for verifyHmac. Empty means hex.",
      },
      length: {
        type: "integer",
        minimum: 1,
        maximum: 1024,
        default: 32,
        description: "Number of random bytes for randomBytes. Default 32.",
      },
      token: {
        type: "string",
        description: "The JWT for jwtDecode, three parts joined by dots. A leading \"Bearer \" prefix is removed.",
      },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      operation: { type: "string", description: "The operation performed." },
      result: {
        type: "string",
        description: "The digest, HMAC, random bytes or UUID. Empty for verifyHmac.",
      },
      valid: {
        type: "boolean",
        description:
          "For verifyHmac, true when signature matches. False for the other operations, including jwtDecode, which does not verify the signature.",
      },
      header: { description: "Decoded JWT header as an object. Only set for jwtDecode." },
      payload: {
        description: "Decoded JWT payload as an object. Only set for jwtDecode. The signature is not verified.",
      },
      expiresAt: {
        type: "string",
        description:
          "For jwtDecode, expiry time in ISO 8601, empty when the token has no exp claim or exp is outside the supported date range.",
      },
    },
    required: ["result", "valid"],
    additionalProperties: false,
  },
  handler: (input) => {
    const operation = input.operation;
    const algorithm = pick(input.algorithm, ALGORITHMS, "sha256");
    const encoding = pick(input.encoding, OUTPUT_ENCODINGS, "hex");
    switch (input.operation) {
      case "hash":
        return { operation, result: createHash(algorithm).update(given(input.value, "hash"), "utf8").digest(encoding), valid: false };
      case "hmac":
        return { operation, result: hmac(algorithm, input, "hmac").toString(encoding), valid: false };
      case "verifyHmac": {
        const signature = required(input.signature, "signature", "verifyHmac");
        return { operation, result: "", valid: verify(hmac(algorithm, input, "verifyHmac"), signature, algorithm, encoding) };
      }
      case "randomBytes":
        return { operation, result: randomBytes(input.length ?? 32).toString(encoding), valid: false };
      case "uuid":
        return { operation, result: randomUUID(), valid: false };
      case "jwtDecode": {
        const parts = required(input.token, "token", "jwtDecode").trim().replace(BEARER_PREFIX, "").split(".");
        if (parts.length !== 3) {
          throw new FunctionError("A JWT has exactly three parts.", { errorCode: "JWT_NOT_THREE_PARTS" });
        }
        const header = decodePart(parts[0]);
        const payload = decodePart(parts[1]);
        return { operation, result: "", valid: false, header, payload, expiresAt: expiryToIso(payload.exp) };
      }
      default:
        throw new Error(`Unknown operation "${String(input.operation)}".`);
    }
  },
});
