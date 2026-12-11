import { fail } from "./_errors.ts";
import { JOIN_TYPES, type Change, type TableInput } from "./_types.ts";
import {
  MAX_OUTPUT_CELLS,
  MAX_OUTPUT_ROWS,
  type Row,
  build,
  cell,
  checkEntries,
  checkTable,
  columnsOf,
  identityOf,
  keyOf,
  pad,
  requireColumns,
  requireNames,
} from "./_values.ts";

function indexRows(rows: Row[], columns: string[]): Map<string, number[]> {
  const index = new Map<string, number[]>();
  rows.forEach((row, position) => {
    const { key, hasNull } = keyOf(row, columns);
    if (hasNull) return;
    const hits = index.get(key);
    if (hits) hits.push(position);
    else index.set(key, [position]);
  });
  return index;
}

export function joinRows(left: Row[], input: TableInput): { rows: Row[]; columns: string[] } {
  const right = checkTable(input.otherRows ?? [], "otherRows");
  const joinType = input.joinType || "inner";
  if (!(JOIN_TYPES as readonly string[]).includes(joinType)) fail("INVALID_INPUT", `Unknown joinType "${joinType}".`);
  const leftKeys = requireNames(input.keys, "keys", "join");
  checkEntries(leftKeys, "keys");
  const rightKeys = input.rightKeys && input.rightKeys.length > 0 ? requireNames(input.rightKeys, "rightKeys", "join") : leftKeys;
  if (rightKeys.length !== leftKeys.length) fail("INVALID_INPUT", "keys and rightKeys must list the same number of columns.");
  requireColumns(left, leftKeys, "keys");
  requireColumns(right, rightKeys, "rightKeys");

  const merged = new Set(rightKeys.filter((name, i) => name === leftKeys[i]));
  const leftColumns = columnsOf(left);
  for (const name of merged) if (!leftColumns.includes(name)) leftColumns.push(name);
  const suffix = input.rightSuffix || "_right";
  const claimed = new Set(leftColumns);
  const rightNames = new Map<string, string>();
  for (const column of columnsOf(right)) {
    if (merged.has(column)) continue;
    let name = column;
    if (claimed.has(name)) {
      if (input.collision === "error") {
        fail("COLUMN_COLLISION", `Both tables have a column named "${column}" that is not a join key. Set collision to suffix or rename a column first.`);
      }
      name = `${column}${suffix}`;
      if (claimed.has(name)) fail("COLUMN_COLLISION", `The renamed column "${name}" already exists. Pick another rightSuffix.`);
    }
    claimed.add(name);
    rightNames.set(column, name);
  }
  const columns = [...leftColumns, ...rightNames.values()];

  const pairs: [number, number][] = [];
  const push = (l: number, r: number) => {
    if (pairs.length >= MAX_OUTPUT_ROWS) {
      fail("OUTPUT_TOO_LARGE", `The join would return more than ${MAX_OUTPUT_ROWS} rows. Filter or deduplicate the tables first.`);
    }
    if ((pairs.length + 1) * columns.length > MAX_OUTPUT_CELLS) {
      fail("OUTPUT_TOO_LARGE", `The join would return more than ${MAX_OUTPUT_CELLS} cells (rows times columns). Select fewer columns or filter the tables first.`);
    }
    pairs.push([l, r]);
  };
  if (joinType === "right") {
    const leftIndex = indexRows(left, leftKeys);
    right.forEach((row, r) => {
      const { key, hasNull } = keyOf(row, rightKeys);
      const hits = hasNull ? undefined : leftIndex.get(key);
      if (hits) for (const l of hits) push(l, r);
      else push(-1, r);
    });
  } else {
    const rightIndex = indexRows(right, rightKeys);
    const used = new Set<number>();
    left.forEach((row, l) => {
      const { key, hasNull } = keyOf(row, leftKeys);
      const hits = hasNull ? undefined : rightIndex.get(key);
      if (hits) {
        for (const r of hits) {
          used.add(r);
          push(l, r);
        }
      } else if (joinType !== "inner") push(l, -1);
    });
    if (joinType === "full") right.forEach((_, r) => (used.has(r) ? undefined : push(-1, r)));
  }

  const leftSet = new Set(leftColumns);
  const sourceOf = new Map([...rightNames.entries()].map(([source, name]) => [name, source]));
  const rows = pairs.map(([l, r]) => {
    const leftRow = l >= 0 ? (left[l] as Row) : undefined;
    const rightRow = r >= 0 ? (right[r] as Row) : undefined;
    return build(columns, (column) => {
      if (leftSet.has(column)) {
        if (leftRow) return pad(cell(leftRow, column));
        return merged.has(column) && rightRow ? pad(cell(rightRow, column)) : null;
      }
      return rightRow ? pad(cell(rightRow, sourceOf.get(column) as string)) : null;
    });
  });
  return { rows, columns };
}

export function diffRows(before: Row[], input: TableInput) {
  const after = checkTable(input.otherRows ?? [], "otherRows");
  const keys = requireNames(input.keys, "keys", "diff");
  requireColumns(before, keys, "keys");
  requireColumns(after, keys, "keys");
  const known = new Set([...columnsOf(before), ...columnsOf(after)]);
  const compare = input.compareColumns && input.compareColumns.length > 0 ? requireNames(input.compareColumns, "compareColumns", "diff") : [...known];
  if (known.size > 0) {
    for (const column of compare) {
      if (!known.has(column)) fail("UNKNOWN_COLUMN", `compareColumns names the column "${column}", which no row has.`);
    }
  }

  const describeKey = (row: Row) => keys.map((column) => `${column} = ${JSON.stringify(cell(row, column))}`).join(", ");
  const indexOf = (rows: Row[], field: string) => {
    const index = new Map<string, Row>();
    rows.forEach((row, position) => {
      const { key, hasNull } = keyOf(row, keys);
      if (hasNull) fail("MISSING_KEY", `${field} row ${position + 1} has no value for one of the key columns ${keys.join(", ")}.`);
      if (index.has(key)) fail("DUPLICATE_KEY", `${field} has more than one row with ${describeKey(row)}. A diff needs unique keys.`);
      index.set(key, row);
    });
    return index;
  };
  const beforeIndex = indexOf(before, "rows");
  const afterIndex = indexOf(after, "otherRows");

  const added: Row[] = [];
  const changed: Change[] = [];
  let unchangedCount = 0;
  const position = new Map(compare.map((column, i) => [column, i]));
  for (const row of after) {
    const old = beforeIndex.get(keyOf(row, keys).key);
    if (!old) {
      added.push(row);
      continue;
    }
    // A column that neither row has cannot differ, so only the two rows' own columns are compared.
    const changedColumns = [...new Set([...Object.keys(old), ...Object.keys(row)])]
      .filter((column) => position.has(column) && identityOf(cell(old, column)) !== identityOf(cell(row, column)))
      .sort((a, b) => (position.get(a) as number) - (position.get(b) as number));
    if (changedColumns.length === 0) unchangedCount += 1;
    else changed.push({ key: build(keys, (column) => pad(cell(row, column))), changedColumns, before: old, after: row });
  }
  const removed = before.filter((row) => !afterIndex.has(keyOf(row, keys).key));
  return { added, removed, changed, unchangedCount };
}
