import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import htmlToMarkdown from "../functions/htmlToMarkdown.ts";

type Schema = {
  type?: string;
  enum?: unknown[];
  minLength?: number;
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
    if (value.length < (schema.minLength ?? 0)) return [`${path} is shorter than ${schema.minLength}`];
  }
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([[htmlToMarkdown.name, htmlToMarkdown]]);

test("the schema check rejects a property named like an inherited one", () => {
  const input = JSON.parse('{"html": "a", "constructor": "b", "toString": "c"}');
  assert.deepEqual(schemaProblems(htmlToMarkdown.input as Schema, input, "input"), [
    "input.constructor is not allowed",
    "input.toString is not allowed",
  ]);
});

test("the schema check does not take an inherited name as a required property", () => {
  const schema: Schema = { type: "object", required: ["constructor"], properties: {}, additionalProperties: false };
  assert.deepEqual(schemaProblems(schema, {}, "input"), ["input.constructor is required"]);
});

for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
  const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const isFault = name.endsWith(".fault.json");
  const operation = operations.get(fixture.operation);

  test(`fixture ${name} names a real operation`, () => {
    assert.ok(operation, `unknown operation ${fixture.operation}`);
  });

  if (!operation) continue;

  if (isFault) {
    test(`fixture ${name} fails the input schema`, () => {
      assert.notDeepEqual(schemaProblems(operation.input as Schema, fixture.input, "input"), []);
    });
    test(`fixture ${name} is rejected by the handler`, async () => {
      await assert.rejects(async () => operation.handler(fixture.input, {} as never), { message: fixture.error });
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
