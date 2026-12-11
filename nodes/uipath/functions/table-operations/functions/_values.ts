import { fail } from "./_errors.ts";

export type Row = Record<string, unknown>;

export const MAX_ROWS = 50_000;
export const MAX_OUTPUT_ROWS = 100_000;
export const MAX_OUTPUT_CELLS = 2_000_000;
export const MAX_ENTRIES = 100;

export function checkEntries(entries: readonly unknown[], field: string): void {
  if (entries.length > MAX_ENTRIES) {
    fail("INVALID_INPUT", `${field} has ${entries.length} items. The limit is ${MAX_ENTRIES}.`);
  }
}

const NUMERIC_TEXT = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

export function cell(row: Row, column: string): unknown {
  return Object.hasOwn(row, column) ? row[column] : undefined;
}

export function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

export function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!NUMERIC_TEXT.test(text)) return undefined;
  const number = Number(text);
  return Number.isFinite(number) ? number : undefined;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return canonicalJson(value);
}

export function identityOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "object" ? `j:${canonicalJson(value)}` : `s:${textOf(value)}`;
}

export function tupleKey(parts: (string | null)[]): string {
  return JSON.stringify(parts);
}

export function keyOf(row: Row, columns: readonly string[]): { key: string; hasNull: boolean } {
  const parts = columns.map((column) => identityOf(cell(row, column)));
  return { key: tupleKey(parts), hasNull: parts.some((part) => part === null) };
}

export function columnsOf(rows: readonly Row[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) for (const column of Object.keys(row)) seen.add(column);
  return [...seen];
}

export function checkTable(value: unknown, field: string): Row[] {
  if (!Array.isArray(value)) fail("INVALID_ROWS", `${field} must be a list of rows.`);
  if (value.length > MAX_ROWS) {
    fail("TOO_MANY_ROWS", `${field} has ${value.length} rows. The limit is ${MAX_ROWS} rows per table.`);
  }
  value.forEach((row, index) => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      fail("INVALID_ROWS", `${field} row ${index + 1} must be an object that maps column names to values.`);
    }
  });
  return value as Row[];
}

export function requireColumns(rows: readonly Row[], columns: readonly string[], field: string): void {
  if (rows.length === 0) return;
  const known = new Set(columnsOf(rows));
  for (const column of columns) {
    if (!known.has(column)) fail("UNKNOWN_COLUMN", `${field} names the column "${column}", which no row has.`);
  }
}

export function requireNames(value: unknown, field: string, operation: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail("INVALID_INPUT", `${operation} needs ${field}, a list with at least one column name.`);
  }
  for (const name of value) {
    if (typeof name !== "string" || name === "") fail("INVALID_INPUT", `${field} must hold only non-empty column names.`);
  }
  const names = value as string[];
  if (new Set(names).size !== names.length) fail("INVALID_INPUT", `${field} names a column more than once.`);
  return names;
}

function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  const shared = Math.min(a.length, b.length);
  const fold = (unit: number) => (unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit);
  for (let i = 0; i < shared; i += 1) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return fold(x) < fold(y) ? -1 : 1;
  }
  return a.length < b.length ? -1 : 1;
}

export function compareText(a: string, b: string, caseSensitive: boolean): number {
  if (!caseSensitive) {
    const folded = compareCodePoints(a.toLowerCase(), b.toLowerCase());
    if (folded !== 0) return folded;
  }
  return compareCodePoints(a, b);
}

export type ColumnKind = "number" | "text";

export function columnKind(rows: readonly Row[], column: string, type: string): ColumnKind {
  if (type === "text") return "text";
  let numeric = true;
  rows.forEach((row, index) => {
    const value = cell(row, column);
    if (isEmpty(value) || toNumber(value) !== undefined) return;
    if (type === "number") {
      fail("NOT_A_NUMBER", `Column "${column}" row ${index + 1} holds ${JSON.stringify(textOf(value))}, which is not a number.`);
    }
    numeric = false;
  });
  return numeric ? "number" : "text";
}

export function compareValues(a: unknown, b: unknown, kind: ColumnKind, caseSensitive: boolean): number {
  if (kind === "number") {
    const x = toNumber(a) as number;
    const y = toNumber(b) as number;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return compareText(textOf(a), textOf(b), caseSensitive);
}

export function build(columns: readonly string[], pick: (column: string) => unknown): Row {
  return Object.fromEntries(columns.map((column) => [column, pick(column)]));
}

export function pad(value: unknown): unknown {
  return value === undefined ? null : value;
}
