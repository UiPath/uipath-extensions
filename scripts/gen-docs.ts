import { readFile, writeFile } from "node:fs/promises";
import { isEntryPoint } from "./exec.ts";
import { runMain } from "./gh-api.ts";
import { type GateLimit, loadLibrary } from "./library.ts";

export const LIMITS_DOC = "docs/CONTRIBUTING.md";
const START = "<!-- gate-limits:start -->";
const END = "<!-- gate-limits:end -->";

export function renderLimits(limits: Record<string, GateLimit>): string {
  const rows = [
    ["Limit", "Applies to", "Maximum", "Unit"],
    ...Object.entries(limits).map(([key, limit]) => [
      `\`${key}\``,
      limit.what.replaceAll("|", "\\|"),
      String(limit.value),
      limit.unit,
    ]),
  ];
  const widths = [0, 1, 2, 3].map((column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (row: string[]): string =>
    `| ${row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  const [header = [], ...body] = rows;
  const rule = widths.map((width) => "-".repeat(width));
  return [header, rule, ...body].map(line).join("\n");
}

export function replaceLimits(doc: string, table: string): string {
  const [before, rest, ...moreStarts] = doc.split(START);
  const [, after, ...moreEnds] = (rest ?? "").split(END);
  if (
    after === undefined ||
    before?.includes(END) ||
    moreStarts.length > 0 ||
    moreEnds.length > 0
  ) {
    throw new Error(`${LIMITS_DOC} must hold one ${START} and then one ${END}`);
  }
  return `${before}${START}\n\n${table}\n\n${END}${after}`;
}

export async function genDocs(
  check: boolean,
  libraryDir: string | undefined,
  docPath: string = LIMITS_DOC,
): Promise<void> {
  if (!libraryDir) {
    throw new Error(
      "set GATE_LIBRARY_DIR to a folder that holds the gate library at packages/gates, see docs/ONBOARDING.md section 5",
    );
  }
  const { GATE_LIMITS } = await loadLibrary(libraryDir);
  if (!GATE_LIMITS || Object.keys(GATE_LIMITS).length === 0) {
    throw new Error("the gate library exports no GATE_LIMITS");
  }
  const doc = await readFile(docPath, "utf8");
  const next = replaceLimits(doc, renderLimits(GATE_LIMITS));
  if (next === doc) return;
  if (check) {
    throw new Error(
      `the gate limits table in ${LIMITS_DOC} differs from the gate library. Run npm run docs:gen and commit the result`,
    );
  }
  await writeFile(docPath, next);
}

if (isEntryPoint(import.meta.url)) {
  runMain(() =>
    genDocs(process.argv.includes("--check"), process.env.GATE_LIBRARY_DIR),
  );
}
