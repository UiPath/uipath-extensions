import { describe, expect, it } from "vitest";
import crypto from "../functions/crypto.ts";

type Input = Parameters<typeof crypto.handler>[0];
const ctx = {} as Parameters<typeof crypto.handler>[1];
const input = crypto.input as { properties: { length: { default?: number } } };

describe("input schema", () => {
  it("defaults length to the number of bytes the handler returns without it", () => {
    const { result } = crypto.handler({ operation: "randomBytes" } as Input, ctx) as { result: string };
    expect(input.properties.length).toHaveProperty("default", Buffer.from(result, "hex").length);
  });
});
