import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import chartImage, { countCharacters, MAX_DATA_CHARS } from "../functions/chart-image.ts";

type Schema = {
  type?: string;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
};

function schemaProblems(schema: Schema, value: unknown, path: string): string[] {
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return [`${path} must be an object`];
    }
    const record = value as Record<string, unknown>;
    const problems: string[] = [];
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(record, key)) problems.push(`${path}.${key} is required`);
    }
    for (const [key, item] of Object.entries(record)) {
      const child = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties?.[key] : undefined;
      if (child) problems.push(...schemaProblems(child, item, `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key} is not allowed`);
    }
    return problems;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") return [`${path} must be a string`];
    if (schema.enum && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(", ")}`];
    // minLength and maxLength of a JSON Schema count characters, not UTF-16 units.
    if (schema.minLength !== undefined && countCharacters(value) < schema.minLength) return [`${path} is shorter than ${schema.minLength}`];
    if (schema.maxLength !== undefined && countCharacters(value) > schema.maxLength) return [`${path} is longer than ${schema.maxLength}`];
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value)) return [`${path} must be an integer`];
    if (schema.minimum !== undefined && (value as number) < schema.minimum) return [`${path} is below ${schema.minimum}`];
    if (schema.maximum !== undefined && (value as number) > schema.maximum) return [`${path} is above ${schema.maximum}`];
  }
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([["chartimage", chartImage]]);

for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
  const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const operation = operations.get(fixture.operation);

  test(`fixture ${name} names a real operation`, () => {
    assert.ok(operation, `unknown operation ${fixture.operation}`);
  });

  if (!operation) continue;

  if (name.endsWith(".fault.json")) {
    test(`fixture ${name} fails the input schema`, () => {
      assert.notDeepEqual(schemaProblems(operation.input as Schema, fixture.input, "input"), []);
    });
  } else {
    test(`fixture ${name} passes the input schema`, () => {
      assert.deepEqual(schemaProblems(operation.input as Schema, fixture.input, "input"), []);
    });
    test(`fixture ${name} produces its output and passes the output schema`, async () => {
      const output = await operation.handler(fixture.input, {} as never);
      assert.deepEqual(output, fixture.output);
      assert.deepEqual(schemaProblems(operation.output as Schema, output, "output"), []);
    });
  }
}

test("the schema check of this file refuses what the schema refuses", () => {
  const input = chartImage.input as Schema;
  const base = { type: "bar", data: '[{"k":"a","v":1}]', labelKey: "k", valueKeys: "v" };
  assert.deepEqual(schemaProblems(input, { ...base, extra: 1 }, "input"), ["input.extra is not allowed"]);
  assert.deepEqual(schemaProblems(input, { ...base, type: "donut" }, "input"), ["input.type must be one of bar, line, pie"]);
  assert.deepEqual(schemaProblems(input, { ...base, labelKey: "" }, "input"), ["input.labelKey is shorter than 1"]);
  assert.deepEqual(schemaProblems(input, { ...base, labelKey: "k".repeat(201) }, "input"), ["input.labelKey is longer than 200"]);
  assert.deepEqual(schemaProblems(input, { ...base, title: "t".repeat(201) }, "input"), ["input.title is longer than 200"]);
  assert.deepEqual(schemaProblems(input, { ...base, data: "[" }, "input"), ["input.data is shorter than 2"]);
  assert.deepEqual(schemaProblems(input, { ...base, width: 400.5 }, "input"), ["input.width must be an integer"]);
  const output = chartImage.output as Schema;
  assert.deepEqual(schemaProblems(output, { svg: "<svg/>", more: 1 }, "output"), ["output.more is not allowed"]);
  assert.deepEqual(schemaProblems(output, { dataUri: "data:" }, "output"), ["output.svg is required", "output.dataUri is not allowed"]);
});

test("the input schema holds the limits and defaults of the handler", () => {
  const input = chartImage.input as Schema & { properties: Record<string, Schema & { default?: unknown }> };
  assert.equal(input.properties.data?.maxLength, MAX_DATA_CHARS);
  // An emoji is one character for the schema and for the handler, though it is two UTF-16 units.
  const emoji = JSON.stringify([{ k: "😀".repeat(500_000), v: 1 }]);
  assert.equal(emoji.length, 1_000_016);
  assert.deepEqual(schemaProblems(input, { type: "bar", data: emoji, labelKey: "k", valueKeys: "v" }, "input"), []);
  assert.match((chartImage.handler({ type: "bar", data: emoji, labelKey: "k", valueKeys: "v" } as never, {} as never) as { svg: string }).svg, /^<svg /);
  const over = JSON.stringify([{ k: "😀".repeat(MAX_DATA_CHARS), v: 1 }]);
  assert.deepEqual(schemaProblems(input, { type: "bar", data: over, labelKey: "k", valueKeys: "v" }, "input"), [`input.data is longer than ${MAX_DATA_CHARS}`]);
  assert.throws(() => chartImage.handler({ type: "bar", data: over, labelKey: "k", valueKeys: "v" } as never, {} as never), /The data has 1000016 characters/);
  const base = { type: "bar", data: '[{"k":"a","v":1}]', labelKey: "k", valueKeys: "v" };
  assert.deepEqual(schemaProblems(input, { ...base, width: 300, height: 240 }, "input"), []);
  assert.deepEqual(schemaProblems(input, { ...base, width: 2000, height: 2000 }, "input"), []);
  assert.deepEqual(schemaProblems(input, { ...base, width: 299 }, "input"), ["input.width is below 300"]);
  assert.deepEqual(schemaProblems(input, { ...base, height: 2001 }, "input"), ["input.height is above 2000"]);
  const svg = (chartImage.handler(base as never, {} as never) as { svg: string }).svg;
  assert.match(svg, new RegExp(`width="${input.properties.width?.default}" height="${input.properties.height?.default}"`));
});
