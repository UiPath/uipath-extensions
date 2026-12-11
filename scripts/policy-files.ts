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
