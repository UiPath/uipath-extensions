import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDoi, normalizeDoi } from "../functions/_match.ts";
import { labeledSet, realHoldout } from "./labeled-set.ts";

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

  it("holds a 20-reference real holdout with CJK and Cyrillic titles and a DOI with trailing punctuation", () => {
    assert.equal(realHoldout.length, 20);
    assert.ok(realHoldout.every((item) => item.label === "real"));
    assert.ok(
      realHoldout.filter((item) =>
        /[\p{Script=Han}\p{Script=Cyrillic}]/u.test(item.title),
      ).length >= 3,
    );
    assert.ok(realHoldout.some((item) => item.doi?.endsWith(".")));
  });
});
