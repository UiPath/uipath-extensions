import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { FunctionError } from "@uipath/coded-functions-js-sdk";
import textChunkFunction from "../functions/text-chunk.ts";

type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  minimum?: number;
};

function schemaProblems(schema: Schema, value: unknown, path: string): string[] {
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return [`${path} must be an object`];
    }
    const record = value as Record<string, unknown>;
    const problems: string[] = [];
    for (const key of schema.required ?? []) {
      if (!(key in record)) problems.push(`${path}.${key} is required`);
    }
    for (const [key, item] of Object.entries(record)) {
      const child = schema.properties?.[key];
      if (child) problems.push(...schemaProblems(child, item, `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key} is not allowed`);
    }
    return problems;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return [`${path} must be an array`];
    const item = schema.items;
    return item ? value.flatMap((entry, index) => schemaProblems(item, entry, `${path}[${index}]`)) : [];
  }
  if (schema.type === "string") {
    return typeof value === "string" ? [] : [`${path} must be a string`];
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value)) return [`${path} must be an integer`];
    if (schema.minimum !== undefined && (value as number) < schema.minimum) {
      return [`${path} must be at least ${schema.minimum}`];
    }
    return [];
  }
  return schema.type === undefined ? [] : [`${path} has the unsupported schema type ${schema.type}`];
}

const dir = new URL("../fixtures/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("../uipath-extensions.json", import.meta.url), "utf8")) as {
  operations: { name: string }[];
};
const operations = new Map(manifest.operations.map((entry) => [entry.name, textChunkFunction]));

test("the manifest declares exactly one operation", () => {
  assert.equal(manifest.operations.length, 1);
});

for (const name of readdirSync(dir)
  .filter((file) => file.endsWith(".json"))
  .sort()) {
  const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  if (fixture.textRepeat) {
    fixture.input.text = fixture.textRepeat.unit.repeat(fixture.textRepeat.times);
  }
  const operation = operations.get(fixture.operation);

  test(`fixture ${name} names a real operation`, () => {
    assert.ok(operation, `unknown operation ${fixture.operation}`);
  });

  if (!operation) continue;

  test(`fixture ${name} passes the input schema`, () => {
    assert.deepEqual(schemaProblems(operation.input as Schema, fixture.input, "input"), []);
  });
  if (fixture.error) {
    test(`fixture ${name} fails with its error`, async () => {
      await assert.rejects(
        async () => operation.handler(fixture.input, {} as never),
        (error: unknown) => {
          assert.ok(error instanceof FunctionError);
          assert.equal(error.errorCode, fixture.error.errorCode);
          for (const part of fixture.error.messageIncludes) assert.ok(error.message.includes(part), error.message);
          return true;
        },
      );
    });
    continue;
  }
  test(`fixture ${name} produces its output and passes the output schema`, async () => {
    const output = await operation.handler(fixture.input, {} as never);
    assert.deepEqual(output, fixture.output);
    assert.deepEqual(schemaProblems(operation.output as Schema, output, "output"), []);
  });
}
