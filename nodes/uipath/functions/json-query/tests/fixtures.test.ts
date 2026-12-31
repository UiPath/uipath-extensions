import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import jsonQuery, { countCharacters, MAX_JSON_CHARS, MAX_QUERY_CHARS } from "../functions/json-query.ts";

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
    // minLength and maxLength of a JSON Schema count characters, not UTF-16 units.
    if (schema.minLength !== undefined && countCharacters(value) < schema.minLength) return [`${path} is shorter than ${schema.minLength}`];
    if (schema.maxLength !== undefined && countCharacters(value) > schema.maxLength) return [`${path} is longer than ${schema.maxLength}`];
  }
  if (schema.type === "array" && !Array.isArray(value)) return [`${path} must be an array`];
  if (schema.type === "integer" && !Number.isInteger(value)) return [`${path} must be an integer`];
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([["jsonquery", jsonQuery]]);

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
  const input = jsonQuery.input as Schema;
  assert.deepEqual(schemaProblems(input, { json: "{}", query: "$", extra: 1 }, "input"), ["input.extra is not allowed"]);
  assert.deepEqual(schemaProblems(input, { json: "{}" }, "input"), ["input.query is required"]);
  assert.deepEqual(schemaProblems(input, { json: 5, query: "$" }, "input"), ["input.json must be a string"]);
  assert.deepEqual(schemaProblems(input, { json: "{}", query: "" }, "input"), ["input.query is shorter than 1"]);
  assert.deepEqual(schemaProblems(input, [], "input"), ["input must be an object"]);
  const output = jsonQuery.output as Schema;
  assert.deepEqual(schemaProblems(output, { result: "[]", count: 0, matches: [], more: true }, "output"), ["output.more is not allowed"]);
  assert.deepEqual(schemaProblems(output, { result: "[]", count: 0.5, matches: {} }, "output"), [
    "output.count must be an integer",
    "output.matches must be an array",
  ]);
});

test("the input schema caps the text and the query at the handler limits", () => {
  const input = jsonQuery.input as Schema;
  const json = `"${"a".repeat(MAX_JSON_CHARS - 2)}"`;
  const query = `$.${"a".repeat(MAX_QUERY_CHARS - 2)}`;
  assert.deepEqual(schemaProblems(input, { json, query }, "input"), []);
  assert.deepEqual(schemaProblems(input, { json: `${json} `, query }, "input"), [`input.json is longer than ${MAX_JSON_CHARS}`]);
  assert.deepEqual(schemaProblems(input, { json, query: `${query}a` }, "input"), [`input.query is longer than ${MAX_QUERY_CHARS}`]);
  assert.deepEqual(jsonQuery.handler({ json, query }, {} as never), { result: "[]", count: 0, matches: [] });
  // An emoji is one character for the schema and for the handler, though it is two UTF-16 units.
  const emojiQuery = `$.${"😀".repeat(MAX_QUERY_CHARS - 2)}`;
  assert.equal(emojiQuery.length, 2 * MAX_QUERY_CHARS - 2);
  assert.deepEqual(schemaProblems(input, { json: "{}", query: emojiQuery }, "input"), []);
  assert.deepEqual(jsonQuery.handler({ json: "{}", query: emojiQuery }, {} as never), { result: "[]", count: 0, matches: [] });
  assert.deepEqual(schemaProblems(input, { json: "{}", query: `${emojiQuery}😀` }, "input"), [`input.query is longer than ${MAX_QUERY_CHARS}`]);
  assert.throws(() => jsonQuery.handler({ json: "{}", query: `${emojiQuery}😀` }, {} as never), /The query has 1001 characters/);
  const emojiJson = `"${"😀".repeat(MAX_JSON_CHARS - 2)}"`;
  assert.deepEqual(schemaProblems(input, { json: emojiJson, query: "$.a" }, "input"), []);
  assert.deepEqual(jsonQuery.handler({ json: emojiJson, query: "$.a" }, {} as never), { result: "[]", count: 0, matches: [] });
  assert.throws(() => jsonQuery.handler({ json: `${emojiJson} `, query: "$.a" }, {} as never), /The JSON has 5000001 characters/);
});
