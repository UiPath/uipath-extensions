import type { JsonSchema } from "@uipath/coded-functions-js-sdk";
import { AGGREGATES, COLLISIONS, JOIN_TYPES, OPERATIONS, OPERATORS } from "./_types.ts";
import { MAX_ENTRIES, MAX_ROWS } from "./_values.ts";

const schema = <const S extends JsonSchema>(value: S): S => value;

const orEmpty = <const T extends readonly string[]>(values: T): ["", ...T] => ["", ...values];

const column = (description: string) => ({ type: "string", description }) as const;

const names = (description: string) => ({ type: "array", items: { type: "string" }, description }) as const;

const rowList = (description: string) =>
  ({ type: "array", maxItems: MAX_ROWS, items: { type: "object", additionalProperties: true }, description }) as const;

export const tableInput = schema({
  type: "object",
  properties: {
    operation: {
      type: "string",
      enum: [...OPERATIONS],
      description:
        "What to do with the table. sort, filter, select (keep and order columns), drop (remove columns), rename, deduplicate, groupBy (group rows and aggregate), join (combine rows with otherRows), diff (compare rows with otherRows by key) and limit (skip and cap rows). Each operation reads only the fields that its name or description below mentions.",
    },
    rows: rowList(
      `The table. A list of rows, and each row is a flat object that maps column names to values. Every operation needs it. At most ${MAX_ROWS} rows. Rows may differ in columns. A column a row lacks counts as null.`,
    ),
    otherRows: rowList(
      `join and diff. The second table, with the same shape as rows. In join it is the right table and rows is the left. In diff rows is the before table and otherRows is the after table. At most ${MAX_ROWS} rows.`,
    ),
    sortBy: {
      type: "array",
      maxItems: MAX_ENTRIES,
      description: `sort. The sort keys in order of priority, at most ${MAX_ENTRIES}. Ties keep the input order, so the sort is stable. Rows with an empty value in a key (null, missing or empty text) go where nulls says.`,
      items: {
        type: "object",
        properties: {
          column: column("The column to sort by."),
          direction: {
            type: "string",
            enum: orEmpty(["asc", "desc"]),
            default: "asc",
            description: "asc is smallest first. desc is largest first. Empty means asc.",
          },
          type: {
            type: "string",
            enum: orEmpty(["auto", "number", "text"]),
            default: "auto",
            description:
              "How to compare the values. auto sorts as numbers when every non-empty value in the column is a number or numeric text such as 10 or \"2.5\", and as text otherwise. number requires numeric values and fails on the first one that is not. text always compares the text form. Empty means auto.",
          },
          nulls: {
            type: "string",
            enum: orEmpty(["first", "last"]),
            default: "last",
            description: "Where rows with an empty value go, whatever the direction. Empty means last.",
          },
        },
        required: ["column"],
        additionalProperties: false,
      },
    },
    conditions: {
      type: "array",
      maxItems: MAX_ENTRIES,
      description: `filter. Each condition tests one column, at most ${MAX_ENTRIES} conditions. A row is kept when all conditions hold, or when any holds if match is any.`,
      items: {
        type: "object",
        properties: {
          column: column("The column to test."),
          operator: {
            type: "string",
            enum: [...OPERATORS],
            description:
              "equals, notEquals, gt, gte, lt, lte (numbers when both sides are numbers or numeric text, otherwise text), contains, notContains, startsWith, endsWith (text), in, notIn (against values), isEmpty and isNotEmpty (null, missing or empty text). When both sides are integer text, they compare as exact integers, so long identifiers stay distinct. gt, gte, lt, lte, contains, startsWith and endsWith never match an empty cell.",
          },
          value: {
            description:
              "The value to compare with. Needed by every operator except in, notIn, isEmpty and isNotEmpty. equals with null or empty text matches empty cells.",
            anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }],
          },
          values: {
            type: "array",
            description: "For in and notIn. The values to look for. The cell matches when it equals any of them.",
            items: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] },
          },
        },
        required: ["column", "operator"],
        additionalProperties: false,
      },
    },
    match: {
      type: "string",
      enum: orEmpty(["all", "any"]),
      default: "all",
      description: "filter. all keeps rows that meet every condition. any keeps rows that meet at least one. Empty means all.",
    },
    caseSensitive: {
      type: "boolean",
      default: true,
      description:
        "sort, filter and the min and max aggregates. When false, text compares without regard to case. Key matching in deduplicate, groupBy, join and diff is always case sensitive.",
    },
    columns: names(
      "select, drop. The columns to keep (select, in this order) or remove (drop). A column that no row has fails unless ignoreMissingColumns is true. The result of select may have at most 2000000 cells (rows times columns).",
    ),
    renames: {
      type: "array",
      description:
        "rename. Pairs of old and new names. They apply together, so two columns can swap names. Two columns that end up with the same name fail.",
      items: {
        type: "object",
        properties: {
          from: column("The current column name."),
          to: column("The new column name."),
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
    },
    ignoreMissingColumns: {
      type: "boolean",
      default: false,
      description: "select, drop, rename. When true, a named column that no row has is skipped instead of failing.",
    },
    keys: names(
      "The key columns. deduplicate: rows with equal key values are duplicates, and omitting it compares whole rows. groupBy: the grouping columns, and omitting it makes one group of all rows. join: the left columns to match on. diff: the columns that identify a row, which must be unique in both tables. Values match by their text, so 1 and \"1\" are the same key, and null never matches in join. join and groupBy take at most 100 key columns.",
    ),
    rightKeys: names(
      "join. The columns of otherRows to match against keys, in the same order. Omit it when both tables use the same names.",
    ),
    keep: {
      type: "string",
      enum: orEmpty(["first", "last"]),
      default: "first",
      description: "deduplicate. Which row of each duplicate set to keep. The kept row stays at its own position. Empty means first.",
    },
    aggregates: {
      type: "array",
      maxItems: MAX_ENTRIES,
      description: `groupBy. The values to compute for each group, at most ${MAX_ENTRIES}. Each becomes one column of the result, after the key columns. The result may have at most 2000000 cells (groups times columns).`,
      items: {
        type: "object",
        properties: {
          column: column("The column to aggregate. Not needed for count."),
          function: {
            type: "string",
            enum: [...AGGREGATES],
            description:
              "count (rows in the group), countNonEmpty, sum, avg, min, max, first, last (the value of the first or last row) and distinctCount (different non-empty values). sum and avg skip empty cells, need numbers or numeric text, and fail on anything else. sum of no values is 0. avg, min and max of no values are null.",
          },
          as: column("The name of the result column. Default is count for count, otherwise function_column such as sum_amount."),
        },
        required: ["function"],
        additionalProperties: false,
      },
    },
    joinType: {
      type: "string",
      enum: orEmpty([...JOIN_TYPES]),
      default: "inner",
      description:
        "join. inner keeps matched pairs. left also keeps unmatched left rows. right also keeps unmatched right rows. full keeps both. Unmatched sides are filled with null. The result may have at most 100000 rows and 2000000 cells (rows times columns). Empty means inner.",
    },
    collision: {
      type: "string",
      enum: orEmpty([...COLLISIONS]),
      default: "suffix",
      description:
        "join. What to do when both tables have a column of the same name that is not a join key. suffix renames the right column by adding rightSuffix. error fails. Join keys with the same name in both tables become one column. Empty means suffix.",
    },
    rightSuffix: {
      type: "string",
      default: "_right",
      description: "join. The text added to a right column name that collides with a left column. Empty means _right.",
    },
    compareColumns: names("diff. The columns to compare for changes. A name that neither table has fails. Omit it to compare every column that either table has."),
    limit: {
      type: "integer",
      minimum: 0,
      default: 0,
      description: "limit. The most rows to return. 0 means no cap, so only offset applies.",
    },
    offset: {
      type: "integer",
      minimum: 0,
      default: 0,
      description: "limit. How many rows to skip from the start.",
    },
  },
  required: ["operation", "rows"],
  additionalProperties: false,
});

export const tableOutput = schema({
  type: "object",
  properties: {
    operation: { type: "string", description: "The operation that ran." },
    count: {
      type: "integer",
      description: "The number of rows in rows. For diff it is the number of rows added, removed or changed.",
    },
    inputCount: { type: "integer", description: "The number of rows in the input table, rows." },
    rows: {
      type: "array",
      items: {},
      description: "The resulting table. Every operation except diff returns it.",
    },
    columns: {
      type: "array",
      items: { type: "string" },
      description: "The column names of the resulting table in order of first appearance. Every operation except diff returns it.",
    },
    added: {
      type: "array",
      items: {},
      description: "diff. The rows of otherRows whose key is not in rows, in otherRows order.",
    },
    removed: {
      type: "array",
      items: {},
      description: "diff. The rows of rows whose key is not in otherRows, in rows order.",
    },
    changed: {
      type: "array",
      description: "diff. The keys present in both tables whose compared columns differ, in otherRows order.",
      items: {
        type: "object",
        properties: {
          key: { description: "The key columns and their values, as an object." },
          changedColumns: { type: "array", items: { type: "string" }, description: "The columns whose value differs." },
          before: { description: "The row from rows, as an object." },
          after: { description: "The row from otherRows, as an object." },
        },
        required: ["key", "changedColumns", "before", "after"],
        additionalProperties: false,
      },
    },
    unchangedCount: { type: "integer", description: "diff. The number of keys present in both tables with no difference." },
  },
  required: ["operation", "count", "inputCount"],
  additionalProperties: false,
});
