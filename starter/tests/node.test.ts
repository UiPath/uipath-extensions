import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cleanRecord from "../functions/cleanRecord.ts";

const root = join(import.meta.dirname, "..");
const readJson = (file: string) =>
  JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
const template = readJson("uipath-extensions.json") as {
  operations: { name: string }[];
};

describe("node template", () => {
  it("names the operation that the function declares", () => {
    expect(template).toMatchObject({
      operations: [{ name: cleanRecord.name }],
    });
  });

  it("matches package.json", () => {
    const pkg = readJson("package.json");
    expect(pkg.name).toBe("uipath-extensions.acme.text-cleanup");
  });

  it("names the function that uipath.json registers", () => {
    const { functions } = readJson("uipath.json") as {
      functions: Record<string, string>;
    };
    const names = template.operations.map((operation) => operation.name);
    expect(Object.keys(functions)).toEqual(names);
    expect(names).toEqual([cleanRecord.name]);
    expect(functions[cleanRecord.name]).toBe(
      "functions/cleanRecord.ts:default",
    );
  });
});

describe("function contract", () => {
  const properties = (schema: unknown) =>
    Object.entries(
      (schema as { properties: Record<string, { description?: string }> })
        .properties,
    );

  it("describes every input property", () => {
    const inputs = properties(cleanRecord.input);
    expect(inputs.length).toBeGreaterThan(0);
    for (const [name, schema] of inputs) {
      expect(schema.description, `input ${name}`).toBeTruthy();
    }
  });

  it("closes the output object", () => {
    expect(cleanRecord.output).toMatchObject({ additionalProperties: false });
  });
});
