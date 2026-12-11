import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, people, rowsOf } from "./helpers.ts";

const sales = [
  { region: "N", rep: "a", amount: "10.5", units: 1 },
  { region: "S", rep: "b", amount: 4, units: 2 },
  { region: "N", rep: "c", amount: null, units: 3 },
  { region: "N", rep: "a", amount: "0.25", units: 4 },
  { region: null, rep: "d", amount: 1, units: 5 },
  { rep: "e", amount: 2, units: 6 },
];

describe("groupBy", () => {
  test("groups in order of first appearance and puts missing and null keys in one group", () => {
    const rows = rowsOf({ operation: "groupBy", rows: sales, keys: ["region"], aggregates: [{ function: "count" }] });
    assert.deepEqual(rows, [{ region: "N", count: 3 }, { region: "S", count: 1 }, { region: null, count: 2 }]);
  });

  test("sums numbers and numeric text, skips empties and avoids float noise", () => {
    const rows = rowsOf({
      operation: "groupBy",
      rows: sales,
      keys: ["region"],
      aggregates: [{ function: "sum", column: "amount" }, { function: "avg", column: "amount" }, { function: "countNonEmpty", column: "amount" }],
    });
    assert.deepEqual(rows[0], { region: "N", sum_amount: 10.75, avg_amount: 5.375, countNonEmpty_amount: 2 });
    assert.equal(rowsOf({ operation: "groupBy", rows: [{ v: 0.1 }, { v: 0.2 }], aggregates: [{ function: "sum", column: "v" }] })[0]?.sum_v, 0.3);
  });

  test("sum of no values is 0 and avg, min and max of no values are null", () => {
    const rows = rowsOf({
      operation: "groupBy",
      rows: [{ v: null }, { v: "" }, {}],
      aggregates: [{ function: "sum", column: "v" }, { function: "avg", column: "v" }, { function: "min", column: "v" }, { function: "max", column: "v" }],
    });
    assert.deepEqual(rows, [{ sum_v: 0, avg_v: null, min_v: null, max_v: null }]);
  });

  test("min and max use numbers for a numeric column and text otherwise, and return the cell", () => {
    const numbers = rowsOf({ operation: "groupBy", rows: [{ v: "9" }, { v: "10" }], aggregates: [{ function: "min", column: "v" }, { function: "max", column: "v" }] });
    assert.deepEqual(numbers, [{ min_v: "9", max_v: "10" }]);
    const text = rowsOf({ operation: "groupBy", rows: [{ v: "9" }, { v: "10" }, { v: "x" }], aggregates: [{ function: "min", column: "v" }, { function: "max", column: "v" }] });
    assert.deepEqual(text, [{ min_v: "10", max_v: "x" }]);
  });

  test("first and last return the value of the first and last row, even when empty", () => {
    const rows = rowsOf({
      operation: "groupBy",
      rows: sales,
      keys: ["region"],
      aggregates: [{ function: "first", column: "amount" }, { function: "last", column: "amount", as: "lastAmount" }],
    });
    assert.deepEqual(rows[0], { region: "N", first_amount: "10.5", lastAmount: "0.25" });
    assert.deepEqual(rows[2], { region: null, first_amount: 1, lastAmount: 2 });
    assert.deepEqual(rowsOf({ operation: "groupBy", rows: [{ a: 1 }, {}], aggregates: [{ function: "last", column: "a" }] }), [{ last_a: null }]);
  });

  test("distinctCount counts different non-empty values by their text", () => {
    const rows = rowsOf({ operation: "groupBy", rows: [{ v: 1 }, { v: "1" }, { v: 2 }, { v: null }, { v: "" }], aggregates: [{ function: "distinctCount", column: "v" }] });
    assert.deepEqual(rows, [{ distinctCount_v: 2 }]);
  });

  test("groups on several keys and keeps the original type of the key", () => {
    const rows = rowsOf({ operation: "groupBy", rows: people, keys: ["city", "age"], aggregates: [{ function: "count", as: "n" }] });
    assert.equal(rows.length, 5);
    assert.equal(rows[0]?.age, "30");
  });

  test("no keys aggregates the whole table into one row, and an empty table into none", () => {
    assert.deepEqual(rowsOf({ operation: "groupBy", rows: people, aggregates: [{ function: "count" }] }), [{ count: 5 }]);
    assert.deepEqual(rowsOf({ operation: "groupBy", rows: [], aggregates: [{ function: "count" }] }), []);
  });

  test("fails on text in a numeric aggregate, naming the column", () => {
    fails({ operation: "groupBy", rows: people, aggregates: [{ function: "sum", column: "name" }] }, "NOT_A_NUMBER", '"Bea"');
  });

  test("fails when a sum overflows", () => {
    fails({ operation: "groupBy", rows: [{ v: 1e308 }, { v: 1e308 }], aggregates: [{ function: "sum", column: "v" }] }, "NUMBER_OVERFLOW");
  });

  test("fails on bad aggregate definitions and clashing result names", () => {
    fails({ operation: "groupBy", rows: people }, "INVALID_INPUT", "aggregates");
    fails({ operation: "groupBy", rows: people, aggregates: [{ function: "sum" }] }, "INVALID_INPUT", "needs a column");
    fails({ operation: "groupBy", rows: people, aggregates: [{ function: "median", column: "age" }] }, "INVALID_INPUT");
    fails({ operation: "groupBy", rows: people, keys: ["city"], aggregates: [{ function: "count", as: "city" }] }, "COLUMN_COLLISION");
    fails({ operation: "groupBy", rows: people, aggregates: [{ function: "count" }, { function: "count" }] }, "COLUMN_COLLISION");
    fails({ operation: "groupBy", rows: people, keys: ["zz"], aggregates: [{ function: "count" }] }, "UNKNOWN_COLUMN");
  });

  test("count reports the group rows for every group", () => {
    const out = call({ operation: "groupBy", rows: people, keys: ["city"], aggregates: [{ function: "count" }] });
    assert.equal(out.count, 2);
    assert.equal(out.inputCount, 5);
    assert.deepEqual(out.columns, ["city", "count"]);
  });
});

describe("groupBy numeric limits", () => {
  const one = (aggregate: object, rows: object[]) => rowsOf({ operation: "groupBy", rows, aggregates: [aggregate] } as never)[0];

  test("sum keeps a 16-digit safe integer exact", () => {
    assert.equal(one({ function: "sum", column: "v" }, [{ v: 9007199254740991 }])?.sum_v, 9007199254740991);
    assert.equal(one({ function: "sum", column: "v" }, [{ v: 4503599627370497 }, { v: 4503599627370494 }])?.sum_v, 9007199254740991);
  });

  test("sum of Number.MAX_VALUE stays finite", () => {
    assert.equal(one({ function: "sum", column: "v" }, [{ v: Number.MAX_VALUE }])?.sum_v, Number.MAX_VALUE);
  });

  test("avg of two huge values does not overflow", () => {
    assert.equal(one({ function: "avg", column: "v" }, [{ v: 1e308 }, { v: 1e308 }])?.avg_v, 1e308);
    assert.equal(one({ function: "avg", column: "v" }, [{ v: 1e308 }, { v: -1e308 }])?.avg_v, 0);
  });

  test("avg keeps small values", () => {
    assert.equal(one({ function: "avg", column: "v" }, [{ v: 5e-324 }, { v: 5e-324 }])?.avg_v, 5e-324);
    assert.equal(one({ function: "avg", column: "v" }, [{ v: 0.1 }, { v: 0.2 }])?.avg_v, 0.15);
  });
});

describe("groupBy limits", () => {
  const aggregates = Array.from({ length: 99 }, (_, i) => ({ function: "count", as: `n${i}` }));
  const table = (length: number) => Array.from({ length }, (_, id) => ({ id }));

  test("returns a result at the cell budget and rejects one over it", () => {
    assert.equal(call({ operation: "groupBy", rows: table(20_000), keys: ["id"], aggregates }).count, 20_000);
    fails({ operation: "groupBy", rows: table(20_001), keys: ["id"], aggregates }, "OUTPUT_TOO_LARGE", "cells");
  });

  test("takes at most 100 aggregates", () => {
    const counts = (length: number) => Array.from({ length }, (_, i) => ({ function: "count", as: `n${i}` }));
    assert.equal(call({ operation: "groupBy", rows: table(1), aggregates: counts(100) }).count, 1);
    fails({ operation: "groupBy", rows: table(1), aggregates: counts(101) }, "INVALID_INPUT", "aggregates has 101 items");
  });
});

describe("groupBy key limit", () => {
  const keys = (length: number) => Array.from({ length }, (_, i) => `k${i}`);
  const sparse = (length: number) => [Object.fromEntries(keys(length).map((key) => [key, null])), {}, {}];

  test("takes at most 100 key columns on a sparse table", () => {
    assert.equal(call({ operation: "groupBy", rows: sparse(100), keys: keys(100), aggregates: [{ function: "count" }] }).count, 1);
    fails({ operation: "groupBy", rows: sparse(101), keys: keys(101), aggregates: [{ function: "count" }] }, "INVALID_INPUT", "keys has 101 items");
  });
});
