import assert from "node:assert/strict";
import { describe, test } from "node:test";
import node from "../functions/tableOperations.ts";
import { OPERATIONS } from "../functions/_types.ts";
import { problems, type Schema } from "./validate-schema.ts";

const input = node.input as Schema & { properties: Record<string, Schema & { description?: string }> };
const output = node.output as Schema;
const check = (value: unknown) => problems(input, value);

describe("input schema", () => {
  test("lists every operation in the enum", () => {
    assert.deepEqual(input.properties.operation?.enum, [...OPERATIONS]);
  });

  test("accepts the smallest input and the unset values a form sends", () => {
    assert.deepEqual(check({ operation: "limit", rows: [] }), []);
    assert.deepEqual(
      check({ operation: "sort", rows: [{ a: 1 }], sortBy: [{ column: "a", direction: "", type: "", nulls: "" }], match: "", keep: "", joinType: "", collision: "" }),
      [],
    );
  });

  test("rejects a missing rows, an unknown field and a bad enum", () => {
    assert.notDeepEqual(check({ operation: "sort" }), []);
    assert.notDeepEqual(check({ operation: "sort", rows: [], extra: 1 }), []);
    assert.notDeepEqual(check({ operation: "sort", rows: [], sortBy: [{ column: "a", direction: "up" }] }), []);
    assert.notDeepEqual(check({ operation: "filter", rows: [], conditions: [{ column: "a", operator: "like" }] }), []);
  });

  test("rows must be a list of objects and at most 50000 long", () => {
    assert.notDeepEqual(check({ operation: "limit", rows: [1] }), []);
    assert.notDeepEqual(check({ operation: "limit", rows: [[1]] }), []);
    assert.notDeepEqual(check({ operation: "limit", rows: new Array(50_001).fill({}) }), []);
  });

  test("limit and offset must be whole numbers of 0 or more", () => {
    assert.notDeepEqual(check({ operation: "limit", rows: [], limit: -1 }), []);
    assert.notDeepEqual(check({ operation: "limit", rows: [], offset: 0.5 }), []);
  });

  test("condition values may be text, number, boolean or null", () => {
    for (const value of ["a", 1, true, null]) {
      assert.deepEqual(check({ operation: "filter", rows: [], conditions: [{ column: "a", operator: "equals", value }] }), []);
    }
    assert.notDeepEqual(check({ operation: "filter", rows: [], conditions: [{ column: "a", operator: "equals", value: {} }] }), []);
  });

  test("every property has a description", () => {
    for (const [name, property] of Object.entries(input.properties)) assert.ok(property.description, `${name} has no description`);
  });
});

describe("output schema", () => {
  test("is closed and requires operation, count and inputCount", () => {
    assert.equal(output.additionalProperties, false);
    assert.deepEqual(output.required, ["operation", "count", "inputCount"]);
  });
});
