import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { call, fails, people, rowsOf } from "./helpers.ts";

const ids = (rows: Record<string, unknown>[]) => rows.map((row) => row.id);

test("equals and in distinguish long numeric identifiers", () => {
  const id = "9007199254740993";
  const rows = [{ id: "9007199254740992" }, { id }];
  assert.deepEqual(rowsOf({ operation: "filter", rows, conditions: [{ column: "id", operator: "equals", value: id }] }), [{ id }]);
  assert.deepEqual(rowsOf({ operation: "filter", rows, conditions: [{ column: "id", operator: "in", values: [id] }] }), [{ id }]);
});

test("in matches exponent text and integer text by value", () => {
  const rows = [{ v: "1e16" }, { v: "10000000000000000" }, { v: "10000000000000001" }];
  const found = (values: string[]) => rowsOf({ operation: "filter", rows, conditions: [{ column: "v", operator: "in", values }] });
  assert.deepEqual(found(["10000000000000000"]), [rows[0], rows[1]]);
});

test("explicit numeric sort and sum still accept large numeric text", () => {
  const rows = [{ amount: "1e16" }, { amount: "9" }];
  assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "amount", type: "number" }] }), [rows[1], rows[0]]);
  const [total] = rowsOf({ operation: "groupBy", rows: rows.slice(0, 1), aggregates: [{ function: "sum", column: "amount" }] });
  assert.equal(total?.sum_amount, 1e16);
});

test("equals keeps exponent and decimal text numeric", () => {
  const rows = [{ v: "1e16" }, { v: "10000000000000000.0" }, { v: "10000000000000001" }];
  const hit = (value: string) => rowsOf({ operation: "filter", rows, conditions: [{ column: "v", operator: "equals", value }] });
  assert.deepEqual(hit("10000000000000000"), [rows[0], rows[1]]);
});

test("range filters order large integer strings exactly", () => {
  const rows = [{ v: "20000000000000000000" }, { v: "10000000000000000000" }, { v: "9007199254740993" }, { v: "9007199254740992" }];
  const pick = (operator: "gt" | "lt", value: string | number) =>
    rowsOf({ operation: "filter", rows, conditions: [{ column: "v", operator, value }] }).map((row) => row.v);
  assert.deepEqual(pick("gt", "3"), ["20000000000000000000", "10000000000000000000", "9007199254740993", "9007199254740992"]);
  assert.deepEqual(pick("lt", "9"), []);
  assert.deepEqual(pick("gt", "9007199254740992"), ["20000000000000000000", "10000000000000000000", "9007199254740993"]);
  assert.deepEqual(pick("lt", "10000000000000000000"), ["9007199254740993", "9007199254740992"]);
});

test("range filters on exponent text and mixed sides stay numeric", () => {
  const rows = [{ v: "1e16" }, { v: "20000000000000000" }, { v: 5 }];
  const pick = (operator: "gt" | "lt", value: string | number) =>
    rowsOf({ operation: "filter", rows, conditions: [{ column: "v", operator, value }] }).map((row) => row.v);
  assert.deepEqual(pick("gt", "9"), ["1e16", "20000000000000000"]);
  assert.deepEqual(pick("gt", 5), ["1e16", "20000000000000000"]);
  assert.deepEqual(pick("lt", "9"), [5]);
});

describe("sort", () => {
  test("auto sorts numeric text and numbers as numbers, empties last", () => {
    assert.deepEqual(ids(rowsOf({ operation: "sort", rows: people, sortBy: [{ column: "age" }] })), [2, 1, 5, 3, 4]);
  });

  test("desc reverses the order but keeps empties where nulls says", () => {
    assert.deepEqual(ids(rowsOf({ operation: "sort", rows: people, sortBy: [{ column: "age", direction: "desc" }] })), [5, 1, 2, 3, 4]);
    assert.deepEqual(
      ids(rowsOf({ operation: "sort", rows: people, sortBy: [{ column: "age", direction: "desc", nulls: "first" }] })),
      [3, 4, 5, 1, 2],
    );
  });

  test("sorts by several keys and stays stable on ties", () => {
    const rows = rowsOf({
      operation: "sort",
      rows: people,
      sortBy: [{ column: "city" }, { column: "score", direction: "desc" }],
    });
    assert.deepEqual(ids(rows), [1, 5, 3, 2, 4]);
  });

  test("ties keep input order in both directions", () => {
    const rows = [{ k: 1, n: "a" }, { k: 1, n: "b" }, { k: 0, n: "c" }, { k: 1, n: "d" }];
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "k" }] }).map((r) => r.n), ["c", "a", "b", "d"]);
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "k", direction: "desc" }] }).map((r) => r.n), ["a", "b", "d", "c"]);
  });

  test("auto falls back to text when one value is not numeric", () => {
    const rows = [{ v: "10" }, { v: "9" }, { v: "n/a" }];
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "v" }] }).map((r) => r.v), ["10", "9", "n/a"]);
  });

  test("type text compares numbers as text and type number rejects text", () => {
    const rows = [{ v: 10 }, { v: 9 }];
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "v", type: "text" }] }).map((r) => r.v), [10, 9]);
    fails({ operation: "sort", rows: [{ v: "x" }], sortBy: [{ column: "v", type: "number" }] }, "NOT_A_NUMBER", 'Column "v" row 1');
  });

  test("text order is by code point, with caseSensitive false folding case first", () => {
    const rows = [{ n: "b" }, { n: "B" }, { n: "a" }, { n: "A" }];
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "n" }] }).map((r) => r.n), ["A", "B", "a", "b"]);
    assert.deepEqual(rowsOf({ operation: "sort", rows, caseSensitive: false, sortBy: [{ column: "n" }] }).map((r) => r.n), ["A", "a", "B", "b"]);
  });

  test("orders astral characters after the basic plane", () => {
    const rows = [{ n: "\u{1F600}" }, { n: "Ａ" }];
    assert.deepEqual(rowsOf({ operation: "sort", rows, sortBy: [{ column: "n" }] }).map((r) => r.n), ["Ａ", "\u{1F600}"]);
  });

  test("does not change its input", () => {
    const copy = structuredClone(people);
    rowsOf({ operation: "sort", rows: people, sortBy: [{ column: "name" }] });
    assert.deepEqual(people, copy);
  });

  test("fails without keys and on a column no row has", () => {
    fails({ operation: "sort", rows: people }, "INVALID_INPUT");
    fails({ operation: "sort", rows: people, sortBy: [{ column: "nope" }] }, "UNKNOWN_COLUMN", '"nope"');
  });

  test("an empty table sorts to an empty table", () => {
    assert.deepEqual(call({ operation: "sort", rows: [], sortBy: [{ column: "x" }] }).rows, []);
  });
});

describe("filter", () => {
  const f = (conditions: object[], extra: object = {}) => ids(rowsOf({ operation: "filter", rows: people, conditions, ...extra } as never));

  test("equals compares numbers and numeric text as numbers", () => {
    assert.deepEqual(f([{ column: "age", operator: "equals", value: 30 }]), [1]);
    assert.deepEqual(f([{ column: "age", operator: "equals", value: "9.0" }]), [2]);
  });

  test("equals null or empty text matches empty cells, notEquals is the complement", () => {
    assert.deepEqual(f([{ column: "age", operator: "equals", value: null }]), [3, 4]);
    assert.deepEqual(f([{ column: "age", operator: "notEquals", value: null }]), [1, 2, 5]);
  });

  test("a missing column value counts as empty", () => {
    assert.deepEqual(f([{ column: "score", operator: "isEmpty" }]), [2, 4]);
    assert.deepEqual(f([{ column: "score", operator: "isNotEmpty" }]), [1, 3, 5]);
  });

  test("gt gte lt lte compare numerically and skip empty cells", () => {
    assert.deepEqual(f([{ column: "age", operator: "gt", value: 9 }]), [1, 5]);
    assert.deepEqual(f([{ column: "age", operator: "gte", value: 9 }]), [1, 2, 5]);
    assert.deepEqual(f([{ column: "age", operator: "lt", value: 30 }]), [2]);
    assert.deepEqual(f([{ column: "age", operator: "lte", value: "30" }]), [1, 2]);
  });

  test("ordering falls back to text when a side is not numeric", () => {
    assert.deepEqual(f([{ column: "name", operator: "gt", value: "Bea" }]), [2, 3, 4, 5]);
  });

  test("text operators honour caseSensitive", () => {
    assert.deepEqual(f([{ column: "name", operator: "contains", value: "e" }]), [1, 4]);
    assert.deepEqual(f([{ column: "name", operator: "contains", value: "E" }], { caseSensitive: false }), [1, 4, 5]);
    assert.deepEqual(f([{ column: "name", operator: "startsWith", value: "A" }]), []);
    assert.deepEqual(f([{ column: "name", operator: "startsWith", value: "A" }], { caseSensitive: false }), [2]);
    assert.deepEqual(f([{ column: "name", operator: "endsWith", value: "y" }]), [3]);
    assert.deepEqual(f([{ column: "city", operator: "notContains", value: "Os" }]), [2, 4]);
  });

  test("in and notIn", () => {
    assert.deepEqual(f([{ column: "city", operator: "in", values: ["Rome", "Paris"] }]), [2, 4]);
    assert.deepEqual(f([{ column: "age", operator: "in", values: [9, "41"] }]), [2, 5]);
    assert.deepEqual(f([{ column: "city", operator: "notIn", values: ["Rome"] }]), [1, 3, 5]);
  });

  test("match any ORs the conditions and all ANDs them", () => {
    const conditions = [{ column: "city", operator: "equals", value: "Rome" }, { column: "age", operator: "gt", value: 40 }];
    assert.deepEqual(f(conditions, { match: "any" }), [2, 4, 5]);
    assert.deepEqual(f(conditions), []);
    assert.deepEqual(f(conditions, { match: "" }), []);
  });

  test("fails on missing parts and unknown columns", () => {
    fails({ operation: "filter", rows: people }, "INVALID_INPUT");
    fails({ operation: "filter", rows: people, conditions: [{ column: "age", operator: "gt" }] }, "INVALID_INPUT", "needs a value");
    fails({ operation: "filter", rows: people, conditions: [{ column: "age", operator: "equals" }] }, "INVALID_INPUT", "Use null");
    fails({ operation: "filter", rows: people, conditions: [{ column: "age", operator: "in" }] }, "INVALID_INPUT", "needs values");
    fails({ operation: "filter", rows: people, conditions: [{ column: "ag", operator: "isEmpty" }] }, "UNKNOWN_COLUMN");
  });

  test("reports the kept rows and the original row count", () => {
    const out = call({ operation: "filter", rows: people, conditions: [{ column: "city", operator: "equals", value: "Rome" }] });
    assert.equal(out.count, 2);
    assert.equal(out.inputCount, 5);
    assert.deepEqual(out.columns, ["id", "name", "age", "city", "score"]);
  });
});

describe("filter case-insensitive order", () => {
  const rows = [{ id: 1, n: "a" }, { id: 2, n: "A" }, { id: 3, n: "b" }, { id: 4, n: "B" }];
  const f = (operator: string, value: string) =>
    rowsOf({ operation: "filter", rows, caseSensitive: false, conditions: [{ column: "n", operator, value }] }).map((r) => r.id);

  test("gt and lt exclude values equal ignoring case", () => {
    assert.deepEqual(f("gt", "a"), [3, 4]);
    assert.deepEqual(f("lt", "b"), [1, 2]);
    assert.deepEqual(f("gt", "A"), [3, 4]);
  });

  test("gte and lte include values equal ignoring case", () => {
    assert.deepEqual(f("gte", "B"), [3, 4]);
    assert.deepEqual(f("lte", "A"), [1, 2]);
  });

  test("case sensitive order is unchanged", () => {
    const out = rowsOf({ operation: "filter", rows, conditions: [{ column: "n", operator: "gt", value: "a" }] }).map((r) => r.id);
    assert.deepEqual(out, [3]);
  });
});

describe("filter membership lists", () => {
  const rows = [{ id: 1, v: "1.0" }, { id: 2, v: 2 }, { id: 3, v: "Abc" }, { id: 4, v: null }, { id: 5, v: "" }, { id: 6, v: "zz" }];
  const f = (operator: string, values: unknown[], caseSensitive = true) =>
    rowsOf({ operation: "filter", rows, caseSensitive, conditions: [{ column: "v", operator, values }] } as never).map((r) => r.id);

  test("numeric text and numbers match each other", () => {
    assert.deepEqual(f("in", [1, "2.0"]), [1, 2]);
  });

  test("text folds case only when caseSensitive is false", () => {
    assert.deepEqual(f("in", ["abc"]), []);
    assert.deepEqual(f("in", ["abc"], false), [3]);
  });

  test("null and empty text in the list match empty cells", () => {
    assert.deepEqual(f("in", [null]), [4, 5]);
    assert.deepEqual(f("notIn", [""]), [1, 2, 3, 6]);
  });

  test("a large membership list over many rows finishes quickly", () => {
    const many = Array.from({ length: 50_000 }, (_, i) => ({ id: i }));
    const values = Array.from({ length: 20_000 }, (_, i) => i * 2);
    const started = Date.now();
    const out = call({ operation: "filter", rows: many, conditions: [{ column: "id", operator: "in", values }] });
    assert.equal(out.count, 20_000);
    assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started} ms`);
  });
});

describe("entry limits", () => {
  const rows = [{ a: 1 }];

  test("sort takes at most 100 sort keys", () => {
    const sortBy = (length: number) => Array.from({ length }, () => ({ column: "a" }));
    assert.equal(call({ operation: "sort", rows, sortBy: sortBy(100) }).count, 1);
    fails({ operation: "sort", rows, sortBy: sortBy(101) }, "INVALID_INPUT", "sortBy has 101 items");
  });

  test("filter takes at most 100 conditions", () => {
    const conditions = (length: number) => Array.from({ length }, () => ({ column: "a", operator: "isNotEmpty" }));
    assert.equal(call({ operation: "filter", rows, conditions: conditions(100) }).count, 1);
    fails({ operation: "filter", rows, conditions: conditions(101) }, "INVALID_INPUT", "conditions has 101 items");
  });
});
