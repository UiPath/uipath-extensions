import {
  constants,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import jwtVerify, {
  ALGORITHMS,
  type Algorithm,
  verifyJwt,
} from "../functions/jwtVerify.ts";

const CURVES = { "256": "P-256", "384": "P-384", "512": "P-521" };
const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (key: KeyObject) =>
  key.export({ type: "spki", format: "pem" }).toString();

function issue(alg: Algorithm, claims: Record<string, unknown>) {
  const family = alg.slice(0, 2);
  const bits = alg.slice(2) as keyof typeof CURVES;
  const hash = `sha${bits}`;
  const data = Buffer.from(`${b64({ alg })}.${b64(claims)}`);
  const done = (signature: Buffer, key: string) => ({
    token: `${data}.${signature.toString("base64url")}`,
    key,
  });
  if (family === "ES") {
    const ec = generateKeyPairSync("ec", { namedCurve: CURVES[bits] });
    const key = { key: ec.privateKey, dsaEncoding: "ieee-p1363" as const };
    return done(sign(hash, data, key), pem(ec.publicKey));
  }
  const key =
    family === "PS"
      ? {
          key: rsa.privateKey,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: Number(bits) / 8,
        }
      : rsa.privateKey;
  return done(sign(hash, data, key), pem(rsa.publicKey));
}

const check = (
  claims: Record<string, unknown>,
  options: Parameters<typeof verifyJwt>[3] = {},
) => {
  const { token, key } = issue("RS256", claims);
  return verifyJwt(token, "RS256", key, { now: 1000, ...options });
};

describe("signed tokens", () => {
  it.each(ALGORITHMS)("accepts a genuine %s token and returns it", (alg) => {
    const { token, key } = issue(alg, { sub: "42" });
    expect(verifyJwt(token, alg, key)).toEqual({
      valid: true,
      reason: "",
      header: { alg },
      claims: { sub: "42" },
      claimsText: '{"sub":"42"}',
    });
  });

  it.each(ALGORITHMS)("rejects a changed %s token", (alg) => {
    const { token, key } = issue(alg, { role: "user" });
    const [header, , signature] = token.split(".");
    const forged = `${header}.${b64({ role: "admin" })}.${signature}`;
    expect(verifyJwt(forged, alg, key).reason).toBe("bad_signature");
  });

  it("checks the time claims at their edges", () => {
    expect(check({ exp: 1001 }).valid).toBe(true);
    expect(check({ exp: 1000 }).reason).toBe("expired");
    expect(check({ nbf: 1000 }).valid).toBe(true);
    expect(check({ nbf: 1001 }).reason).toBe("not_yet_valid");
  });

  it("checks the issuer only when one is given", () => {
    const claims = { iss: "https://idp.example" };
    expect(check(claims, { issuer: "https://idp.example" }).valid).toBe(true);
    expect(check(claims, { issuer: "" }).valid).toBe(true);
    expect(check(claims, { issuer: "https://other.example" }).reason).toBe(
      "wrong_issuer",
    );
    expect(check({}, { issuer: "https://idp.example" }).reason).toBe(
      "wrong_issuer",
    );
  });

  it("accepts the audience as text or as a list", () => {
    expect(check({ aud: "flow" }, { audience: "flow" }).valid).toBe(true);
    expect(check({ aud: ["a", "flow"] }, { audience: "flow" }).valid).toBe(
      true,
    );
    expect(check({ aud: "flow" }, { audience: "" }).valid).toBe(true);
    expect(check({ aud: ["a"] }, { audience: "flow" }).reason).toBe(
      "wrong_audience",
    );
    expect(check({}, { audience: "flow" }).reason).toBe("wrong_audience");
  });

  it("passes every option through the function handler", async () => {
    const { token, key } = issue("RS256", { iss: "a", aud: "b" });
    const old = issue("RS256", { exp: 1 });
    const run = (extra: object) =>
      jwtVerify.handler(
        { token, algorithm: "RS256", key, ...extra } as never,
        {} as never,
      );
    expect(await run({ token: old.token })).toMatchObject({
      reason: "expired",
    });
    expect(await run({ issuer: "x" })).toMatchObject({
      reason: "wrong_issuer",
    });
    expect(await run({ audience: "x" })).toMatchObject({
      reason: "wrong_audience",
    });
    expect(await run({ issuer: "a", audience: "b" })).toMatchObject({
      valid: true,
    });
    const late = issue("RS256", { exp: Math.floor(Date.now() / 1000) - 5 });
    expect(
      await run({ token: late.token, clockToleranceSeconds: 60 }),
    ).toMatchObject({ valid: true });
  });
});
