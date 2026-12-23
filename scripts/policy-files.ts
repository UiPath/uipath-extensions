import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

export async function readList(root: string, name: string): Promise<string[]> {
  const file = join(root, "policy", name);
  const value = parse(await readFile(file, "utf8")) as unknown;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`policy/${name} must be a list of strings`);
  }
  return value as string[];
}

export async function readPairs(
  root: string,
  name: string,
): Promise<string[][]> {
  const value = parse(
    await readFile(join(root, "policy", name), "utf8"),
  ) as unknown;
  if (
    !Array.isArray(value) ||
    !value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((id) => typeof id === "string" && id !== ""),
    )
  ) {
    throw new Error(`policy/${name} must be a list of id pairs`);
  }
  return value as string[][];
}

export async function readMap(
  root: string,
  name: string,
): Promise<Record<string, string>> {
  const value = parse(
    await readFile(join(root, "policy", name), "utf8"),
  ) as unknown;
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !Object.values(value).every((v) => typeof v === "string")
  ) {
    throw new Error(`policy/${name} must be a map of strings`);
  }
  return value as Record<string, string>;
}

export interface AcceptedAdvisory {
  id: string;
  package: string;
  expires: string;
  reason: string;
}

const ADVISORY_KEYS = ["id", "package", "expires", "reason"];

// A missing file accepts nothing, which is the strict default.
export async function readAdvisories(
  root: string,
  name: string,
): Promise<AcceptedAdvisory[]> {
  let text: string;
  try {
    text = await readFile(join(root, "policy", name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const value = parse(text) as unknown;
  const valid =
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        Object.keys(entry).sort().join() === [...ADVISORY_KEYS].sort().join() &&
        ADVISORY_KEYS.every(
          (key) => typeof entry[key] === "string" && entry[key].trim() !== "",
        ) &&
        /^\d{4}-\d{2}-\d{2}$/.test(entry.expires),
    );
  if (!valid) {
    throw new Error(
      `policy/${name} must be a list of entries with id, package, expires (YYYY-MM-DD) and reason`,
    );
  }
  return (value as Record<string, string>[]).map(
    ({ id, package: pkg, expires, reason }) => ({
      id: id as string,
      package: pkg as string,
      expires: expires as string,
      reason: reason as string,
    }),
  );
}
