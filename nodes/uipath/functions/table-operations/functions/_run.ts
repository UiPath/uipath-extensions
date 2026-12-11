import { joinRows, diffRows } from "./_combine.ts";
import { fail } from "./_errors.ts";
import { groupBy } from "./_group.ts";
import { deduplicate, dropColumns, filterRows, limitRows, renameColumns, selectColumns, sortRows } from "./_rows.ts";
import { OPERATIONS, type TableInput, type TableOutput } from "./_types.ts";
import { type Row, checkTable, columnsOf } from "./_values.ts";

function rowsResult(operation: string, inputCount: number, rows: Row[], columns?: string[]): TableOutput {
  return { operation, count: rows.length, inputCount, rows, columns: columns ?? columnsOf(rows) };
}

export function run(input: TableInput): TableOutput {
  if (!(OPERATIONS as readonly string[]).includes(input.operation)) {
    fail("INVALID_INPUT", `Unknown operation "${input.operation}". Use one of ${OPERATIONS.join(", ")}.`);
  }
  const rows = checkTable(input.rows, "rows");
  const inputCount = rows.length;
  switch (input.operation) {
    case "sort":
      return rowsResult("sort", inputCount, sortRows(rows, input), columnsOf(rows));
    case "filter":
      return rowsResult("filter", inputCount, filterRows(rows, input), columnsOf(rows));
    case "select": {
      const result = selectColumns(rows, input);
      return rowsResult("select", inputCount, result.rows, result.columns);
    }
    case "drop":
      return rowsResult("drop", inputCount, dropColumns(rows, input));
    case "rename":
      return rowsResult("rename", inputCount, renameColumns(rows, input));
    case "deduplicate":
      return rowsResult("deduplicate", inputCount, deduplicate(rows, input), columnsOf(rows));
    case "groupBy":
      return rowsResult("groupBy", inputCount, groupBy(rows, input));
    case "limit":
      return rowsResult("limit", inputCount, limitRows(rows, input), columnsOf(rows));
    case "join": {
      const result = joinRows(rows, input);
      return rowsResult("join", inputCount, result.rows, result.columns);
    }
    default: {
      const result = diffRows(rows, input);
      return {
        operation: "diff",
        count: result.added.length + result.removed.length + result.changed.length,
        inputCount,
        ...result,
      };
    }
  }
}
