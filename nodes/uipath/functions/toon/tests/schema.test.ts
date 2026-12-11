import { describe, expect, it } from "vitest";
import convertFunction from "../functions/convert.ts";

describe("input schema", () => {
  it("declares the indent size the handler falls back to", () => {
    const { properties } = convertFunction.input as {
      properties: Record<string, { default?: unknown }>;
    };
    expect(properties.indentSize?.default).toBe(2);
  });
});
