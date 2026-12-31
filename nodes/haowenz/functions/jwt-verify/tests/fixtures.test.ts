import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import jwtVerify, { ALGORITHMS, type Algorithm, verifyJwt } from "../functions/jwtVerify.ts";

const dir = join(import.meta.dirname, "..", "fixtures");
const names = readdirSync(dir).filter((name) => name.endsWith(".json"));

interface Fixture {
  operation: string;
  input: Record<string, never>;
  output?: unknown;
}

describe("fixtures", () => {
  it.each(names.filter((name) => !name.endsWith(".fault.json")))(
    "%s gives the expected output",
    (name) => {
      const { operation, input, output } = JSON.parse(
        readFileSync(join(dir, name), "utf8"),
      ) as Fixture;
      expect(operation).toBe(jwtVerify.name);
      expect(
        verifyJwt(input.token, input.algorithm as Algorithm, input.key, input),
      ).toEqual(output);
    },
  );
});

describe("schema", () => {
  it("lists exactly the algorithms the code supports", () => {
    const { properties } = jwtVerify.input as unknown as {
      properties: { algorithm: { enum: string[] } };
    };
    expect(properties.algorithm.enum).toEqual([...ALGORITHMS]);
  });
});
