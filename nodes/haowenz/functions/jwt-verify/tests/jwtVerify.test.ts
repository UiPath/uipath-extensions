import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type Algorithm, verifyJwt } from "../functions/jwtVerify.ts";

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const spki = (key: KeyObject) =>
  key.export({ type: "spki", format: "pem" }).toString();
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const KEY = spki(ec.publicKey);

function signed(claims: string, header: object = { alg: "ES256" }) {
  const data = `${b64(header)}.${Buffer.from(claims, "latin1").toString("base64url")}`;
  const signature = sign("sha256", Buffer.from(data), {
    key: ec.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${data}.${signature.toString("base64url")}`;
}
const es256 = (claims: object, header?: object) =>
  signed(JSON.stringify(claims), header);
const unsigned = (alg: string) => `${b64({ alg })}.${b64({})}.c2ln`;

const errorCode = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { errorCode?: string }).errorCode;
  }
  return undefined;
};

describe("verifyJwt", () => {
  it("allows clock skew within the tolerance", () => {
    const token = es256({ exp: 1000 });
    expect(verifyJwt(token, "ES256", KEY, { now: 1005 }).reason).toBe(
      "expired",
    );
    expect(
      verifyJwt(token, "ES256", KEY, { now: 1005, clockToleranceSeconds: 10 })
        .valid,
    ).toBe(true);
  });

  it.each([
    ["segments that are not JSON", "a.b.c"],
    ["a fourth segment", `${es256({})}.x`],
    ["two segments", "a.b"],
    ["an empty text", ""],
    ["claims that are a list", signed("[1]")],
    ["claims that are not UTF-8", signed('{"a":"\xff"}')],
    ["an exp that is no number", es256({ exp: "soon" })],
    ["a crit header", es256({}, { alg: "ES256", crit: ["b64"] })],
  ])("treats %s as malformed", (_name, token) => {
    expect(verifyJwt(token, "ES256", KEY)).toEqual({
      valid: false,
      reason: "malformed",
      claimsText: "",
    });
  });

  it.each(["none", "HS256", "HS384", "HS512"])(
    "refuses the algorithm %s even when the caller names it",
    (alg) => {
      expect(
        errorCode(() => verifyJwt(unsigned(alg), alg as Algorithm, KEY)),
      ).toBe("UNSUPPORTED_ALGORITHM");
    },
  );

  it("does not accept a token that names HS256 for a public key", () => {
    expect(verifyJwt(unsigned("HS256"), "RS256", KEY).reason).toBe(
      "algorithm_mismatch",
    );
  });

  it("refuses a key of the wrong type or curve", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-384" });
    const pem = spki(other.publicKey);
    expect(errorCode(() => verifyJwt(es256({}), "ES256", pem))).toBe(
      "INVALID_KEY",
    );
    for (const key of [pem, "not a key"]) {
      expect(errorCode(() => verifyJwt(unsigned("RS256"), "RS256", key))).toBe(
        "INVALID_KEY",
      );
    }
  });

  it("refuses a private key", () => {
    const pem = ec.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
    expect(errorCode(() => verifyJwt(es256({}), "ES256", pem))).toBe(
      "INVALID_KEY",
    );
  });

  it.each(["RS256", "PS256"] as const)(
    "refuses an RSA key under 2048 bits for %s",
    (alg) => {
      const weak = generateKeyPairSync("rsa", { modulusLength: 1024 });
      expect(() =>
        verifyJwt(unsigned(alg), alg, spki(weak.publicKey)),
      ).toThrow(
        expect.objectContaining({
          errorCode: "INVALID_KEY",
          message: `${alg} needs an RSA key of 2048 bits or more.`,
        }),
      );
    },
  );

  it("fails a public-key signature of the wrong length", () => {
    expect(verifyJwt(unsigned("ES256"), "ES256", KEY).reason).toBe(
      "bad_signature",
    );
  });

  it("reports a PSS key that is limited to another hash", () => {
    const { publicKey } = generateKeyPairSync("rsa-pss", {
      modulusLength: 2048,
      hashAlgorithm: "sha512",
      mgf1HashAlgorithm: "sha512",
      saltLength: 64 as never,
    });
    expect(
      errorCode(() => verifyJwt(unsigned("PS256"), "PS256", spki(publicKey))),
    ).toBe("INVALID_KEY");
  });

  it("does not return the header or claims of a token that fails", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(
      verifyJwt(es256({ sub: "1" }), "ES256", spki(other.publicKey)),
    ).toEqual({ valid: false, reason: "bad_signature", claimsText: "" });
  });

  it("returns the claims text exactly as signed", () => {
    const text = '{ "id": 9007199254740993, "sub":"42" }';
    expect(verifyJwt(signed(text), "ES256", KEY)).toMatchObject({
      valid: true,
      claims: { sub: "42" },
      claimsText: text,
    });
  });
});
