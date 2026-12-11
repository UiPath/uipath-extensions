import { FunctionError } from "@uipath/coded-functions-js-sdk";

export const ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_ROWS",
  "TOO_MANY_ROWS",
  "OUTPUT_TOO_LARGE",
  "UNKNOWN_COLUMN",
  "NOT_A_NUMBER",
  "NUMBER_OVERFLOW",
  "COLUMN_COLLISION",
  "MISSING_KEY",
  "DUPLICATE_KEY",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function fail(code: ErrorCode, message: string): never {
  throw new FunctionError(message, { errorCode: code });
}
