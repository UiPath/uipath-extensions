import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyJwt } from "../functions/jwtVerify.ts";

const SECRET = "a-very-long-shared-test-secret-32b";
const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function hs256(claims: Record<string, unknown>, header = { alg: "HS256" }) {
  const input = `${b64(header)}.${b64(claims)}`;
  const signature = createHmac("sha256", SECRET)
    .update(input)
    .digest("base64url");
  return `${input}.${signature}`;
}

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
    const token = hs256({ exp: 1000 });
    expect(verifyJwt(token, "HS256", SECRET, { now: 1005 }).reason).toBe(
      "expired",
    );
    expect(
      verifyJwt(token, "HS256", SECRET, {
        now: 1005,
        clockToleranceSeconds: 10,
      }).valid,
    ).toBe(true);
  });

  it("treats a token with a bad segment as malformed", () => {
    expect(verifyJwt("a.b.c", "HS256", SECRET).reason).toBe("malformed");
    expect(verifyJwt(`${hs256({})}.x`, "HS256", SECRET).reason).toBe(
      "malformed",
    );
  });

  it("rejects a non-numeric exp", () => {
    expect(verifyJwt(hs256({ exp: "soon" }), "HS256", SECRET).reason).toBe(
      "malformed",
    );
  });

  it("rejects a crit header", () => {
    const token = hs256({}, { alg: "HS256", crit: ["b64"] } as never);
    expect(verifyJwt(token, "HS256", SECRET).reason).toBe("malformed");
  });

  it("rejects alg none even when the caller names it", () => {
    const token = `${b64({ alg: "none" })}.${b64({ sub: "1" })}.`;
    expect(errorCode(() => verifyJwt(token, "none" as never, SECRET))).toBe(
      "UNSUPPORTED_ALGORITHM",
    );
  });

  it("refuses a PEM key for an HS algorithm", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(errorCode(() => verifyJwt(hs256({}), "HS256", pem))).toBe(
      "INVALID_KEY",
    );
  });

  it("refuses a key of the wrong type or curve", () => {
    const ec = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    const pem = ec.publicKey.export({ type: "spki", format: "pem" }).toString();
    const input = `${b64({ alg: "ES256" })}.${b64({})}`;
    const token = `${input}.${sign("sha256", Buffer.from(input), {
      key: ec.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url")}`;
    expect(errorCode(() => verifyJwt(token, "ES256", pem))).toBe("INVALID_KEY");
    const rs256 = `${b64({ alg: "RS256" })}.${b64({})}.c2ln`;
    expect(errorCode(() => verifyJwt(rs256, "RS256", pem))).toBe("INVALID_KEY");
    expect(errorCode(() => verifyJwt(rs256, "RS256", "not a key"))).toBe(
      "INVALID_KEY",
    );
  });

  it("refuses a private key", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const token = `${b64({ alg: "RS256" })}.${b64({})}.c2ln`;
    expect(errorCode(() => verifyJwt(token, "RS256", pem))).toBe("INVALID_KEY");
  });

  it("verifies ES384 and ES512 signatures", () => {
    for (const [alg, curve, hash] of [
      ["ES384", "secp384r1", "sha384"],
      ["ES512", "secp521r1", "sha512"],
    ] as const) {
      const pair = generateKeyPairSync("ec", { namedCurve: curve });
      const input = `${b64({ alg })}.${b64({ sub: "1" })}`;
      const signature = sign(hash, Buffer.from(input), {
        key: pair.privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      const pem = pair.publicKey
        .export({ type: "spki", format: "pem" })
        .toString();
      expect(verifyJwt(`${input}.${signature}`, alg, pem).valid).toBe(true);
    }
  });

  it("fails a token whose claims were changed after signing", () => {
    const [header, , signature] = hs256({ role: "user" }).split(".");
    const forged = `${header}.${b64({ role: "admin" })}.${signature}`;
    expect(verifyJwt(forged, "HS256", SECRET).reason).toBe("bad_signature");
  });

  it("fails a public-key signature of the wrong length", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const token = `${b64({ alg: "ES256" })}.${b64({})}.c2ln`;
    expect(verifyJwt(token, "ES256", pem).reason).toBe("bad_signature");
  });

  it("reports a PSS key that is limited to another hash", () => {
    const { publicKey } = generateKeyPairSync("rsa-pss", {
      modulusLength: 2048,
      hashAlgorithm: "sha512",
      mgf1HashAlgorithm: "sha512",
      saltLength: 64 as never,
    });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const token = `${b64({ alg: "PS256" })}.${b64({})}.c2ln`;
    expect(errorCode(() => verifyJwt(token, "PS256", pem))).toBe("INVALID_KEY");
  });

  it("does not return claims for a token that fails", () => {
    const output = verifyJwt(hs256({ sub: "1" }), "HS256", "wrong-secret");
    expect(output).toEqual({
      valid: false,
      reason: "bad_signature",
      header: "",
      claims: "",
    });
  });
});
