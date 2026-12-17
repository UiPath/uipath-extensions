import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDoi, normalizeDoi } from "../functions/_match.ts";
import { edgeCases, labeledSet } from "./labeled-set.ts";

describe("labeled set", () => {
  it("holds 20 real references (15 with a DOI) and 20 fabricated ones (10 with a DOI)", () => {
    const real = labeledSet.filter((item) => item.label === "real");
    const fabricated = labeledSet.filter((item) => item.label === "fabricated");
    assert.equal(real.length, 20);
    assert.equal(fabricated.length, 20);
    assert.equal(real.filter((item) => item.doi).length, 15);
    assert.equal(fabricated.filter((item) => item.doi).length, 10);
    assert.ok(
      labeledSet.every((item) => !item.doi || isDoi(normalizeDoi(item.doi))),
    );
    assert.equal(new Set(labeledSet.map((item) => item.id)).size, 40);
  });

  it("holds 20 real edge cases with CJK and Cyrillic titles and a DOI with trailing punctuation", () => {
    assert.equal(edgeCases.length, 20);
    assert.ok(edgeCases.every((item) => item.label === "real"));
    assert.equal(new Set(edgeCases.map((item) => item.id)).size, 20);
    assert.ok(
      edgeCases.filter((item) =>
        /[\p{Script=Han}\p{Script=Cyrillic}]/u.test(item.title),
      ).length >= 3,
    );
    assert.ok(edgeCases.some((item) => item.doi?.endsWith(".")));
  });

  it("gives every edge case a title and a DOI that survives normalizing", () => {
    for (const item of edgeCases) {
      assert.ok(item.title.trim() !== "", item.id);
      if (item.doi) assert.ok(isDoi(normalizeDoi(item.doi)), item.id);
    }
  });
});
