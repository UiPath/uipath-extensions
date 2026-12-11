import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { convert } from "../functions/convert.ts";

const root = join(import.meta.dirname, "..");
const dir = join(root, "fixtures");
const FAULT_SUFFIX = ".fault.json";

interface Fixture {
  operation: string;
  input: Parameters<typeof convert>[0];
  output?: { text: string };
}

const { operations } = JSON.parse(
  readFileSync(join(root, "uipath-extensions.json"), "utf8"),
) as { operations: { name: string }[] };

const names = readdirSync(dir)
  .filter((name) => name.endsWith(".json"))
  .sort();

describe("fixtures", () => {
  it("holds at least one fixture that must pass", () => {
    expect(names.some((name) => !name.endsWith(FAULT_SUFFIX))).toBe(true);
  });

  for (const name of names) {
    const fixture = JSON.parse(
      readFileSync(join(dir, name), "utf8"),
    ) as Fixture;
    it(`${name} names an operation of the template`, () => {
      expect(operations.map((operation) => operation.name)).toContain(
        fixture.operation,
      );
    });
    if (name.endsWith(FAULT_SUFFIX)) {
      it(`${name} is rejected`, () => {
        expect(() => convert(fixture.input)).toThrow();
      });
    } else {
      it(`${name} gives the expected output`, () => {
        expect({ text: convert(fixture.input) }).toEqual(fixture.output);
      });
    }
  }
});
