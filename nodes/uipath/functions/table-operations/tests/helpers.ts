import assert from "node:assert/strict";
import { run } from "../functions/_run.ts";
import type { TableInput, TableOutput } from "../functions/_types.ts";

export type Input = Omit<TableInput, "rows"> & { rows?: unknown };

export function call(input: Input): TableOutput {
  return run({ rows: [], ...input } as TableInput);
}

export function rowsOf(input: Input): Record<string, unknown>[] {
  return call(input).rows as Record<string, unknown>[];
}

export function fails(input: Input, code: string, messagePart?: string | RegExp): void {
  assert.throws(
    () => call(input),
    (error: unknown) => {
      const failure = error as { errorCode?: string; message?: string };
      assert.equal(failure.errorCode, code, `expected ${code}, got ${failure.errorCode}: ${failure.message}`);
      if (typeof messagePart === "string") assert.ok(failure.message?.includes(messagePart), failure.message);
      if (messagePart instanceof RegExp) assert.match(failure.message ?? "", messagePart);
      return true;
    },
  );
}

export const people = [
  { id: 1, name: "Bea", age: "30", city: "Oslo", score: 7.5 },
  { id: 2, name: "adam", age: 9, city: "Rome", score: null },
  { id: 3, name: "Cy", age: null, city: "Oslo", score: 3 },
  { id: 4, name: "Dee", age: "", city: "Rome" },
  { id: 5, name: "Eli", age: 41, city: "Oslo", score: 7.5 },
];
