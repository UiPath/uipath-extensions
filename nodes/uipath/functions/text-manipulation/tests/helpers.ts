import assert from "node:assert/strict";
import { type RawTextInput, run, type TextOutput } from "../functions/_ops.ts";

export function call(input: RawTextInput): TextOutput {
  return run(input);
}

export function textOf(input: RawTextInput): string {
  const out = run(input);
  assert.equal(typeof out.text, "string");
  return out.text as string;
}

export function fails(input: RawTextInput, code: string, messagePart?: string | RegExp): void {
  assert.throws(
    () => run(input),
    (error: unknown) => {
      const failure = error as { errorCode?: string; message?: string };
      assert.equal(failure.errorCode, code, `expected ${code}, got ${failure.errorCode}: ${failure.message}`);
      if (typeof messagePart === "string") assert.ok(failure.message?.includes(messagePart), failure.message);
      if (messagePart instanceof RegExp) assert.match(failure.message ?? "", messagePart);
      return true;
    },
  );
}
