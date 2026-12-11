import type { Row } from "./_values.ts";

export const OPERATIONS = [
  "sort",
  "filter",
  "select",
  "drop",
  "rename",
  "deduplicate",
  "groupBy",
  "join",
  "diff",
  "limit",
] as const;
export type Operation = (typeof OPERATIONS)[number];

export const OPERATORS = [
  "equals",
  "notEquals",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "in",
  "notIn",
  "isEmpty",
  "isNotEmpty",
] as const;
export type Operator = (typeof OPERATORS)[number];

export const AGGREGATES = ["count", "countNonEmpty", "sum", "avg", "min", "max", "first", "last", "distinctCount"] as const;
export type AggregateFunction = (typeof AGGREGATES)[number];

export const JOIN_TYPES = ["inner", "left", "right", "full"] as const;
export const COLLISIONS = ["suffix", "error"] as const;

export type Scalar = string | number | boolean | null;

export interface SortKey {
  column: string;
  direction?: string;
  type?: string;
  nulls?: string;
}

export interface Condition {
  column: string;
  operator: string;
  value?: Scalar;
  values?: Scalar[];
}

export interface Aggregate {
  column?: string;
  function: string;
  as?: string;
}

export interface TableInput {
  operation: string;
  rows: unknown;
  otherRows?: unknown;
  sortBy?: SortKey[];
  conditions?: Condition[];
  match?: string;
  caseSensitive?: boolean;
  columns?: string[];
  renames?: { from: string; to: string }[];
  ignoreMissingColumns?: boolean;
  keys?: string[];
  rightKeys?: string[];
  keep?: string;
  aggregates?: Aggregate[];
  joinType?: string;
  collision?: string;
  rightSuffix?: string;
  compareColumns?: string[];
  limit?: number;
  offset?: number;
}

export interface Change {
  key: Row;
  changedColumns: string[];
  before: Row;
  after: Row;
}

export interface TableOutput {
  operation: string;
  count: number;
  inputCount: number;
  rows?: Row[];
  columns?: string[];
  added?: Row[];
  removed?: Row[];
  changed?: Change[];
  unchangedCount?: number;
}
