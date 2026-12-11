import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cleanRecord, { cleanText } from "../functions/cleanRecord.ts";

const root = join(import.meta.dirname, "..");
const dir = join(root, "fixtures");
const FAULT_SUFFIX = ".fault.json";

interface Fixture {
  operation: string;
  input: { text: string };
  output?: { text: string };
}

const { pattern } = (
  cleanRecord.input as { properties: { text: { pattern: string } } }
).properties.text;
const acceptsText = (text: string) => new RegExp(pattern).test(text);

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
        expect(acceptsText(fixture.input.text)).toBe(false);
        expect(() => cleanText(fixture.input.text)).toThrow();
      });
    } else {
      it(`${name} gives the expected output`, () => {
        expect(acceptsText(fixture.input.text)).toBe(true);
        expect({ text: cleanText(fixture.input.text) }).toEqual(fixture.output);
      });
    }
  }
});
