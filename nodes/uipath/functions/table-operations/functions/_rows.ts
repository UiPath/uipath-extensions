import { fail } from "./_errors.ts";
import type { Condition, SortKey, TableInput } from "./_types.ts";
import {
  MAX_OUTPUT_CELLS,
  type Row,
  build,
  cell,
  checkEntries,
  columnKind,
  columnsOf,
  compareText,
  compareValues,
  identityOf,
  isEmpty,
  pad,
  requireColumns,
  requireNames,
  textOf,
  toNumber,
} from "./_values.ts";

export function sortRows(rows: Row[], input: TableInput): Row[] {
  const specs: SortKey[] = input.sortBy ?? [];
  if (specs.length === 0) fail("INVALID_INPUT", "sort needs sortBy, a list with at least one column.");
  checkEntries(specs, "sortBy");
  requireColumns(rows, specs.map((spec) => spec.column), "sortBy");
  const caseSensitive = input.caseSensitive ?? true;
  const plan = specs.map((spec) => ({
    column: spec.column,
    sign: spec.direction === "desc" ? -1 : 1,
    emptyFirst: spec.nulls === "first",
    kind: columnKind(rows, spec.column, spec.type || "auto"),
  }));
  const order = rows.map((row, index) => ({ row, index }));
  order.sort((a, b) => {
    for (const step of plan) {
      const x = cell(a.row, step.column);
      const y = cell(b.row, step.column);
      const xEmpty = isEmpty(x);
      const yEmpty = isEmpty(y);
      if (xEmpty || yEmpty) {
        if (xEmpty && yEmpty) continue;
        return xEmpty === step.emptyFirst ? -1 : 1;
      }
      const result = compareValues(x, y, step.kind, caseSensitive);
      if (result !== 0) return result * step.sign;
    }
    return a.index - b.index;
  });
  return order.map((entry) => entry.row);
}

const INTEGER_TEXT = /^[-+]?\d+$/;

function integerText(value: unknown): bigint | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return INTEGER_TEXT.test(text) ? BigInt(text) : undefined;
}

function numericOrder(a: unknown, b: unknown): number | undefined {
  const bigA = integerText(a);
  const bigB = integerText(b);
  if (bigA !== undefined && bigB !== undefined) return bigA < bigB ? -1 : bigA > bigB ? 1 : 0;
  const x = toNumber(a);
  const y = toNumber(b);
  if (x === undefined || y === undefined) return undefined;
  return x < y ? -1 : x > y ? 1 : 0;
}

function sameValue(a: unknown, b: unknown, caseSensitive: boolean): boolean {
  const order = numericOrder(a, b);
  if (order !== undefined) return order === 0;
  const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
  return fold(textOf(a)) === fold(textOf(b));
}

function orderOf(a: unknown, b: unknown, caseSensitive: boolean): number {
  const order = numericOrder(a, b);
  if (order !== undefined) return order;
  const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
  return compareText(fold(textOf(a)), fold(textOf(b)), true);
}

function needsText(condition: Condition): string {
  if (condition.value === undefined || condition.value === null) {
    fail("INVALID_INPUT", `Operator ${condition.operator} on column "${condition.column}" needs a value.`);
  }
  return textOf(condition.value);
}

function membership(condition: Condition, caseSensitive: boolean): (value: unknown) => boolean {
  const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
  const integers = new Set<bigint>();
  const numbers = new Set<number>();
  const nonIntegerNumbers = new Set<number>();
  const texts = new Set<string>();
  for (const item of condition.values ?? []) {
    const integer = integerText(item);
    if (integer !== undefined) integers.add(integer);
    const number = toNumber(item);
    if (number !== undefined) {
      numbers.add(number);
      if (integer === undefined) nonIntegerNumbers.add(number);
    }
    texts.add(fold(textOf(item)));
  }
  return (value) => {
    const integer = integerText(value);
    const number = toNumber(value);
    const numeric =
      integer !== undefined
        ? integers.has(integer) || (number !== undefined && nonIntegerNumbers.has(number))
        : number !== undefined && numbers.has(number);
    return numeric || texts.has(fold(textOf(value)));
  };
}

function matches(row: Row, condition: Condition, caseSensitive: boolean, member: ((value: unknown) => boolean) | undefined): boolean {
  const value = cell(row, condition.column);
  const op = condition.operator;
  switch (op) {
    case "isEmpty":
      return isEmpty(value);
    case "isNotEmpty":
      return !isEmpty(value);
    case "equals":
      return sameValue(value, condition.value, caseSensitive);
    case "notEquals":
      return !sameValue(value, condition.value, caseSensitive);
    case "in":
    case "notIn": {
      const found = (member as (value: unknown) => boolean)(value);
      return op === "in" ? found : !found;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (isEmpty(value)) return false;
      const order = orderOf(value, condition.value, caseSensitive);
      return op === "gt" ? order > 0 : op === "gte" ? order >= 0 : op === "lt" ? order < 0 : order <= 0;
    }
    default: {
      const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
      const haystack = fold(textOf(value));
      const needle = fold(needsText(condition));
      const hit =
        op === "startsWith" ? haystack.startsWith(needle) : op === "endsWith" ? haystack.endsWith(needle) : haystack.includes(needle);
      return op === "notContains" ? !hit : !isEmpty(value) && hit;
    }
  }
}

export function filterRows(rows: Row[], input: TableInput): Row[] {
  const conditions = input.conditions ?? [];
  if (conditions.length === 0) fail("INVALID_INPUT", "filter needs conditions, a list with at least one condition.");
  checkEntries(conditions, "conditions");
  for (const condition of conditions) {
    if (condition.operator === "in" || condition.operator === "notIn") {
      if (!Array.isArray(condition.values) || condition.values.length === 0) {
        fail("INVALID_INPUT", `Operator ${condition.operator} on column "${condition.column}" needs values, a list with at least one item.`);
      }
    } else if (condition.operator === "equals" || condition.operator === "notEquals") {
      if (condition.value === undefined) fail("INVALID_INPUT", `Operator ${condition.operator} on column "${condition.column}" needs a value. Use null to test for an empty cell.`);
    } else if (condition.operator !== "isEmpty" && condition.operator !== "isNotEmpty") {
      needsText(condition);
    }
  }
  requireColumns(rows, conditions.map((condition) => condition.column), "conditions");
  const caseSensitive = input.caseSensitive ?? true;
  const any = input.match === "any";
  const members = new Map(
    conditions.filter((condition) => condition.operator === "in" || condition.operator === "notIn").map((condition) => [condition, membership(condition, caseSensitive)]),
  );
  return rows.filter((row) => {
    const test = (condition: Condition) => matches(row, condition, caseSensitive, members.get(condition));
    return any ? conditions.some(test) : conditions.every(test);
  });
}

function checkExisting(rows: Row[], names: string[], input: TableInput, field: string): void {
  if (!input.ignoreMissingColumns) requireColumns(rows, names, field);
}

export function selectColumns(rows: Row[], input: TableInput): { rows: Row[]; columns: string[] } {
  const names = requireNames(input.columns, "columns", "select");
  checkExisting(rows, names, input, "columns");
  const known = new Set(columnsOf(rows));
  const keep = input.ignoreMissingColumns ? names.filter((name) => known.has(name) || rows.length === 0) : names;
  if (rows.length * keep.length > MAX_OUTPUT_CELLS) {
    fail("OUTPUT_TOO_LARGE", `select would return more than ${MAX_OUTPUT_CELLS} cells (rows times columns). Select fewer columns or filter the table first.`);
  }
  return { rows: rows.map((row) => build(keep, (column) => pad(cell(row, column)))), columns: keep };
}

export function dropColumns(rows: Row[], input: TableInput): Row[] {
  const names = requireNames(input.columns, "columns", "drop");
  checkExisting(rows, names, input, "columns");
  const gone = new Set(names);
  return rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !gone.has(column))));
}

export function renameColumns(rows: Row[], input: TableInput): Row[] {
  const renames = input.renames ?? [];
  if (renames.length === 0) fail("INVALID_INPUT", "rename needs renames, a list with at least one from and to pair.");
  const from = requireNames(renames.map((pair) => pair.from), "renames.from", "rename");
  requireNames(renames.map((pair) => pair.to), "renames.to", "rename");
  checkExisting(rows, from, input, "renames.from");
  const target = new Map(renames.map((pair) => [pair.from, pair.to]));
  const finalName = (column: string) => target.get(column) ?? column;
  const seen = new Map<string, string>();
  for (const column of columnsOf(rows)) {
    const name = finalName(column);
    const clash = seen.get(name);
    if (clash !== undefined) fail("COLUMN_COLLISION", `Columns "${clash}" and "${column}" would both be named "${name}".`);
    seen.set(name, column);
  }
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([column, value]) => [finalName(column), value])));
}

export function deduplicate(rows: Row[], input: TableInput): Row[] {
  const columns = input.keys && input.keys.length > 0 ? requireNames(input.keys, "keys", "deduplicate") : columnsOf(rows);
  requireColumns(rows, columns, "keys");
  const keepLast = input.keep === "last";
  const winner = new Map<string, number>();
  const wanted = new Set(columns);
  rows.forEach((row, index) => {
    // Only the row's own cells, because a missing column equals null. Visiting every wanted column is rows times columns.
    const key = JSON.stringify(
      Object.keys(row)
        .filter((column) => wanted.has(column))
        .sort()
        .map((column) => [column, identityOf(row[column])])
        .filter(([, identity]) => identity !== null),
    );
    if (keepLast || !winner.has(key)) winner.set(key, index);
  });
  const kept = new Set(winner.values());
  return rows.filter((_, index) => kept.has(index));
}

export function limitRows(rows: Row[], input: TableInput): Row[] {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 0;
  if (!Number.isInteger(offset) || offset < 0) fail("INVALID_INPUT", "offset must be a whole number of 0 or more.");
  if (!Number.isInteger(limit) || limit < 0) fail("INVALID_INPUT", "limit must be a whole number of 0 or more. Use 0 for no limit.");
  return rows.slice(offset, limit === 0 ? undefined : offset + limit);
}
