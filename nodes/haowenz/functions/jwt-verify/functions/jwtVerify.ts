import {
  constants,
  createHmac,
  createPublicKey,
  type KeyObject,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const ALGORITHMS = [
  "HS256",
  "HS384",
  "HS512",
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
] as const;

export type Algorithm = (typeof ALGORITHMS)[number];

export type Reason =
  | ""
  | "malformed"
  | "algorithm_mismatch"
  | "bad_signature"
  | "expired"
  | "not_yet_valid"
  | "wrong_issuer"
  | "wrong_audience";

export interface JwtVerifyOutput {
  /** True when the signature and every checked claim are valid. */
  valid: boolean;
  /** Why the token is not valid, or an empty string when it is. */
  reason: Reason;
  /** The token header as JSON text, or an empty string when the token is not valid. */
  header: string;
  /** The token claims as JSON text, or an empty string when the token is not valid. */
  claims: string;
}

export interface VerifyOptions {
  issuer?: string;
  audience?: string;
  clockToleranceSeconds?: number;
  now?: number;
}

const SEGMENT = /^[A-Za-z0-9_-]+$/;

const HASH: Record<string, string> = {
  "256": "sha256",
  "384": "sha384",
  "512": "sha512",
};

const CURVE: Record<string, string> = {
  ES256: "prime256v1",
  ES384: "secp384r1",
  ES512: "secp521r1",
};

const invalidKey = (message: string) =>
  new FunctionError(message, { errorCode: "INVALID_KEY" });

const fail = (reason: Reason): JwtVerifyOutput => ({
  valid: false,
  reason,
  header: "",
  claims: "",
});

function decodeJson(segment: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(segment, "base64url").toString("utf8"),
    );
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function publicKey(algorithm: Algorithm, pem: string): KeyObject {
  if (pem.includes("PRIVATE KEY-----")) {
    throw invalidKey("Pass the public key or certificate, not a private key.");
  }
  let key: KeyObject;
  try {
    key = createPublicKey(pem);
  } catch {
    throw invalidKey("The key is not a PEM public key or certificate.");
  }
  const family = algorithm.slice(0, 2);
  const type = key.asymmetricKeyType;
  if (family === "ES") {
    if (
      type !== "ec" ||
      key.asymmetricKeyDetails?.namedCurve !== CURVE[algorithm]
    ) {
      throw invalidKey(`${algorithm} needs an EC key on ${CURVE[algorithm]}.`);
    }
  } else if (type !== "rsa" && !(family === "PS" && type === "rsa-pss")) {
    throw invalidKey(`${algorithm} needs an RSA key.`);
  }
  return key;
}

function signatureMatches(
  algorithm: Algorithm,
  key: string,
  data: Buffer,
  signature: Buffer,
): boolean {
  const hash = HASH[algorithm.slice(2)];
  const family = algorithm.slice(0, 2);
  if (family === "HS") {
    if (key === "" || key.includes("-----BEGIN")) {
      throw invalidKey(`${algorithm} needs a shared secret, not a PEM key.`);
    }
    const expected = createHmac(hash, key).update(data).digest();
    return (
      expected.length === signature.length &&
      timingSafeEqual(expected, signature)
    );
  }
  const publicKeyObject = publicKey(algorithm, key);
  try {
    return verifyWithPublicKey(algorithm, hash, publicKeyObject, data, signature);
  } catch {
    throw invalidKey(`The key cannot be used with ${algorithm}.`);
  }
}

function verifyWithPublicKey(
  algorithm: Algorithm,
  hash: string,
  publicKeyObject: KeyObject,
  data: Buffer,
  signature: Buffer,
): boolean {
  const family = algorithm.slice(0, 2);
  if (family === "PS") {
    return verify(
      hash,
      data,
      {
        key: publicKeyObject,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: Number(algorithm.slice(2)) / 8,
      },
      signature,
    );
  }
  if (family === "ES") {
    return verify(
      hash,
      data,
      { key: publicKeyObject, dsaEncoding: "ieee-p1363" },
      signature,
    );
  }
  return verify(hash, data, publicKeyObject, signature);
}

const isTime = (value: unknown) =>
  value === undefined || (typeof value === "number" && Number.isFinite(value));

export function verifyJwt(
  token: string,
  algorithm: Algorithm,
  key: string,
  options: VerifyOptions = {},
): JwtVerifyOutput {
  if (!ALGORITHMS.includes(algorithm)) {
    throw new FunctionError(`Unsupported algorithm: ${String(algorithm)}.`, {
      errorCode: "UNSUPPORTED_ALGORITHM",
    });
  }
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => SEGMENT.test(part))) {
    return fail("malformed");
  }
  const header = decodeJson(parts[0]);
  const claims = decodeJson(parts[1]);
  if (header === undefined || claims === undefined) return fail("malformed");
  if (header.alg !== algorithm) return fail("algorithm_mismatch");
  if (header.crit !== undefined) return fail("malformed");
  const data = Buffer.from(`${parts[0]}.${parts[1]}`, "ascii");
  const signature = Buffer.from(parts[2], "base64url");
  if (!signatureMatches(algorithm, key, data, signature)) {
    return fail("bad_signature");
  }
  const { exp, nbf, iss, aud } = claims;
  if (!isTime(exp) || !isTime(nbf)) return fail("malformed");
  const now = options.now ?? Date.now() / 1000;
  const tolerance = options.clockToleranceSeconds ?? 0;
  if (typeof exp === "number" && now - tolerance >= exp) return fail("expired");
  if (typeof nbf === "number" && now + tolerance < nbf) {
    return fail("not_yet_valid");
  }
  if (options.issuer && iss !== options.issuer) return fail("wrong_issuer");
  if (options.audience) {
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(options.audience)) return fail("wrong_audience");
  }
  return {
    valid: true,
    reason: "",
    header: JSON.stringify(header),
    claims: JSON.stringify(claims),
  };
}

export default defineFunction({
  name: "jwtVerify",
  description:
    "Verify the signature and the exp, nbf, iss and aud claims of a JWT and return its claims.",
  input: {
    type: "object",
    properties: {
      token: {
        type: "string",
        description:
          "The JWT to verify, in compact form header.payload.signature, without a Bearer prefix.",
      },
      algorithm: {
        type: "string",
        enum: [
          "HS256",
          "HS384",
          "HS512",
          "RS256",
          "RS384",
          "RS512",
          "PS256",
          "PS384",
          "PS512",
          "ES256",
          "ES384",
          "ES512",
        ],
        description:
          "Algorithm the token must use. A token with another alg in its header is not valid.",
      },
      key: {
        type: "string",
        pattern: "\\S",
        description:
          "Shared secret for HS algorithms, or a PEM public key or certificate for RS, PS and ES algorithms.",
      },
      issuer: {
        type: "string",
        description: "Expected iss claim. Empty means the issuer is not checked.",
      },
      audience: {
        type: "string",
        description:
          "Expected aud claim. Empty means the audience is not checked.",
      },
      clockToleranceSeconds: {
        type: "integer",
        minimum: 0,
        maximum: 600,
        default: 0,
        description:
          "Seconds of clock skew allowed when checking exp and nbf. Defaults to 0.",
      },
    },
    required: ["token", "algorithm", "key"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      valid: {
        type: "boolean",
        description: "True when the signature and every checked claim are valid.",
      },
      reason: {
        type: "string",
        enum: [
          "",
          "malformed",
          "algorithm_mismatch",
          "bad_signature",
          "expired",
          "not_yet_valid",
          "wrong_issuer",
          "wrong_audience",
        ],
        description:
          "Why the token is not valid, or an empty string when it is.",
      },
      header: {
        type: "string",
        description:
          "The token header as JSON text, or an empty string when the token is not valid.",
      },
      claims: {
        type: "string",
        description:
          "The token claims as JSON text, or an empty string when the token is not valid.",
      },
    },
    required: ["valid", "reason", "header", "claims"],
    additionalProperties: false,
  },
  handler: (input) =>
    verifyJwt(input.token, input.algorithm as Algorithm, input.key, {
      issuer: input.issuer,
      audience: input.audience,
      clockToleranceSeconds: input.clockToleranceSeconds,
    }),
});
