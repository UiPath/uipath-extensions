import { createHmac } from "node:crypto";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { Assets } from "@uipath/uipath-typescript/assets";
import { UiPath } from "@uipath/uipath-typescript/core";
import { totpInput, totpOutput } from "./_totpSchema.ts";

type Algorithm = "SHA1" | "SHA256" | "SHA512";

interface AssetRef {
  name: string;
  folderPath?: string;
}

interface TotpInput {
  secret: AssetRef;
  algorithm?: "" | Algorithm;
  digits?: number;
  period?: number;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const invalidSecret = () =>
  new FunctionError(
    "The secret asset does not hold a Base32 shared secret.",
    { errorCode: "TOTP_SECRET_INVALID" },
  );

export function decodeBase32(value: string): Buffer {
  const normalized = value.replace(/[\s-]/g, "").toUpperCase();
  const text = normalized.replace(/=+$/, "");
  const remainder = text.length % 8;
  if (text.length === 0 || ![0, 2, 4, 5, 7].includes(remainder)) throw invalidSecret();
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw invalidSecret();
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bytes.length === 0 || (buffer & ((1 << bits) - 1)) !== 0) throw invalidSecret();
  return Buffer.from(bytes);
}

export function generateCode(
  key: Buffer,
  counter: number,
  algorithm: Algorithm,
  digits: number,
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac(algorithm.toLowerCase(), key).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function totpAt(
  key: Buffer,
  nowMs: number,
  algorithm: Algorithm,
  digits: number,
  period: number,
) {
  const seconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(seconds / period);
  const end = (counter + 1) * period;
  return {
    code: generateCode(key, counter, algorithm, digits),
    secondsRemaining: end - seconds,
    validUntil: new Date(end * 1000).toISOString(),
  };
}

export default defineFunction({
  name: "totp",
  description:
    "Generate the current two-factor code (TOTP) from a shared secret kept in an Orchestrator secret asset.",
  input: totpInput,
  output: totpOutput,
  handler: async (input: TotpInput, ctx) => {
    let secret: string;
    try {
      secret = await new Assets(new UiPath(ctx)).getSecretValue(
        input.secret.name,
        input.secret.folderPath ? { folderPath: input.secret.folderPath } : {},
      );
    } catch (error) {
      throw new FunctionError(
        `Could not read the secret asset "${input.secret.name}". ${(error as Error).message}`,
        { errorCode: "TOTP_SECRET_UNREADABLE" },
      );
    }
    return totpAt(
      decodeBase32(secret),
      Date.now(),
      input.algorithm || "SHA1",
      input.digits ?? 6,
      input.period ?? 30,
    );
  },
});
