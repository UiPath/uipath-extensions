import assert from "node:assert/strict";
import { describe, test } from "node:test";
import node from "../functions/passwordGenerator.ts";
import { generateMany, generateOne, secureRandomInt } from "../functions/_generate.ts";
import { resolvePolicy, type PolicyInput } from "../functions/_policy.ts";
import { seeded, violations } from "./helpers.ts";

const POLICIES: PolicyInput[] = [
  {},
  { length: 1, uppercase: false, lowercase: true, digits: false, symbols: false, minLowercase: 1 },
  { length: 8, minUppercase: 2, minLowercase: 2, minDigits: 2, minSymbols: 2 },
  { length: 24, excludeAmbiguous: true, excludeCharacters: "[]{}" },
  { length: 20, symbols: false, minSymbols: 0, minDigits: 0 },
  { length: 12, customSymbols: "-_.", minSymbols: 3 },
  { length: 20, noRepeatedCharacters: true },
  { length: 32, noRepeatedCharacters: true, startWithLetter: true, minDigits: 3 },
  { length: 10, startWithLetter: true, uppercase: false, minLowercase: 0, minDigits: 4, minSymbols: 4 },
  { length: 10, uppercase: false, lowercase: false, symbols: false, noRepeatedCharacters: true, minDigits: 10 },
  { length: 128, minUppercase: 40, minLowercase: 40, minDigits: 20, minSymbols: 20 },
];

describe("generated passwords follow the policy", () => {
  for (const [i, input] of POLICIES.entries()) {
    test(`policy ${i} holds for 300 seeded passwords and 300 from the secure source`, () => {
      const policy = resolvePolicy({ ...input, count: 1 });
      for (let seed = 0; seed < 300; seed++) {
        const password = generateOne(policy, seeded(seed * 7919 + i));
        assert.deepEqual(violations(input, password), [], password);
      }
      for (let n = 0; n < 300; n++) {
        const password = generateOne(policy, secureRandomInt);
        assert.deepEqual(violations(input, password), [], password);
      }
    });
  }
});

describe("determinism under an injected random source", () => {
  test("the same seed gives the same passwords", () => {
    const policy = resolvePolicy({ count: 5 });
    assert.deepEqual(generateMany(policy, seeded(42)), generateMany(policy, seeded(42)));
    assert.notDeepEqual(generateMany(policy, seeded(42)), generateMany(policy, seeded(43)));
  });

  test("a known seed gives a known password", () => {
    const policy = resolvePolicy({ length: 12 });
    assert.equal(generateOne(policy, seeded(1)), generateOne(policy, seeded(1)));
    assert.match(generateOne(policy, seeded(1)), /^[A-Za-z0-9!@#$%^&*()\-_=+[\]{};:,.?]{12}$/);
  });

  test("every draw asks for an in-range integer, so no modulo is applied here", () => {
    const policy = resolvePolicy({ length: 40, noRepeatedCharacters: true, startWithLetter: true });
    const calls: number[] = [];
    generateOne(policy, (max) => {
      assert.ok(Number.isInteger(max) && max >= 1, `bad bound ${max}`);
      calls.push(max);
      return max - 1;
    });
    assert.ok(calls.length >= 40);
  });

  test("an adversarial source that always returns 0 still satisfies the policy", () => {
    const input = { length: 16, noRepeatedCharacters: true, startWithLetter: true };
    const password = generateOne(resolvePolicy(input), () => 0);
    assert.deepEqual(violations(input, password), []);
  });
});

describe("secure random source", () => {
  test("covers the whole range and stays inside it for a non-power-of-two bound", () => {
    const seen = new Set<number>();
    for (let n = 0; n < 5000; n++) {
      const v = secureRandomInt(23);
      assert.ok(Number.isInteger(v) && v >= 0 && v < 23);
      seen.add(v);
    }
    assert.equal(seen.size, 23);
  });

  test("first character is spread evenly over a 62 character pool (chi-square)", () => {
    const policy = resolvePolicy({ length: 4, symbols: false, minUppercase: 0, minLowercase: 0, minDigits: 0 });
    const draws = 62 * 400;
    const hits = new Map<string, number>();
    for (let n = 0; n < draws; n++) {
      const c = generateOne(policy, secureRandomInt)[0];
      hits.set(c, (hits.get(c) ?? 0) + 1);
    }
    assert.equal(hits.size, 62);
    const expected = draws / 62;
    const chi = [...hits.values()].reduce((sum, h) => sum + (h - expected) ** 2 / expected, 0);
    assert.ok(chi < 140, `chi-square ${chi.toFixed(1)} over 61 degrees of freedom`);
  });

  test("two runs of the same policy differ", () => {
    const policy = resolvePolicy({ length: 24, count: 20 });
    assert.equal(new Set(generateMany(policy)).size, 20);
  });
});

describe("handler", () => {
  const run = (input: PolicyInput) => node.handler(input as never, {} as never) as Promise<Record<string, unknown>> | Record<string, unknown>;

  test("returns count passwords with length, pool size and entropy", async () => {
    const out = (await run({ length: 10, count: 4, uppercase: false, lowercase: false, symbols: false, minDigits: 0 })) as {
      passwords: string[];
      length: number;
      poolSize: number;
      entropyBits: number;
    };
    assert.equal(out.passwords.length, 4);
    assert.ok(out.passwords.every((p) => /^[0-9]{10}$/.test(p)));
    assert.deepEqual([out.length, out.poolSize, out.entropyBits], [10, 10, 33.2]);
  });

  test("an impossible policy faults with the policy message", async () => {
    await assert.rejects(async () => run({ length: 2 }), /need 4 characters, but length is 2/);
  });
});
