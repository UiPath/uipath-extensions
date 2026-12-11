import { fail } from "./_errors.ts";
import { AGGREGATES, type Aggregate, type TableInput } from "./_types.ts";
import {
  MAX_OUTPUT_CELLS,
  type Row,
  cell,
  checkEntries,
  columnKind,
  compareValues,
  identityOf,
  isEmpty,
  keyOf,
  requireColumns,
  requireNames,
  textOf,
  toNumber,
} from "./_values.ts";

function outputName(aggregate: Aggregate): string {
  if (aggregate.as) return aggregate.as;
  return aggregate.function === "count" ? "count" : `${aggregate.function}_${aggregate.column}`;
}

function rounded(value: number, column: string): number {
  if (!Number.isFinite(value)) fail("NUMBER_OVERFLOW", `The total of column "${column}" is too large to return.`);
  if (Number.isSafeInteger(value)) return value;
  const trimmed = Number(value.toPrecision(15));
  return Number.isFinite(trimmed) ? trimmed : value;
}

function mean(numbers: number[]): number {
  const total = numbers.reduce((sum, value) => sum + value, 0);
  if (Number.isFinite(total)) return total / numbers.length;
  return numbers.reduce((sum, value) => sum + value / numbers.length, 0);
}

function numbersOf(rows: Row[], column: string): number[] {
  const numbers: number[] = [];
  for (const row of rows) {
    const value = cell(row, column);
    if (isEmpty(value)) continue;
    const number = toNumber(value);
    if (number === undefined) fail("NOT_A_NUMBER", `Column "${column}" holds ${JSON.stringify(textOf(value))}, which is not a number.`);
    numbers.push(number);
  }
  return numbers;
}

function aggregateValue(group: Row[], aggregate: Aggregate, kinds: Map<string, "number" | "text">, caseSensitive: boolean): unknown {
  const column = aggregate.column as string;
  switch (aggregate.function) {
    case "count":
      return group.length;
    case "countNonEmpty":
      return group.filter((row) => !isEmpty(cell(row, column))).length;
    case "sum":
      return rounded(numbersOf(group, column).reduce((total, value) => total + value, 0), column);
    case "avg": {
      const numbers = numbersOf(group, column);
      return numbers.length === 0 ? null : rounded(mean(numbers), column);
    }
    case "min":
    case "max": {
      const values = group.map((row) => cell(row, column)).filter((value) => !isEmpty(value));
      if (values.length === 0) return null;
      const kind = kinds.get(column) as "number" | "text";
      const sign = aggregate.function === "min" ? 1 : -1;
      return values.reduce((best, value) => (compareValues(value, best, kind, caseSensitive) * sign < 0 ? value : best));
    }
    case "first":
      return cell(group[0] as Row, column) ?? null;
    case "last":
      return cell(group[group.length - 1] as Row, column) ?? null;
    default: {
      const distinct = new Set<string>();
      for (const row of group) {
        const id = isEmpty(cell(row, column)) ? null : identityOf(cell(row, column));
        if (id !== null) distinct.add(id);
      }
      return distinct.size;
    }
  }
}

export function groupBy(rows: Row[], input: TableInput): Row[] {
  const keys = input.keys && input.keys.length > 0 ? requireNames(input.keys, "keys", "groupBy") : [];
  checkEntries(keys, "keys");
  const aggregates = input.aggregates ?? [];
  if (aggregates.length === 0) fail("INVALID_INPUT", "groupBy needs aggregates, a list with at least one aggregate.");
  checkEntries(aggregates, "aggregates");
  for (const aggregate of aggregates) {
    if (!(AGGREGATES as readonly string[]).includes(aggregate.function)) fail("INVALID_INPUT", `Unknown aggregate function "${aggregate.function}".`);
    if (aggregate.function !== "count" && !aggregate.column) fail("INVALID_INPUT", `Aggregate ${aggregate.function} needs a column.`);
  }
  const names = aggregates.map(outputName);
  const taken = new Set(keys);
  for (const name of names) {
    if (taken.has(name)) fail("COLUMN_COLLISION", `Two result columns are named "${name}". Set "as" on the aggregate to rename one.`);
    taken.add(name);
  }
  requireColumns(rows, [...keys, ...aggregates.flatMap((aggregate) => (aggregate.column ? [aggregate.column] : []))], "groupBy");
  const kinds = new Map<string, "number" | "text">();
  for (const aggregate of aggregates) {
    if ((aggregate.function === "min" || aggregate.function === "max") && aggregate.column && !kinds.has(aggregate.column)) {
      kinds.set(aggregate.column, columnKind(rows, aggregate.column, "auto"));
    }
  }
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const { key } = keyOf(row, keys);
    const members = groups.get(key);
    if (members) {
      members.push(row);
      continue;
    }
    if ((groups.size + 1) * (keys.length + aggregates.length) > MAX_OUTPUT_CELLS) {
      fail("OUTPUT_TOO_LARGE", `groupBy would return more than ${MAX_OUTPUT_CELLS} cells (groups times columns). Group by fewer values or ask for fewer aggregates.`);
    }
    groups.set(key, [row]);
  }
  const caseSensitive = input.caseSensitive ?? true;
  return [...groups.values()].map((group) => {
    const first = group[0] as Row;
    const entries: [string, unknown][] = keys.map((key) => [key, cell(first, key) ?? null]);
    aggregates.forEach((aggregate, index) => {
      entries.push([names[index] as string, aggregateValue(group, aggregate, kinds, caseSensitive)]);
    });
    return Object.fromEntries(entries);
  });
}
