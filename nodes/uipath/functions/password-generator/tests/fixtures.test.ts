import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import node from "../functions/passwordGenerator.ts";
import type { PolicyInput } from "../functions/_policy.ts";
import { violations } from "./helpers.ts";
import { problems, type Schema } from "./validate-schema.ts";

const FAULT_SUFFIX = ".fault.json";
const dir = new URL("../fixtures/", import.meta.url);
const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
const template = JSON.parse(readFileSync(new URL("../uipath-extensions.json", import.meta.url), "utf8")) as { operations: { name: string }[] };

type Output = { passwords: string[]; length: number; poolSize: number; entropyBits: number };
type Fixture = { operation: string; input: PolicyInput; output?: Output };
const load = (name: string) => JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Fixture;

describe("fixtures", () => {
  test("declares the enabled character classes as defaults for Studio", () => {
    const { properties } = node.input as { properties: Record<string, { default?: boolean }> };
    for (const name of ["uppercase", "lowercase", "digits", "symbols"]) {
      assert.equal(properties[name]?.default, true, name);
    }
  });

  test("hold at least one success and one fault fixture", () => {
    assert.ok(names.some((name) => !name.endsWith(FAULT_SUFFIX)));
    assert.ok(names.some((name) => name.endsWith(FAULT_SUFFIX)));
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
      continue;
    }

    test(`${name} matches both schemas`, () => {
      assert.deepEqual(problems(node.input as Schema, fixture.input), []);
      assert.deepEqual(problems(node.output as Schema, fixture.output), []);
    });

    test(`${name} holds only for passwords the policy would allow, and the handler agrees on the fixed fields`, async () => {
      const expected = fixture.output as Output;
      assert.equal(expected.passwords.length, fixture.input.count ?? 1);
      for (const password of expected.passwords) assert.deepEqual(violations(fixture.input, password), [], password);

      const actual = (await node.handler(fixture.input as never, {} as never)) as Output;
      assert.deepEqual(problems(node.output as Schema, actual), []);
      assert.equal(actual.passwords.length, expected.passwords.length);
      for (const password of actual.passwords) assert.deepEqual(violations(fixture.input, password), [], password);
      assert.deepEqual([actual.length, actual.poolSize, actual.entropyBits], [expected.length, expected.poolSize, expected.entropyBits]);
    });
  }
});
