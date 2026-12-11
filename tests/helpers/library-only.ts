import { describe, it } from "vitest";

export const LIBRARY_DIR = process.env.GATE_LIBRARY_DIR;

export const describeLibrary = (name: string, body: () => void): void => {
  if (LIBRARY_DIR) describe(name, body);
};

export const itLibrary = (
  name: string,
  body: () => Promise<void> | void,
): void => {
  if (LIBRARY_DIR) it(name, body);
};
