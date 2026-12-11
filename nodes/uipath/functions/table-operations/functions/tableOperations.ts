import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { run } from "./_run.ts";
import { tableInput, tableOutput } from "./_schema.ts";
import type { TableInput, TableOutput } from "./_types.ts";

export default defineFunction({
  name: "tableOperations",
  description:
    "Shapes a table of rows without code. Sort, filter, select, drop and rename columns, deduplicate, group and aggregate, join two tables, diff two tables by key, and limit rows.",
  input: tableInput,
  output: tableOutput,
  handler: (input: unknown): TableOutput => run(input as TableInput),
});
