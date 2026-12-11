import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import node from "../functions/tableOperations.ts";
import { OPERATIONS } from "../functions/_types.ts";
import { problems, type Schema } from "./validate-schema.ts";

const FAULT_SUFFIX = ".fault.json";
const dir = new URL("../fixtures/", import.meta.url);
const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
const template = JSON.parse(readFileSync(new URL("../uipath-extensions.json", import.meta.url), "utf8")) as { operations: { name: string }[] };

type Fixture = { operation: string; input: Record<string, unknown>; output?: Record<string, unknown> };
const load = (name: string) => JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Fixture;

describe("fixtures", () => {
  test("cover every operation with a success case", () => {
    const used = new Set(names.filter((name) => !name.endsWith(FAULT_SUFFIX)).map((name) => load(name).input.operation));
    assert.deepEqual([...OPERATIONS].filter((operation) => !used.has(operation)), []);
  });

  test("hold a fault case for bad input", () => {
    assert.ok(names.filter((name) => name.endsWith(FAULT_SUFFIX)).length >= 3);
  });

  for (const name of names) {
    const fixture = load(name);
    test(`${name} names the operation of the template`, () => {
      assert.deepEqual(template.operations.map((operation) => operation.name), [fixture.operation]);
      assert.equal(node.name, fixture.operation);
    });
    if (name.endsWith(FAULT_SUFFIX)) {
      test(`${name} is rejected by the input schema`, () => {
        assert.notDeepEqual(problems(node.input as Schema, fixture.input), []);
      });
    } else {
      test(`${name} matches both schemas and the handler`, async () => {
        assert.deepEqual(problems(node.input as Schema, fixture.input), []);
        const output = await node.handler(fixture.input as never, {} as never);
        assert.deepEqual(output, fixture.output);
        assert.deepEqual(problems(node.output as Schema, output), []);
      });
    }
  }
});
