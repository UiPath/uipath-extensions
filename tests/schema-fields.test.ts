import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const NAME = /^`([a-z_]+)`$/;

const splitRow = (line: string): string[] => line.split("|").slice(1, -1);

function fieldRows(readme: string): { width: number; rows: string[][] } {
  const lines = readme.split("\n");
  const start = lines.indexOf("## Fields");
  if (start === -1) throw new Error("schemas/README.md has no ## Fields");
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("|")) rows.push(splitRow(line));
    else if (rows.length > 0) break;
  }
  return {
    width: rows[0]?.length ?? 0,
    rows: rows.slice(2).map((cells) => cells.map((cell) => cell.trim())),
  };
}

function fieldProblems(schema: string, readme: string): string[] {
  const properties = Object.keys(JSON.parse(schema).properties);
  const problems: string[] = [];
  const named: string[] = [];
  const { width, rows } = fieldRows(readme);
  for (const cells of rows) {
    const name = NAME.exec(cells[0] ?? "")?.[1];
    if (name === undefined) {
      problems.push(`${cells[0]} is not a backticked property name`);
      continue;
    }
    named.push(name);
    if (!properties.includes(name)) problems.push(`${name} is not a property`);
    if (cells.length !== width) {
      problems.push(`${name} has ${cells.length} cells, not ${width}`);
    }
    if (cells.includes("")) problems.push(`${name} has an empty cell`);
  }
  for (const property of properties) {
    if (!named.includes(property)) problems.push(`${property} has no row`);
  }
  return problems;
}

function editRow(
  text: string,
  name: string,
  edit: (cells: string[]) => string[] | undefined,
): string {
  return text
    .split("\n")
    .flatMap((line) => {
      if (!line.startsWith(`| \`${name}\``)) return [line];
      const cells = edit(splitRow(line));
      return cells === undefined ? [] : [`|${cells.join("|")}|`];
    })
    .join("\n");
}

const schema = read("schemas/registration.schema.json");
const readme = read("schemas/README.md");

describe("schemas/README.md", () => {
  it("has one row for each property of the registration schema", () => {
    expect(fieldProblems(schema, readme)).toEqual([]);
  });

  it("reports a property with no row", () => {
    const edited = editRow(readme, "tier", () => undefined);
    expect(fieldProblems(schema, edited)).toEqual(["tier has no row"]);
  });

  it("reports a row with no property", () => {
    const edited = editRow(readme, "tier", ([, ...rest]) => [
      " `tiers` ",
      ...rest,
    ]);
    expect(fieldProblems(schema, edited)).toEqual([
      "tiers is not a property",
      "tier has no row",
    ]);
  });

  it("reports a first cell that is not a backticked name", () => {
    const edited = editRow(readme, "tier", ([, ...rest]) => [
      " tier ",
      ...rest,
    ]);
    expect(fieldProblems(schema, edited)).toContain(
      "tier is not a backticked property name",
    );
  });

  it("reports a row with an empty cell", () => {
    const edited = editRow(readme, "tier", (cells) => [
      ...cells.slice(0, 3),
      " ",
    ]);
    expect(fieldProblems(schema, edited)).toEqual(["tier has an empty cell"]);
  });

  it("reports a row that is missing its last cell", () => {
    const edited = editRow(readme, "tier", (cells) => cells.slice(0, 3));
    expect(fieldProblems(schema, edited)).toEqual(["tier has 3 cells, not 4"]);
  });

  it("reports a row that has an extra cell", () => {
    const edited = editRow(readme, "tier", (cells) => [...cells, " extra "]);
    expect(fieldProblems(schema, edited)).toEqual(["tier has 5 cells, not 4"]);
  });
});
