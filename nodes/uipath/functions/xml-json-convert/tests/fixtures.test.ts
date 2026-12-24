import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import xmlJsonConvert, { countCharacters, MAX_TEXT_CHARS } from "../functions/xml-json-convert.ts";

type Schema = {
  type?: string;
  enum?: unknown[];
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
    if (schema.enum && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(", ")}`];
    // maxLength of a JSON Schema counts characters, not UTF-16 units.
    if (schema.maxLength !== undefined && countCharacters(value) > schema.maxLength) return [`${path} is longer than ${schema.maxLength}`];
  }
  if (schema.type === "boolean" && typeof value !== "boolean") return [`${path} must be a boolean`];
  return [];
}

const dir = new URL("../fixtures/", import.meta.url);
const operations = new Map([["xmljsonconvert", xmlJsonConvert]]);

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
  const input = xmlJsonConvert.input as Schema;
  const base = { direction: "xmlToJson", text: "<a/>" };
  assert.deepEqual(schemaProblems(input, { ...base, extra: 1 }, "input"), ["input.extra is not allowed"]);
  assert.deepEqual(schemaProblems(input, { text: "<a/>" }, "input"), ["input.direction is required"]);
  assert.deepEqual(schemaProblems(input, { ...base, direction: "xmlToYaml" }, "input"), ["input.direction must be one of xmlToJson, jsonToXml"]);
  assert.deepEqual(schemaProblems(input, { ...base, pretty: "yes" }, "input"), ["input.pretty must be a boolean"]);
  assert.deepEqual(schemaProblems(input, { ...base, rootName: "x".repeat(201) }, "input"), ["input.rootName is longer than 200"]);
  const output = xmlJsonConvert.output as Schema;
  assert.deepEqual(schemaProblems(output, { direction: "xmlToJson", result: "{}", more: 1 }, "output"), ["output.more is not allowed"]);
});

test("the input schema caps the text at the handler limit", () => {
  const input = xmlJsonConvert.input as Schema;
  const at = `<a>${"x".repeat(MAX_TEXT_CHARS - 7)}</a>`;
  assert.deepEqual(schemaProblems(input, { direction: "xmlToJson", text: at }, "input"), []);
  assert.deepEqual(schemaProblems(input, { direction: "xmlToJson", text: `${at} ` }, "input"), [`input.text is longer than ${MAX_TEXT_CHARS}`]);
  const output = xmlJsonConvert.handler({ direction: "xmlToJson", text: at }, {} as never) as { result: string };
  assert.equal(output.result.length, MAX_TEXT_CHARS + 1);
  // An emoji is one character for the schema and for the handler, though it is two UTF-16 units.
  const emoji = `<a>${"😀".repeat(2_500_000)}</a>`;
  assert.equal(emoji.length, 5_000_007);
  assert.deepEqual(schemaProblems(input, { direction: "xmlToJson", text: emoji }, "input"), []);
  const kept = xmlJsonConvert.handler({ direction: "xmlToJson", text: emoji }, {} as never) as { result: string };
  assert.equal(countCharacters(kept.result), 2_500_008);
  const over = `<a>${"😀".repeat(MAX_TEXT_CHARS - 6)}</a>`;
  assert.deepEqual(schemaProblems(input, { direction: "xmlToJson", text: over }, "input"), [`input.text is longer than ${MAX_TEXT_CHARS}`]);
  assert.throws(() => xmlJsonConvert.handler({ direction: "xmlToJson", text: over }, {} as never), /The text has 5000001 characters/);
  const json = `{"a":"${"😀".repeat(2_500_000)}"}`;
  assert.equal((xmlJsonConvert.handler({ direction: "jsonToXml", text: json }, {} as never) as { result: string }).result, emoji);
});
