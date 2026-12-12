import type { FunctionContext } from "@uipath/coded-functions-js-sdk";
import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import totp, { decodeBase32, totpAt } from "../functions/totp.ts";

const { getSecretValue } = vi.hoisted(() => ({ getSecretValue: vi.fn() }));

vi.mock("@uipath/uipath-typescript/core", () => ({ UiPath: class {} }));
vi.mock("@uipath/uipath-typescript/assets", () => ({
  Assets: class {
    getSecretValue = getSecretValue;
  },
}));

const ctx = {
  user: null,
  robot: null,
  platform: null,
  params: {},
  headers: {},
} satisfies FunctionContext;

const handler = (totp as unknown as {
  handler: (input: unknown, ctx: FunctionContext) => Promise<unknown>;
}).handler;

// RFC 6238 appendix B keys, Base32 encoded.
const SHA1_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const SHA256_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
const SHA512_KEY =
  "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";

describe("totpAt", () => {
  it.each([
    [59, "SHA1", SHA1_KEY, "94287082"],
    [59, "SHA256", SHA256_KEY, "46119246"],
    [59, "SHA512", SHA512_KEY, "90693936"],
    [1111111109, "SHA1", SHA1_KEY, "07081804"],
    [1111111109, "SHA256", SHA256_KEY, "68084774"],
    [1111111109, "SHA512", SHA512_KEY, "25091201"],
    [20000000000, "SHA1", SHA1_KEY, "65353130"],
    [20000000000, "SHA256", SHA256_KEY, "77737706"],
    [20000000000, "SHA512", SHA512_KEY, "47863826"],
  ] as const)("matches RFC 6238 at %i s with %s", (seconds, algorithm, key, code) => {
    expect(totpAt(decodeBase32(key), seconds * 1000, algorithm, 8, 30).code).toBe(code);
  });

  it("keeps the last digits for a 6 digit code", () => {
    expect(totpAt(decodeBase32(SHA1_KEY), 59_000, "SHA1", 6, 30).code).toBe("287082");
  });

  it("reports when the code changes", () => {
    expect(totpAt(decodeBase32(SHA1_KEY), 59_000, "SHA1", 6, 30)).toMatchObject({
      secondsRemaining: 1,
      validUntil: "1970-01-01T00:01:00.000Z",
    });
    expect(totpAt(decodeBase32(SHA1_KEY), 60_000, "SHA1", 6, 30).secondsRemaining).toBe(30);
  });
});

describe("decodeBase32", () => {
  it("ignores case, spaces, dashes and padding", () => {
    expect(decodeBase32("gezd gnbv-gy3t qojq====")).toEqual(
      decodeBase32("GEZDGNBVGY3TQOJQ"),
    );
  });

  it.each(["", "   ", "GEZD1", "not base32!"])("refuses %j", (value) => {
    expect(() => decodeBase32(value)).toThrow(FunctionError);
  });

  it.each(["A", "ABC", "ABCDEF", "M=Y"])("refuses %j with TOTP_SECRET_INVALID", (value) => {
    expect(() => decodeBase32(value)).toThrow(
      expect.objectContaining({ errorCode: "TOTP_SECRET_INVALID" }),
    );
  });

  it("drops unused trailing bits instead of refusing the secret", () => {
    expect(decodeBase32("JBSWY3DPEHPK3PXPQRST")).toHaveLength(12);
    expect(decodeBase32("AAAAAAAAAB")).toEqual(Buffer.alloc(6));
    expect(decodeBase32("MZ").toString()).toBe("f");
  });

  it("strips padding with any count of '='", () => {
    expect(decodeBase32(" M-Y====== ").toString()).toBe("f");
  });
});

describe("handler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(59_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    getSecretValue.mockReset();
  });

  it("reads the secret asset and returns the current code", async () => {
    getSecretValue.mockResolvedValue(SHA1_KEY);
    await expect(
      handler({ secret: { name: "GitHubTotp", folderPath: "Shared" } }, ctx),
    ).resolves.toEqual({
      code: "287082",
      secondsRemaining: 1,
      validUntil: "1970-01-01T00:01:00.000Z",
    });
    expect(getSecretValue).toHaveBeenCalledWith("GitHubTotp", { folderPath: "Shared" });
  });

  it("applies algorithm, digits and period", async () => {
    getSecretValue.mockResolvedValue(SHA256_KEY);
    await expect(
      handler({ secret: { name: "Key" }, algorithm: "SHA256", digits: 8, period: 60 }, ctx),
    ).resolves.toMatchObject({ secondsRemaining: 1 });
    expect(getSecretValue).toHaveBeenCalledWith("Key", {});
  });

  it("names the asset when it cannot be read", async () => {
    getSecretValue.mockRejectedValue(new Error("asset not found"));
    await expect(handler({ secret: { name: "Missing" } }, ctx)).rejects.toMatchObject({
      message:
        'Could not read the secret asset "Missing". asset not found',
      errorCode: "TOTP_SECRET_UNREADABLE",
    });
  });

  it("refuses a value that is not Base32", async () => {
    getSecretValue.mockResolvedValue("hunter2!");
    await expect(handler({ secret: { name: "Key" } }, ctx)).rejects.toMatchObject({
      errorCode: "TOTP_SECRET_INVALID",
    });
  });
});
