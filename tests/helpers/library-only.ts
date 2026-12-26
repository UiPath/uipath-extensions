import { describe, it } from "vitest";

export const LIBRARY_DIR = process.env.GATE_LIBRARY_DIR;

export const describeLibrary = (name: string, body: () => void): void => {
  describe.skipIf(!LIBRARY_DIR)(name, body);
};

export const itLibrary = (
  name: string,
  body: () => Promise<void> | void,
): void => {
  it.skipIf(!LIBRARY_DIR)(name, body);
};
