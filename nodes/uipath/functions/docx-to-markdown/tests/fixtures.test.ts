import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import docxToMarkdown from "../functions/docxToMarkdown.ts";

type Schema = {
  type?: string;
  enum?: unknown[];
  minLength?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
};

function schemaProblems(schema: Schema, value: unknown, path: string): string[] {
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path} must be an object`];
    const record = value as Record<string, unknown>;
    const problems: string[] = [];
    for (const key of schema.required ?? []) if (!Object.hasOwn(record, key)) problems.push(`${path}.${key} is required`);
    for (const [key, item] of Object.entries(record)) {
      const child = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties?.[key] : undefined;
      if (child) problems.push(...schemaProblems(child, item, `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key} is not allowed`);
    }
    return problems;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return [`${path} must be an array`];
    return value.flatMap((item, i) => (schema.items ? schemaProblems(schema.items, item, `${path}[${i}]`) : []));
  }
  if (schema.type === "string") {
    if (typeof value !== "string") return [`${path} must be a string`];
    if (schema.enum && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(", ")}`];
    if (schema.minLength !== undefined && value.length < schema.minLength) return [`${path} is shorter than ${schema.minLength}`];
  }
  if (schema.type === "integer" && !Number.isInteger(value)) return [`${path} must be an integer`];
  if (schema.type === "boolean" && typeof value !== "boolean") return [`${path} must be a boolean`];
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([[docxToMarkdown.name, docxToMarkdown]]);

test("the schema check rejects a property named like an inherited one", () => {
  const input = JSON.parse('{"contentBase64": "a", "constructor": "b"}');
  assert.deepEqual(schemaProblems(docxToMarkdown.input as Schema, input, "input"), ["input.constructor is not allowed"]);
});

test("the schema check rejects a bad enum value and a missing field", () => {
  assert.deepEqual(schemaProblems(docxToMarkdown.input as Schema, { contentBase64: "a", images: "zip", format: "html" }, "input"), [
    "input.images must be one of , reference, inline, omit",
    "input.format must be one of , markdown, text",
  ]);
  assert.deepEqual(schemaProblems(docxToMarkdown.input as Schema, {}, "input"), ["input.contentBase64 is required"]);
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
