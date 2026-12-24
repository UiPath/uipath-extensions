import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import chartImage, { MAX_DATA_CHARS } from "../functions/chart-image.ts";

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
    if (schema.minLength !== undefined && value.length < schema.minLength) return [`${path} is shorter than ${schema.minLength}`];
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${path} is longer than ${schema.maxLength}`];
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

test("the input schema holds the limits and defaults of the handler", () => {
  const input = chartImage.input as Schema & { properties: Record<string, Schema & { default?: unknown }> };
  assert.equal(input.properties.data?.maxLength, MAX_DATA_CHARS);
  const base = { type: "bar", data: '[{"k":"a","v":1}]', labelKey: "k", valueKeys: "v" };
  assert.deepEqual(schemaProblems(input, { ...base, width: 300, height: 240 }, "input"), []);
  assert.deepEqual(schemaProblems(input, { ...base, width: 2000, height: 2000 }, "input"), []);
  assert.deepEqual(schemaProblems(input, { ...base, width: 299 }, "input"), ["input.width is below 300"]);
  assert.deepEqual(schemaProblems(input, { ...base, height: 2001 }, "input"), ["input.height is above 2000"]);
  const svg = (chartImage.handler(base as never, {} as never) as { svg: string }).svg;
  assert.match(svg, new RegExp(`width="${input.properties.width?.default}" height="${input.properties.height?.default}"`));
});
