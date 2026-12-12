import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_TEXT_CHARS = 5_000_000;
// Every data row of the output has one cell per column, filled or not, so a few long rows and
// many short ones can turn a small input into a large output. The count is checked before any
// row is built.
export const MAX_OUTPUT_CELLS = 1_000_000;

function checkCells(columns: number, rows: number): void {
  if (columns * rows > MAX_OUTPUT_CELLS) {
    throw new FunctionError(
      `The output would have ${columns} columns and ${rows} rows, more than ${MAX_OUTPUT_CELLS} cells. Use fewer columns or split the input.`,
      { errorCode: "OUTPUT_TOO_LARGE" },
    );
  }
}

function checkText(text: string): void {
  if (text.length > MAX_TEXT_CHARS) {
    throw new FunctionError(`The text has ${text.length} characters. The limit is ${MAX_TEXT_CHARS}.`, {
      errorCode: "INPUT_TOO_LARGE",
    });
  }
}

export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quotedField = false;
  let closed = false;
  let i = 0;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        closed = true;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (closed && ch !== delimiter && ch !== "\n" && ch !== "\r") {
      throw new FunctionError("The CSV has text after a closing quote.", {
        errorCode: "CSV_TEXT_AFTER_QUOTE",
      });
    }
    if (ch === '"' && field === "") {
      quoted = true;
      quotedField = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      closed = false;
    } else if (ch === "\n" || ch === "\r") {
      closed = false;
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      if (row.length > 0 || field !== "" || quotedField) {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = "";
      quotedField = false;
    } else {
      field += ch;
    }
    i += 1;
  }
  if (quoted) {
    throw new FunctionError("The CSV has an unclosed quote.", { errorCode: "CSV_UNCLOSED_QUOTE" });
  }
  if (field !== "" || row.length > 0 || quotedField) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NEGATIVE_NUMBER = /^-\d+(?:\.\d+)?$/;

function typedCell(cell: string): string | number | boolean {
  if (cell === "true") return true;
  if (cell === "false") return false;
  if (PLAIN_NUMBER.test(cell)) {
    const number = Number(cell);
    if (String(number) === cell && (cell.includes(".") || BigInt(cell) === BigInt(number))) return number;
  }
  return cell;
}

const FORMULA_START = /^[=+@\t\r\n]/;
const jsonNumbers = JSON as typeof JSON & {
  rawJSON?: (source: string) => object;
  isRawJSON?: (value: unknown) => boolean;
};

function guardFormula(text: string): string {
  const risky = FORMULA_START.test(text) || (text.charAt(0) === "-" && !NEGATIVE_NUMBER.test(text));
  return risky ? `'${text}` : text;
}

function csvCell(value: unknown, delimiter: string, escapeFormulas: boolean): string {
  const raw =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  const text = escapeFormulas && typeof value !== "number" && !jsonNumbers.isRawJSON?.(value) ? guardFormula(raw) : raw;
  return /["\r\n]/.test(text) || text.includes(delimiter) || text.charCodeAt(0) === 0xfeff
    ? `"${text.replace(/"/g, '""')}"`
    : text;
}

function csvRow(values: unknown[], delimiter: string, escapeFormulas: boolean): string {
  if (values.length === 0) {
    throw new FunctionError("A record with no columns cannot be written as CSV.", {
      errorCode: "JSON_EMPTY_RECORD",
    });
  }
  const cells = values.map((value) => csvCell(value, delimiter, escapeFormulas));
  return cells.length === 1 && cells[0] === "" ? '""' : cells.join(delimiter);
}

type CsvValue = string | number | boolean;

export function toJson(
  text: string,
  delimiter: string,
  hasHeader: boolean,
  typedValues = false,
): { result: string; rowCount: number; rows: Array<Record<string, CsvValue> | CsvValue[]> } {
  checkText(text);
  const convert = (cell: string): CsvValue => (typedValues ? typedCell(cell) : cell);
  const rows = parseCsv(text, delimiter);
  if (hasHeader) {
    const [header = [], ...body] = rows;
    const seen = new Set<string>();
    for (const name of header) {
      if (seen.has(name)) {
        throw new FunctionError(`The CSV header has the column name "${name}" more than once.`, {
          errorCode: "CSV_DUPLICATE_HEADER",
        });
      }
      seen.add(name);
    }
    checkCells(header.length, body.length);
    body.forEach((r, idx) => {
      if (r.slice(header.length).some((cell) => cell !== "")) {
        throw new FunctionError(`Data row ${idx + 1} has more cells than the header.`, {
          errorCode: "CSV_ROW_TOO_LONG",
        });
      }
    });
    const objects = body.map((r) =>
      Object.fromEntries(header.map((h, idx) => [h, convert(r[idx] ?? "")])),
    );
    return { result: JSON.stringify(objects), rowCount: objects.length, rows: objects };
  }
  const arrays = rows.map((r) => r.map(convert));
  return { result: JSON.stringify(arrays), rowCount: arrays.length, rows: arrays };
}

function jsonColumnNames(text: string): string[] {
  const keys = new Set<string>();
  let depth = 0;
  let previous = "";
  // The input is already valid JSON. Read only keys of the top-level array's objects.
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]/g)) {
    if (depth === 2 && (previous === "{" || previous === ",") && token.startsWith('"')) {
      keys.add(JSON.parse(token) as string);
    }
    if (token === "{" || token === "[") depth++;
    if (token === "}" || token === "]") depth--;
    previous = token;
  }
  return [...keys];
}

export function toCsv(text: string, delimiter: string, escapeFormulas = true): { result: string; rowCount: number } {
  checkText(text);
  let data: unknown;
  try {
    data = JSON.parse(text, (_key, value: unknown, context?: { source: string }) => {
      if (typeof value !== "number") return value;
      const source = context?.source;
      if (source !== undefined && source === String(value)) return value;
      if (source !== undefined && jsonNumbers.rawJSON) return jsonNumbers.rawJSON(source);
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
        throw new FunctionError("This runtime cannot preserve the JSON number. Quote it to pass it as text.", {
          errorCode: "UNSAFE_NUMBER",
        });
      }
      return value;
    });
  } catch (error) {
    if (error instanceof FunctionError) throw error;
    throw new FunctionError("The input is not valid JSON.", { errorCode: "JSON_INVALID" });
  }
  if (!Array.isArray(data)) {
    throw new FunctionError("The JSON must be an array.", { errorCode: "JSON_NOT_ARRAY" });
  }
  if (data.length === 0) return { result: "", rowCount: 0 };
  if (data.every((r) => Array.isArray(r))) {
    const lines = (data as unknown[][]).map((r) => csvRow(r, delimiter, escapeFormulas));
    return { result: lines.join("\n"), rowCount: data.length };
  }
  for (const item of data) {
    if (item === null || typeof item !== "object" || Array.isArray(item) || jsonNumbers.isRawJSON?.(item)) {
      throw new FunctionError("Each item must be an object, or each item must be an array.", {
        errorCode: "JSON_MIXED_ITEMS",
      });
    }
  }
  const keys = jsonColumnNames(text);
  checkCells(keys.length, data.length);
  const lines = [csvRow(keys, delimiter, escapeFormulas)];
  for (const item of data as Record<string, unknown>[]) {
    lines.push(csvRow(keys.map((k) => (Object.hasOwn(item, k) ? item[k] : undefined)), delimiter, escapeFormulas));
  }
  return { result: lines.join("\n"), rowCount: data.length };
}

export default defineFunction({
  name: "csv-json-convert",
  description: "Converts CSV text to JSON text, or JSON text to CSV text.",
  input: {
    type: "object",
    properties: {
      direction: {
        type: "string",
        enum: ["csvToJson", "jsonToCsv"],
        description:
          "csvToJson reads CSV and returns a JSON array. jsonToCsv reads a JSON array and returns CSV.",
      },
      text: { type: "string", maxLength: MAX_TEXT_CHARS, description: "The CSV text or the JSON text to convert, up to 5000000 characters." },
      delimiter: {
        type: "string",
        enum: ["", ",", ";", "\t", "|"],
        default: ",",
        description: "Field separator. Leave empty or omit it for a comma.",
      },
      hasHeader: {
        type: "boolean",
        default: true,
        description:
          "For csvToJson only. When true, the first row names the keys of each object. When false, each row becomes an array.",
      },
      typedValues: {
        type: "boolean",
        default: false,
        description:
          "For csvToJson only. When true, a cell that is exactly true or false becomes a boolean, and a cell that is a plain number such as -5 or 10.25 becomes a number. Other cells stay text, including empty cells, 007, 1.50, 1e5, +5, numbers with spaces and whole numbers too large to keep their exact value, such as 1000000000000000100. When false, every cell is text.",
      },
      escapeFormulas: {
        type: "boolean",
        default: true,
        description:
          "For jsonToCsv only. When true, the default, a text cell that starts with =, +, @, a tab, a carriage return or a line feed, or with - and is not a plain negative number, gets a leading apostrophe so a spreadsheet does not run it as a formula. Set it to false only for a reader that is not a spreadsheet.",
      },
    },
    required: ["direction", "text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      direction: { type: "string", enum: ["csvToJson", "jsonToCsv"], description: "The direction of the conversion." },
      result: {
        type: "string",
        description:
          "The converted text. JSON text for csvToJson and CSV text for jsonToCsv.",
      },
      rowCount: {
        type: "integer",
        description: "Number of data rows converted, not counting a header row.",
      },
      rows: {
        description:
          "For csvToJson only. The same records as result, as a list. Each item is an object with a header row, or a list of cells without one.",
        type: "array",
        items: {},
      },
    },
    required: ["result", "rowCount"],
    additionalProperties: false,
  },
  handler: (input) => {
    const delimiter = input.delimiter || ",";
    const result = input.direction === "csvToJson"
      ? toJson(input.text, delimiter, input.hasHeader ?? true, input.typedValues ?? false)
      : toCsv(input.text, delimiter, input.escapeFormulas ?? true);
    return { direction: input.direction, ...result };
  },
});
