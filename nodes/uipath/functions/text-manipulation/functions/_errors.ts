import { FunctionError } from "@uipath/coded-functions-js-sdk";

export const ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_ESCAPE",
  "INVALID_REGEX",
  "INVALID_REGEX_FLAGS",
  "UNSAFE_REGEX",
  "TOO_MANY_MATCHES",
  "INPUT_TOO_LARGE",
  "OUTPUT_TOO_LARGE",
  "INVALID_LOCALE",
  "UNSUPPORTED_CHARSET",
  "UNMAPPABLE_CHARACTER",
  "INVALID_UNICODE",
  "DECODE_FAILED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function fail(code: ErrorCode, message: string): never {
  throw new FunctionError(message, { errorCode: code });
}
