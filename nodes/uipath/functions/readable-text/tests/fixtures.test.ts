import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import readableText, { MAX_HTML_CHARS } from "../functions/readable-text.ts";

type Schema = {
  type?: string;
  minLength?: number;
  maxLength?: number;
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
    if (schema.minLength !== undefined && value.length < schema.minLength) return [`${path} is shorter than ${schema.minLength}`];
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${path} is longer than ${schema.maxLength}`];
  }
  if (schema.type === "integer" && !Number.isInteger(value)) return [`${path} must be an integer`];
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([["readabletext", readableText]]);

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

test("the input schema caps the HTML at the handler limit", () => {
  const input = readableText.input as Schema;
  const at = `<p>${"x".repeat(MAX_HTML_CHARS - 7)}</p>`;
  assert.deepEqual(schemaProblems(input, { html: at }, "input"), []);
  assert.deepEqual(schemaProblems(input, { html: `${at} ` }, "input"), [`input.html is longer than ${MAX_HTML_CHARS}`]);
  assert.deepEqual(schemaProblems(input, { html: "" }, "input"), ["input.html is shorter than 1"]);
});
