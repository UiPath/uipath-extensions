import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, rowsOf } from "./helpers.ts";

const customers = [
  { id: 1, name: "Ann" },
  { id: 2, name: "Bo" },
  { id: 3, name: "Cy" },
  { id: null, name: "Nil" },
];
const orders = [
  { id: "1", name: "order-a", total: 10 },
  { id: 1, name: "order-b", total: 20 },
  { id: 4, name: "order-c", total: 30 },
  { name: "order-d", total: 40 },
];

describe("join", () => {
  test("inner keeps matched pairs, left rows first, and merges same-named keys", () => {
    const out = call({ operation: "join", rows: customers, otherRows: orders, keys: ["id"] });
    assert.deepEqual(out.columns, ["id", "name", "name_right", "total"]);
    assert.deepEqual(out.rows, [
      { id: 1, name: "Ann", name_right: "order-a", total: 10 },
      { id: 1, name: "Ann", name_right: "order-b", total: 20 },
    ]);
  });

  test("left keeps unmatched left rows with null on the right, including null keys", () => {
    const rows = rowsOf({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], joinType: "left" });
    assert.deepEqual(rows.map((r) => r.name), ["Ann", "Ann", "Bo", "Cy", "Nil"]);
    assert.deepEqual(rows[2], { id: 2, name: "Bo", name_right: null, total: null });
  });

  test("right follows the right table order and takes the key from the right", () => {
    const rows = rowsOf({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], joinType: "right" });
    assert.deepEqual(rows.map((r) => r.name_right), ["order-a", "order-b", "order-c", "order-d"]);
    assert.deepEqual(rows[2], { id: 4, name: null, name_right: "order-c", total: 30 });
    assert.deepEqual(rows[3], { id: null, name: null, name_right: "order-d", total: 40 });
  });

  test("full is the left join plus the unmatched right rows in right order", () => {
    const rows = rowsOf({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], joinType: "full" });
    assert.deepEqual(rows.map((r) => r.name_right), ["order-a", "order-b", null, null, null, "order-c", "order-d"]);
    assert.equal(rows[5]?.id, 4);
  });

  test("matches several columns together and several rows per key", () => {
    const a = [{ x: 1, y: "p", v: "a1" }, { x: 1, y: "q", v: "a2" }];
    const b = [{ x: 1, y: "p", w: "b1" }, { x: 1, y: "p", w: "b2" }, { x: 1, y: "q", w: "b3" }];
    const rows = rowsOf({ operation: "join", rows: a, otherRows: b, keys: ["x", "y"] });
    assert.deepEqual(rows.map((r) => `${r.v}${r.w}`), ["a1b1", "a1b2", "a2b3"]);
  });

  test("rightKeys joins differently named keys and keeps both key columns", () => {
    const rows = rowsOf({
      operation: "join",
      rows: [{ id: 1, n: "a" }],
      otherRows: [{ customerId: "1", t: 5 }],
      keys: ["id"],
      rightKeys: ["customerId"],
    });
    assert.deepEqual(rows, [{ id: 1, n: "a", customerId: "1", t: 5 }]);
  });

  test("collision suffix is configurable and error mode fails", () => {
    const rows = rowsOf({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], rightSuffix: "_o" });
    assert.ok(Object.hasOwn(rows[0] ?? {}, "name_o"));
    fails({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], collision: "error" }, "COLUMN_COLLISION", '"name"');
    fails({ operation: "join", rows: [{ id: 1, a: 1, a_right: 2 }], otherRows: [{ id: 1, a: 3 }], keys: ["id"] }, "COLUMN_COLLISION", "a_right");
  });

  test("fills columns that only some rows have with null", () => {
    const rows = rowsOf({ operation: "join", rows: [{ id: 1 }, { id: 2, extra: "x" }], otherRows: [{ id: 2, z: 1 }], keys: ["id"], joinType: "left" });
    assert.deepEqual(rows, [{ id: 1, extra: null, z: null }, { id: 2, extra: "x", z: 1 }]);
  });

  test("stops before building an oversized result", () => {
    const a = Array.from({ length: 400 }, (_, i) => ({ k: 1, a: i }));
    const b = Array.from({ length: 400 }, (_, i) => ({ k: 1, b: i }));
    fails({ operation: "join", rows: a, otherRows: b, keys: ["k"] }, "OUTPUT_TOO_LARGE", "100000");
  });

  test("fails on bad key definitions", () => {
    fails({ operation: "join", rows: customers, otherRows: orders }, "INVALID_INPUT", "keys");
    fails({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], rightKeys: ["id", "x"] }, "INVALID_INPUT", "same number");
    fails({ operation: "join", rows: customers, otherRows: orders, keys: ["zz"] }, "UNKNOWN_COLUMN");
    fails({ operation: "join", rows: customers, otherRows: orders, keys: ["id"], joinType: "cross" }, "INVALID_INPUT");
    fails({ operation: "join", rows: customers, otherRows: "x", keys: ["id"] }, "INVALID_ROWS", "otherRows");
  });
});

describe("diff", () => {
  const before = [
    { id: 1, name: "Ann", plan: "free", tags: ["a"] },
    { id: 2, name: "Bo", plan: "pro" },
    { id: 3, name: "Cy", plan: "free" },
  ];
  const after = [
    { id: "1", name: "Ann", plan: "free", tags: ["a"] },
    { id: 2, name: "Bo", plan: "team", note: "x" },
    { id: 4, name: "Di", plan: "free" },
  ];

  test("reports added, removed, changed with the changed columns, and the unchanged count", () => {
    const out = call({ operation: "diff", rows: before, otherRows: after, keys: ["id"] });
    assert.deepEqual(out.added, [{ id: 4, name: "Di", plan: "free" }]);
    assert.deepEqual(out.removed, [{ id: 3, name: "Cy", plan: "free" }]);
    assert.deepEqual(out.changed, [
      { key: { id: 2 }, changedColumns: ["plan", "note"], before: before[1], after: after[1] },
    ]);
    assert.equal(out.unchangedCount, 1);
    assert.equal(out.count, 3);
    assert.equal(out.rows, undefined);
  });

  test("compareColumns limits what counts as a change", () => {
    const out = call({ operation: "diff", rows: before, otherRows: after, keys: ["id"], compareColumns: ["name"] });
    assert.deepEqual(out.changed, []);
    assert.equal(out.unchangedCount, 2);
  });

  test("compares nested values by content, treats missing as null and \"\" as different from null", () => {
    const a = [{ id: 1, v: { x: 1, y: 2 }, m: null }, { id: 2, v: "" }];
    const b = [{ id: 1, v: { y: 2, x: 1 } }, { id: 2, v: null }];
    const out = call({ operation: "diff", rows: a, otherRows: b, keys: ["id"] });
    assert.deepEqual(out.changed?.map((c) => c.changedColumns), [["v"]]);
    assert.equal(out.unchangedCount, 1);
  });

  test("two empty tables have no differences", () => {
    const out = call({ operation: "diff", rows: [], otherRows: [], keys: ["id"] });
    assert.equal(out.count, 0);
    assert.deepEqual(out.added, []);
  });

  test("identical tables have only unchanged rows", () => {
    const out = call({ operation: "diff", rows: before, otherRows: before, keys: ["id"] });
    assert.equal(out.count, 0);
    assert.equal(out.unchangedCount, 3);
  });

  test("fails on a missing key value, a duplicate key and an unknown key column", () => {
    fails({ operation: "diff", rows: [{ id: 1 }, { name: "x" }], otherRows: [], keys: ["id"] }, "MISSING_KEY", "rows row 2");
    fails({ operation: "diff", rows: [], otherRows: [{ id: null }], keys: ["id"] }, "MISSING_KEY", "otherRows row 1");
    fails({ operation: "diff", rows: [{ id: 1 }, { id: "1" }], otherRows: [], keys: ["id"] }, "DUPLICATE_KEY", 'id = "1"');
    fails({ operation: "diff", rows: before, otherRows: after, keys: ["zz"] }, "UNKNOWN_COLUMN");
    fails({ operation: "diff", rows: before, otherRows: after }, "INVALID_INPUT", "keys");
  });
});

describe("join with an empty table", () => {
  const right = [{ id: 7, note: "x" }, { id: 8, note: "y" }];

  test("a right join with an empty left table keeps the shared key column", () => {
    const out = call({ operation: "join", rows: [], otherRows: right, keys: ["id"], joinType: "right" });
    assert.deepEqual(out.columns, ["id", "note"]);
    assert.deepEqual(out.rows, [{ id: 7, note: "x" }, { id: 8, note: "y" }]);
  });

  test("a full join with an empty left table keeps the shared key column", () => {
    const out = call({ operation: "join", rows: [], otherRows: right, keys: ["id"], joinType: "full" });
    assert.deepEqual(out.rows, [{ id: 7, note: "x" }, { id: 8, note: "y" }]);
  });

  test("inner and left joins with an empty left table return no rows", () => {
    assert.equal(call({ operation: "join", rows: [], otherRows: right, keys: ["id"] }).count, 0);
    assert.equal(call({ operation: "join", rows: [], otherRows: right, keys: ["id"], joinType: "left" }).count, 0);
  });
});

describe("join and diff guards", () => {
  test("a sparse join is rejected by the cell budget before it is built", () => {
    const left = Array.from({ length: 5_000 }, (_, i) => ({ id: i, [`c${i}`]: 1 }));
    const right = Array.from({ length: 5_000 }, (_, i) => ({ id: i, v: 1 }));
    fails({ operation: "join", rows: left, otherRows: right, keys: ["id"] }, "OUTPUT_TOO_LARGE", "cells");
  });

  test("a join under the cell budget still works", () => {
    const left = Array.from({ length: 500 }, (_, i) => ({ id: i, a: 1, b: 2 }));
    const right = Array.from({ length: 500 }, (_, i) => ({ id: i, v: 1 }));
    assert.equal(call({ operation: "join", rows: left, otherRows: right, keys: ["id"] }).count, 500);
  });

  test("diff fails on a compareColumns name that neither table has", () => {
    const rows = [{ id: 1, plan: "free" }];
    const other = [{ id: 1, plan: "pro" }];
    fails({ operation: "diff", rows, otherRows: other, keys: ["id"], compareColumns: ["plna"] }, "UNKNOWN_COLUMN", '"plna"');
  });

  test("diff accepts a compareColumns name that only one table has", () => {
    const out = call({ operation: "diff", rows: [{ id: 1 }], otherRows: [{ id: 1, note: "new" }], keys: ["id"], compareColumns: ["note"] });
    assert.deepEqual(out.changed?.map((c) => c.changedColumns), [["note"]]);
    const gone = call({ operation: "diff", rows: [{ id: 1, note: "old" }], otherRows: [{ id: 1 }], keys: ["id"], compareColumns: ["note"] });
    assert.equal(gone.changed?.length, 1);
  });
});


describe("diff on sparse tables", () => {
  test("compares a table where every row has its own column", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ id: i, [`c${i}`]: 1 }));
    assert.equal(call({ operation: "diff", rows, otherRows: rows, keys: ["id"] }).unchangedCount, 10_000);
  });

  test("lists changed columns in compare order, whatever the order in the rows", () => {
    const rows = [{ id: 1, a: 1, b: 1, gone: 1 }];
    const otherRows = [{ added: 1, b: 2, a: 2, id: 1 }];
    const all = call({ operation: "diff", rows, otherRows, keys: ["id"] });
    assert.deepEqual(all.changed?.[0]?.changedColumns, ["a", "b", "gone", "added"]);
    const some = call({ operation: "diff", rows, otherRows, keys: ["id"], compareColumns: ["b", "a"] });
    assert.deepEqual(some.changed?.[0]?.changedColumns, ["b", "a"]);
  });
});

describe("join key limit", () => {
  const keys = (length: number) => Array.from({ length }, (_, i) => `k${i}`);
  const sparse = (length: number) => [Object.fromEntries(keys(length).map((key) => [key, null])), {}, {}];

  test("takes at most 100 key columns on a sparse table", () => {
    assert.equal(call({ operation: "join", rows: sparse(100), otherRows: sparse(100), keys: keys(100) }).count, 0);
    fails({ operation: "join", rows: sparse(101), otherRows: sparse(101), keys: keys(101) }, "INVALID_INPUT", "keys has 101 items");
  });
});
