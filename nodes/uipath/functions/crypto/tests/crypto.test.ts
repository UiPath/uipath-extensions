import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import crypto from "../functions/crypto.ts";

type Input = Parameters<typeof crypto.handler>[0];
const ctx = {} as Parameters<typeof crypto.handler>[1];
const run = (input: Input) => crypto.handler(input, ctx) as { result: string; valid: boolean };

const fixtures = join(import.meta.dirname, "..", "fixtures");
const TIME_BUDGET_MS = 1000;

describe("fixtures", () => {
  for (const file of readdirSync(fixtures).filter((name) => !name.endsWith(".fault.json"))) {
    const fixture = JSON.parse(readFileSync(join(fixtures, file), "utf8"));
    it(file, () => {
      expect(run(fixture.input)).toEqual({ operation: fixture.input.operation, ...(fixture.output ?? { result: expect.any(String), valid: false }) });
    });
  }
});

describe("errors", () => {
  it("requires a secret for hmac", () => {
    expect(() => run({ operation: "hmac", value: "hello" })).toThrow("secret is required for hmac.");
  });

  it("requires value but accepts an empty one", () => {
    for (const operation of ["hash", "hmac", "verifyHmac"] as const) {
      expect(() => run({ operation, secret: "key", signature: "00" })).toThrow(`value is required for ${operation}.`);
    }
    expect(run({ operation: "hash", value: "" }).result).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    const signature = run({ operation: "hmac", value: "", secret: "key" }).result;
    expect(run({ operation: "verifyHmac", value: "", secret: "key", signature }).valid).toBe(true);
  });

  it("rejects base64 secrets that would decode to an empty or truncated key", () => {
    for (const secret of ["A", "=", "==", "QUJD=", "QQ="]) {
      expect(() => run({ operation: "hmac", value: "x", secret, secretEncoding: "base64" })).toThrow(
        "secret is not valid base64.",
      );
    }
  });

  it("accepts padded, unpadded and base64url secrets", () => {
    const expected = run({ operation: "hmac", value: "x", secret: "fbff", secretEncoding: "hex" }).result;
    for (const secret of ["+/8=", "+/8", "-_8"]) {
      expect(run({ operation: "hmac", value: "x", secret, secretEncoding: "base64" }).result).toBe(expected);
    }
  });

  it("rejects a long run of '=' in a base64 secret or signature in linear time", () => {
    const longRun = `${"=".repeat(200_000)}a`;
    const cases = [
      {
        input: { operation: "hmac", value: "x", secret: longRun, secretEncoding: "base64" },
        message: "secret is not valid base64.",
      },
      {
        input: { operation: "verifyHmac", value: "x", secret: "key", signature: longRun, encoding: "base64" },
        message: "signature is not valid base64.",
      },
    ] satisfies { input: Input; message: string }[];
    for (const { input, message } of cases) {
      const started = performance.now();
      expect(() => run(input)).toThrow(message);
      expect(performance.now() - started).toBeLessThan(TIME_BUDGET_MS);
    }
  });

  it("rejects a signature that is not hex", () => {
    expect(() => run({ operation: "verifyHmac", value: "hello", secret: "key", signature: "not-hex" })).toThrow(
      "signature is not valid hex.",
    );
  });
});

describe("verifyHmac", () => {
  const body = "Hello, World!";
  const secret = "It's a Secret to Everybody";
  const hex = "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

  it("accepts a signature without a prefix and in upper case", () => {
    expect(run({ operation: "verifyHmac", value: body, secret, signature: hex.toUpperCase() }).valid).toBe(true);
  });

  it("accepts a base64 signature", () => {
    const signature = Buffer.from(hex, "hex").toString("base64");
    expect(run({ operation: "verifyHmac", value: body, secret, signature, encoding: "base64" }).valid).toBe(true);
  });

  it("rejects a truncated signature without throwing", () => {
    expect(run({ operation: "verifyHmac", value: body, secret, signature: hex.slice(0, 32) }).valid).toBe(false);
  });

  it("reads a base64 secret", () => {
    const signature = run({ operation: "hmac", value: body, secret: "raw-key" }).result;
    const encoded = Buffer.from("raw-key").toString("base64");
    expect(
      run({ operation: "verifyHmac", value: body, secret: encoded, secretEncoding: "base64", signature }).valid,
    ).toBe(true);
  });

  it("requires a signature", () => {
    expect(() => run({ operation: "verifyHmac", value: body, secret })).toThrow("signature is required for verifyHmac.");
  });
});

describe("random values", () => {
  it("returns length random bytes in the chosen encoding", () => {
    expect(run({ operation: "randomBytes" }).result).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(run({ operation: "randomBytes", length: 16, encoding: "base64url" }).result, "base64url")).toHaveLength(16);
  });

  it("returns a version 4 UUID", () => {
    expect(run({ operation: "uuid" }).result).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
