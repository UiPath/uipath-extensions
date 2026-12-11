import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, people, rowsOf } from "./helpers.ts";

describe("select", () => {
  test("keeps the named columns in the given order and fills gaps with null", () => {
    const out = call({ operation: "select", rows: people, columns: ["score", "id"] });
    assert.deepEqual(out.columns, ["score", "id"]);
    assert.deepEqual(out.rows?.[3], { score: null, id: 4 });
    assert.deepEqual(Object.keys(out.rows?.[0] ?? {}), ["score", "id"]);
  });

  test("fails on a column no row has unless told to skip it", () => {
    fails({ operation: "select", rows: people, columns: ["id", "nope"] }, "UNKNOWN_COLUMN", '"nope"');
    assert.deepEqual(call({ operation: "select", rows: people, columns: ["id", "nope"], ignoreMissingColumns: true }).columns, ["id"]);
  });

  test("rejects an empty or repeated column list", () => {
    fails({ operation: "select", rows: people }, "INVALID_INPUT");
    fails({ operation: "select", rows: people, columns: ["id", "id"] }, "INVALID_INPUT", "more than once");
    fails({ operation: "select", rows: people, columns: [""] }, "INVALID_INPUT");
  });
});

describe("drop", () => {
  test("removes the columns and keeps the rest in order", () => {
    const out = call({ operation: "drop", rows: people, columns: ["age", "score"] });
    assert.deepEqual(out.columns, ["id", "name", "city"]);
    assert.deepEqual(out.rows?.[0], { id: 1, name: "Bea", city: "Oslo" });
  });

  test("fails on an unknown column unless told to skip it", () => {
    fails({ operation: "drop", rows: people, columns: ["nope"] }, "UNKNOWN_COLUMN");
    assert.equal(call({ operation: "drop", rows: people, columns: ["nope"], ignoreMissingColumns: true }).count, 5);
  });
});

describe("rename", () => {
  test("renames in place and keeps column order", () => {
    const out = call({ operation: "rename", rows: people, renames: [{ from: "name", to: "fullName" }] });
    assert.deepEqual(out.columns, ["id", "fullName", "age", "city", "score"]);
  });

  test("applies renames together so two columns can swap", () => {
    const out = rowsOf({ operation: "rename", rows: [{ a: 1, b: 2 }], renames: [{ from: "a", to: "b" }, { from: "b", to: "a" }] });
    assert.deepEqual(out, [{ b: 1, a: 2 }]);
  });

  test("fails when two columns would share a name", () => {
    fails({ operation: "rename", rows: [{ a: 1, b: 2 }], renames: [{ from: "a", to: "b" }] }, "COLUMN_COLLISION", '"b"');
  });

  test("fails on a missing column, an empty target and no pairs", () => {
    fails({ operation: "rename", rows: people, renames: [{ from: "zz", to: "y" }] }, "UNKNOWN_COLUMN");
    fails({ operation: "rename", rows: people, renames: [{ from: "id", to: "" }] }, "INVALID_INPUT");
    fails({ operation: "rename", rows: people }, "INVALID_INPUT");
  });

  test("a column called __proto__ stays an ordinary column", () => {
    const rows = JSON.parse('[{"__proto__": 1, "x": 2}]');
    const out = rowsOf({ operation: "rename", rows, renames: [{ from: "x", to: "y" }] });
    assert.deepEqual(Object.keys(out[0] ?? {}), ["__proto__", "y"]);
    assert.equal(Object.getPrototypeOf(out[0]), Object.prototype);
  });
});

describe("deduplicate", () => {
  const rows = [
    { k: 1, v: "a" },
    { k: "1", v: "b" },
    { k: 2, v: "c" },
    { k: null, v: "d" },
    { v: "e" },
    { k: 2, v: "f" },
  ];

  test("keeps the first row of each key by default and matches 1 with \"1\"", () => {
    assert.deepEqual(rowsOf({ operation: "deduplicate", rows, keys: ["k"] }).map((r) => r.v), ["a", "c", "d"]);
  });

  test("keep last leaves each survivor at its own position", () => {
    assert.deepEqual(rowsOf({ operation: "deduplicate", rows, keys: ["k"], keep: "last" }).map((r) => r.v), ["b", "e", "f"]);
  });

  test("without keys it compares whole rows and treats a missing column as null", () => {
    const whole = [{ a: 1, b: null }, { a: 1 }, { b: null, a: 1 }, { a: 2 }];
    assert.equal(call({ operation: "deduplicate", rows: whole }).count, 2);
  });

  test("compares nested values by content", () => {
    const nested = [{ k: { x: 1, y: 2 } }, { k: { y: 2, x: 1 } }, { k: [1] }];
    assert.equal(call({ operation: "deduplicate", rows: nested, keys: ["k"] }).count, 2);
  });

  test("fails on a key column no row has", () => {
    fails({ operation: "deduplicate", rows, keys: ["zz"] }, "UNKNOWN_COLUMN");
  });
});

describe("limit", () => {
  test("skips offset rows and returns at most limit rows", () => {
    assert.deepEqual(rowsOf({ operation: "limit", rows: people, offset: 1, limit: 2 }).map((r) => r.id), [2, 3]);
  });

  test("limit 0 or omitted means no cap", () => {
    assert.equal(call({ operation: "limit", rows: people, offset: 3 }).count, 2);
    assert.equal(call({ operation: "limit", rows: people, limit: 0 }).count, 5);
  });

  test("an offset past the end returns no rows", () => {
    assert.equal(call({ operation: "limit", rows: people, offset: 99, limit: 3 }).count, 0);
  });

  test("fails on a negative or fractional value", () => {
    fails({ operation: "limit", rows: people, limit: -1 }, "INVALID_INPUT");
    fails({ operation: "limit", rows: people, offset: 1.5 }, "INVALID_INPUT");
  });
});

describe("table checks", () => {
  test("rejects an unknown operation, a non-list and a non-object row", () => {
    fails({ operation: "pivot" }, "INVALID_INPUT", "Unknown operation");
    fails({ operation: "limit", rows: "a,b" }, "INVALID_ROWS", "list of rows");
    fails({ operation: "limit", rows: [{ a: 1 }, [1, 2]] }, "INVALID_ROWS", "row 2");
    fails({ operation: "limit", rows: [null] }, "INVALID_ROWS");
  });

  test("rejects more rows than the limit", () => {
    const big = Array.from({ length: 50_001 }, (_, id) => ({ id }));
    fails({ operation: "limit", rows: big }, "TOO_MANY_ROWS", "50000");
    assert.equal(call({ operation: "limit", rows: big.slice(0, 50_000), limit: 1 }).count, 1);
  });
});

describe("select and deduplicate on sparse tables", () => {
  const wide = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`c${i}`, 1]));
  const columns = Object.keys(wide);
  const table = (length: number) => [wide, ...Array.from({ length: length - 1 }, () => ({}))];

  test("select returns a result at the cell budget and rejects one over it", () => {
    assert.equal(call({ operation: "select", rows: table(2_000), columns }).count, 2_000);
    fails({ operation: "select", rows: table(2_001), columns }, "OUTPUT_TOO_LARGE", "cells");
  });

  test("whole-row deduplicate handles a table where every row has its own column", () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ [`c${i}`]: 1 }));
    assert.equal(call({ operation: "deduplicate", rows }).count, 20_000);
  });

  test("deduplicate ignores column order and keeps empty text apart from null", () => {
    const rows = [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: "" }, { a: null }, {}];
    assert.deepEqual(rowsOf({ operation: "deduplicate", rows }), [{ a: 1, b: 2 }, { a: "" }, { a: null }]);
    assert.equal(call({ operation: "deduplicate", rows, keys: ["b", "a"] }).count, 3);
  });
});
