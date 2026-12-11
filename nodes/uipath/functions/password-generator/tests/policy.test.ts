import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { entropyBits, resolvePolicy, type PolicyInput } from "../functions/_policy.ts";

function rejects(input: PolicyInput, code: string, message: RegExp) {
  assert.throws(
    () => resolvePolicy(input),
    (error: unknown) => error instanceof FunctionError && error.errorCode === code && message.test(error.message),
  );
}

describe("impossible policies are rejected with a clear error", () => {
  test("minimum counts above the length", () => {
    rejects({ length: 6, minUppercase: 3, minLowercase: 3, minDigits: 1 }, "IMPOSSIBLE_POLICY", /need 8 characters, but length is 6/);
  });

  test("default minimums of 1 per class above a tiny length", () => {
    rejects({ length: 3 }, "IMPOSSIBLE_POLICY", /need 4 characters, but length is 3/);
  });

  test("a leading letter counts toward the minimums when no letter minimum is set", () => {
    rejects({ length: 3, uppercase: false, lowercase: true, minLowercase: 0, minDigits: 1, minSymbols: 2, startWithLetter: true }, "IMPOSSIBLE_POLICY", /including the leading letter/);
  });

  test("no class left", () => {
    rejects({ uppercase: false, lowercase: false, digits: false, symbols: false }, "IMPOSSIBLE_POLICY", /No characters are left/);
  });

  test("every character of a class excluded while a minimum asks for it", () => {
    rejects({ minDigits: 2, excludeCharacters: "0123456789" }, "IMPOSSIBLE_POLICY", /minDigits is 2 but every digits character is excluded/);
  });

  test("a minimum for a class that is turned off", () => {
    rejects({ digits: false, minDigits: 2 }, "INVALID_POLICY", /minDigits is 2 but digits is turned off/);
  });

  test("no repeats with a length above the pool", () => {
    rejects({ length: 12, uppercase: false, lowercase: false, symbols: false, minDigits: 1, noRepeatedCharacters: true }, "IMPOSSIBLE_POLICY", /only 10 different characters/);
  });

  test("no repeats with a class minimum above its pool", () => {
    rejects({ length: 12, uppercase: false, lowercase: false, digits: true, symbols: true, customSymbols: "!?", minSymbols: 3, noRepeatedCharacters: true }, "IMPOSSIBLE_POLICY", /minimum for symbols is 3 but only 2/);
  });

  test("a leading letter with no letters", () => {
    rejects({ uppercase: false, lowercase: false, startWithLetter: true }, "IMPOSSIBLE_POLICY", /startWithLetter needs uppercase or lowercase/);
  });

  test("custom symbols that hold a letter, a digit or a space", () => {
    for (const bad of ["!a", "!1", "! ", "!\n"]) rejects({ customSymbols: bad }, "INVALID_POLICY", /may hold only symbols/);
  });

  test("custom symbols while symbols are off", () => {
    rejects({ symbols: false, customSymbols: "!" }, "INVALID_POLICY", /customSymbols is set but symbols is false/);
  });

  test("length and count outside their range", () => {
    for (const length of [0, 129, 1.5, -1]) rejects({ length }, "INVALID_POLICY", /length must be a whole number from 1 to 128/);
    for (const count of [0, 101, 2.5]) rejects({ count }, "INVALID_POLICY", /count must be a whole number from 1 to 100/);
    rejects({ minDigits: -1 }, "INVALID_POLICY", /minDigits must be a whole number/);
  });
});

describe("resolution", () => {
  test("defaults give 16 characters, 1 password and the four classes at minimum 1", () => {
    const policy = resolvePolicy({});
    assert.equal(policy.length, 16);
    assert.equal(policy.count, 1);
    assert.deepEqual(policy.classes.map((c) => [c.name, c.min]), [["uppercase", 1], ["lowercase", 1], ["digits", 1], ["symbols", 1]]);
  });

  test("an excluded-out class with no explicit minimum is dropped instead of failing", () => {
    const policy = resolvePolicy({ excludeCharacters: "0123456789" });
    assert.deepEqual(policy.classes.map((c) => c.name), ["uppercase", "lowercase", "symbols"]);
  });

  test("exclusions remove characters from every class, and ambiguous characters are the documented set", () => {
    const policy = resolvePolicy({ excludeAmbiguous: true, excludeCharacters: "aA" });
    for (const c of "0Oo1lI|aA") assert.ok(!policy.union.includes(c), c);
    assert.equal(policy.union.length, 26 + 26 + 10 + 23 - 6 - 2);
  });

  test("custom symbols replace the default set and drop duplicates", () => {
    const policy = resolvePolicy({ customSymbols: "!!@@#" });
    assert.deepEqual(policy.classes.find((c) => c.name === "symbols")?.pool, ["!", "@", "#"]);
  });
});

describe("entropy estimate", () => {
  test("is length times log2 of the pool", () => {
    assert.equal(entropyBits(resolvePolicy({ length: 10, uppercase: false, lowercase: false, symbols: false, minDigits: 0 })), 33.2);
  });

  test("shrinks when characters may not repeat", () => {
    const base = { length: 10, uppercase: false, lowercase: false, symbols: false, minDigits: 0 };
    assert.equal(entropyBits(resolvePolicy({ ...base, noRepeatedCharacters: true })), 21.8);
  });

  test("a leading letter limits the first position to letters", () => {
    const bits = entropyBits(resolvePolicy({ length: 2, digits: false, symbols: false, startWithLetter: true }));
    assert.equal(bits, Math.round((Math.log2(52) + Math.log2(52)) * 10) / 10);
  });
});
