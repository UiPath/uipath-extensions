import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_JSON_CHARS = 5_000_000;
export const MAX_QUERY_CHARS = 1_000;
export const MAX_DEPTH = 200;
export const MAX_STEPS = 1_000_000;
export const MAX_RESULT_CHARS = 5_000_000;
const MAX_FILTER_NESTING = 32;

type Selector =
  | { kind: "name"; name: string }
  | { kind: "index"; index: number }
  | { kind: "wild" }
  | { kind: "slice"; start?: number; end?: number; step?: number }
  | { kind: "filter"; expr: Expr };

export type Segment = { descendant: boolean; selectors: Selector[] };

type Path = { kind: "path"; root: boolean; segments: Segment[] };
type Operand = Path | { kind: "literal"; value: string | number | boolean | null };
type CompareOp = "==" | "!=" | "<=" | ">=" | "<" | ">";

type Expr =
  | { kind: "or"; items: Expr[] }
  | { kind: "and"; items: Expr[] }
  | { kind: "not"; expr: Expr }
  | { kind: "exists"; path: Path }
  | { kind: "compare"; op: CompareOp; left: Operand; right: Operand };

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

const NAME = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*/y;
const INTEGER = /-?(?:0|[1-9]\d*)/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const KEYWORD = /(?:true|false|null)(?![A-Za-z0-9_])/y;
const FUNCTION_CALL = /[a-z][a-z0-9_]*\s*\(/y;
const COMPARE_OPS: CompareOp[] = ["==", "!=", "<=", ">=", "<", ">"];
const ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", "/": "/", "\\": "\\", "'": "'", '"': '"' };

export function parseQuery(source: string): Segment[] {
  if (source.length > MAX_QUERY_CHARS) {
    fail(`The query has ${source.length} characters. The limit is ${MAX_QUERY_CHARS}.`, "QUERY_TOO_LONG");
  }
  const text = source.trim();
  let pos = 0;
  let nesting = 0;

  const bad = (what: string): never => fail(`The query is not valid at character ${pos + 1}: ${what}.`, "QUERY_INVALID");
  const skipSpace = (): void => {
    while (pos < text.length && " \t\n\r".includes(text.charAt(pos))) pos += 1;
  };
  const eat = (token: string): boolean => {
    if (!text.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  };
  const match = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = pos;
    const found = pattern.exec(text);
    if (!found) return undefined;
    pos += found[0].length;
    return found[0];
  };
  const deeper = (): void => {
    nesting += 1;
    if (nesting > MAX_FILTER_NESTING) bad(`filters are nested more than ${MAX_FILTER_NESTING} levels`);
  };

  function parseName(): string {
    return match(NAME) ?? bad("expected a key name");
  }

  function parseInteger(): number | undefined {
    const digits = match(INTEGER);
    if (digits === undefined) return undefined;
    const value = Number(digits);
    if (!Number.isSafeInteger(value)) bad("the number is too large");
    return value === 0 ? 0 : value;
  }

  function parseString(): string {
    const quote = text.charAt(pos);
    pos += 1;
    let value = "";
    for (;;) {
      if (pos >= text.length) bad("the quoted text has no closing quote");
      const ch = text.charAt(pos);
      pos += 1;
      if (ch === quote) return value;
      if (ch.charCodeAt(0) < 0x20) bad("a control character must be escaped");
      if (ch !== "\\") {
        value += ch;
        continue;
      }
      const escape = text.charAt(pos);
      pos += 1;
      if (escape === "u") {
        const hex = text.slice(pos, pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) bad("expected four hex digits after \\u");
        value += String.fromCharCode(Number.parseInt(hex, 16));
        pos += 4;
      } else if (Object.hasOwn(ESCAPES, escape)) {
        value += ESCAPES[escape];
      } else {
        bad("unknown escape in quoted text");
      }
    }
  }

  function parseSegments(): Segment[] {
    const segments: Segment[] = [];
    for (;;) {
      const before = pos;
      skipSpace();
      const descendant = eat("..");
      if (descendant || eat(".")) {
        if (eat("*")) segments.push({ descendant, selectors: [{ kind: "wild" }] });
        else if (descendant && text.charAt(pos) === "[") segments.push({ descendant, selectors: parseBracket() });
        else segments.push({ descendant, selectors: [{ kind: "name", name: parseName() }] });
      } else if (text.charAt(pos) === "[") {
        segments.push({ descendant: false, selectors: parseBracket() });
      } else {
        pos = before;
        return segments;
      }
    }
  }

  function parseBracket(): Selector[] {
    pos += 1;
    const selectors: Selector[] = [];
    for (;;) {
      skipSpace();
      selectors.push(parseSelector());
      skipSpace();
      if (eat("]")) return selectors;
      if (!eat(",")) bad("expected , or ]");
    }
  }

  function parseSelector(): Selector {
    const ch = text.charAt(pos);
    if (eat("*")) return { kind: "wild" };
    if (ch === "'" || ch === '"') return { kind: "name", name: parseString() };
    if (eat("?")) {
      deeper();
      const expr = parseOr();
      nesting -= 1;
      return { kind: "filter", expr };
    }
    const start = parseInteger();
    skipSpace();
    if (!eat(":")) {
      if (start === undefined) bad("expected a key, an index, a slice, * or a filter");
      return { kind: "index", index: start as number };
    }
    skipSpace();
    const end = parseInteger();
    skipSpace();
    let step: number | undefined;
    if (eat(":")) {
      skipSpace();
      step = parseInteger();
    }
    return { kind: "slice", start, end, step };
  }

  function parseOr(): Expr {
    const items = [parseAnd()];
    for (;;) {
      skipSpace();
      if (!eat("||")) return items.length === 1 ? (items[0] as Expr) : { kind: "or", items };
      items.push(parseAnd());
    }
  }

  function parseAnd(): Expr {
    const items = [parseBasic()];
    for (;;) {
      skipSpace();
      if (!eat("&&")) return items.length === 1 ? (items[0] as Expr) : { kind: "and", items };
      items.push(parseBasic());
    }
  }

  function parseGroup(): Expr {
    deeper();
    pos += 1;
    const expr = parseOr();
    skipSpace();
    if (!eat(")")) bad("expected )");
    nesting -= 1;
    return expr;
  }

  function parseBasic(): Expr {
    skipSpace();
    if (eat("!")) {
      skipSpace();
      if (text.charAt(pos) === "(") return { kind: "not", expr: parseGroup() };
      const operand = parseOperand();
      if (operand.kind !== "path") bad("! needs a path or a group in parentheses");
      return { kind: "not", expr: { kind: "exists", path: operand as Path } };
    }
    if (text.charAt(pos) === "(") return parseGroup();
    const left = parseOperand();
    skipSpace();
    const op = COMPARE_OPS.find((candidate) => eat(candidate));
    if (!op) {
      if (left.kind !== "path") bad("a value needs a comparison such as ==");
      return { kind: "exists", path: left as Path };
    }
    skipSpace();
    const right = parseOperand();
    for (const operand of [left, right]) {
      if (operand.kind === "path" && !isSingular(operand.segments)) {
        bad("a compared path must name one value, so it cannot use *, .., a slice, a filter or a list");
      }
    }
    return { kind: "compare", op, left, right };
  }

  function parseOperand(): Operand {
    const ch = text.charAt(pos);
    if (ch === "@" || ch === "$") {
      pos += 1;
      return { kind: "path", root: ch === "$", segments: parseSegments() };
    }
    if (ch === "'" || ch === '"') return { kind: "literal", value: parseString() };
    const keyword = match(KEYWORD);
    if (keyword !== undefined) return { kind: "literal", value: keyword === "null" ? null : keyword === "true" };
    FUNCTION_CALL.lastIndex = pos;
    if (FUNCTION_CALL.test(text)) bad("functions are not supported");
    const number = match(NUMBER);
    if (number === undefined) return bad("expected a value, @ or $");
    if (!Number.isFinite(Number(number))) bad("the number is too large");
    return { kind: "literal", value: Number(number) };
  }

  if (!eat("$")) bad("the query must start with $");
  const segments = parseSegments();
  skipSpace();
  if (pos !== text.length) bad("unexpected text");
  return segments;
}

function isSingular(segments: Segment[]): boolean {
  return segments.every(
    (segment) =>
      !segment.descendant &&
      segment.selectors.length === 1 &&
      (segment.selectors[0]?.kind === "name" || segment.selectors[0]?.kind === "index"),
  );
}

type Budget = { steps: number };

function spend(budget: Budget, amount = 1): void {
  budget.steps += amount;
  if (budget.steps > MAX_STEPS) {
    fail(`The query takes more than ${MAX_STEPS} steps on this JSON. Use a narrower query.`, "QUERY_TOO_EXPENSIVE");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function childrenOf(node: unknown): unknown[] {
  if (Array.isArray(node)) return node;
  return isRecord(node) ? Object.values(node) : [];
}

function select(selector: Selector, node: unknown, root: unknown, out: unknown[], budget: Budget): void {
  spend(budget);
  if (selector.kind === "name") {
    if (isRecord(node) && Object.hasOwn(node, selector.name)) out.push(node[selector.name]);
    return;
  }
  if (selector.kind === "wild") {
    for (const child of childrenOf(node)) {
      spend(budget);
      out.push(child);
    }
    return;
  }
  if (selector.kind === "filter") {
    for (const child of childrenOf(node)) {
      spend(budget);
      if (test(selector.expr, child, root, budget)) out.push(child);
    }
    return;
  }
  if (!Array.isArray(node)) return;
  const length = node.length;
  if (selector.kind === "index") {
    const index = selector.index < 0 ? length + selector.index : selector.index;
    if (index >= 0 && index < length) out.push(node[index]);
    return;
  }
  const step = selector.step ?? 1;
  if (step === 0) return;
  const bound = (value: number, low: number, high: number): number =>
    Math.min(Math.max(value < 0 ? length + value : value, low), high);
  if (step > 0) {
    const upper = bound(selector.end ?? length, 0, length);
    for (let i = bound(selector.start ?? 0, 0, length); i < upper; i += step) {
      spend(budget);
      out.push(node[i]);
    }
  } else {
    const lower = selector.end === undefined ? -1 : bound(selector.end, -1, length - 1);
    for (let i = bound(selector.start ?? length - 1, -1, length - 1); i > lower; i += step) {
      spend(budget);
      out.push(node[i]);
    }
  }
}

function walk(segments: Segment[], start: unknown, root: unknown, budget: Budget): unknown[] {
  let nodes: unknown[] = [start];
  for (const segment of segments) {
    const next: unknown[] = [];
    for (const node of nodes) {
      if (!segment.descendant) {
        for (const selector of segment.selectors) select(selector, node, root, next, budget);
        continue;
      }
      const stack: unknown[] = [node];
      while (stack.length > 0) {
        const current = stack.pop();
        for (const selector of segment.selectors) select(selector, current, root, next, budget);
        const children = childrenOf(current);
        spend(budget, children.length);
        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          if (typeof child === "object" && child !== null) stack.push(child);
        }
      }
    }
    nodes = next;
  }
  return nodes;
}

type Found = { found: boolean; value: unknown };

function valueOf(operand: Operand, current: unknown, root: unknown, budget: Budget): Found {
  if (operand.kind === "literal") return { found: true, value: operand.value };
  const nodes = walk(operand.segments, operand.root ? root : current, root, budget);
  return { found: nodes.length > 0, value: nodes[0] };
}

// A long text costs more steps to compare than a short one.
function textCost(a: string, b: string): number {
  return 1 + Math.ceil(Math.min(a.length, b.length) / 64);
}

function deepEqual(a: unknown, b: unknown, budget: Budget): boolean {
  if (typeof a === "string" && typeof b === "string") {
    if (a.length !== b.length) return false;
    spend(budget, textCost(a, b));
    return a === b;
  }
  spend(budget);
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, index) => deepEqual(item, b[index], budget));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  const otherCount = Object.keys(b).length;
  spend(budget, keys.length + otherCount);
  return (
    keys.length === otherCount &&
    keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key], budget))
  );
}

function equal(a: Found, b: Found, budget: Budget): boolean {
  if (!a.found || !b.found) return a.found === b.found;
  return deepEqual(a.value, b.value, budget);
}

function less(a: Found, b: Found, budget: Budget): boolean {
  if (!a.found || !b.found) return false;
  if (typeof a.value === "number" && typeof b.value === "number") return a.value < b.value;
  if (typeof a.value !== "string" || typeof b.value !== "string") return false;
  spend(budget, textCost(a.value, b.value));
  return a.value < b.value;
}

function test(expr: Expr, current: unknown, root: unknown, budget: Budget): boolean {
  spend(budget);
  if (expr.kind === "or") return expr.items.some((item) => test(item, current, root, budget));
  if (expr.kind === "and") return expr.items.every((item) => test(item, current, root, budget));
  if (expr.kind === "not") return !test(expr.expr, current, root, budget);
  if (expr.kind === "exists") {
    return walk(expr.path.segments, expr.path.root ? root : current, root, budget).length > 0;
  }
  const left = valueOf(expr.left, current, root, budget);
  const right = valueOf(expr.right, current, root, budget);
  if (expr.op === "==") return equal(left, right, budget);
  if (expr.op === "!=") return !equal(left, right, budget);
  if (expr.op === "<") return less(left, right, budget);
  if (expr.op === ">") return less(right, left, budget);
  if (expr.op === "<=") return less(left, right, budget) || equal(left, right, budget);
  return less(right, left, budget) || equal(left, right, budget);
}

function checkDepth(text: string): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === 0x5c) i += 1;
      else if (code === 0x22) inString = false;
    } else if (code === 0x22) {
      inString = true;
    } else if (code === 0x7b || code === 0x5b) {
      depth += 1;
      if (depth > MAX_DEPTH) fail(`The JSON is nested more than ${MAX_DEPTH} levels deep.`, "JSON_TOO_DEEP");
    } else if (code === 0x7d || code === 0x5d) {
      depth -= 1;
    }
  }
}

function checkNumber(_key: string, value: unknown): unknown {
  if (typeof value === "number" && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    fail("A number in the JSON is outside the safe range. Quote large integers to keep them as text.", "UNSAFE_NUMBER");
  }
  return value;
}

export function parseJson(text: string): unknown {
  if (text.length > MAX_JSON_CHARS) {
    fail(`The JSON has ${text.length} characters. The limit is ${MAX_JSON_CHARS}.`, "INPUT_TOO_LARGE");
  }
  checkDepth(text);
  try {
    return JSON.parse(text, checkNumber);
  } catch (error) {
    if (error instanceof FunctionError) throw error;
    return fail("The input is not valid JSON.", "JSON_INVALID");
  }
}

export function query(json: string, path: string): { result: string; count: number; matches: unknown[] } {
  const segments = parseQuery(path);
  const root = parseJson(json);
  const matches = walk(segments, root, root, { steps: 0 });
  const parts: string[] = [];
  let size = 2;
  for (const value of matches) {
    const part = JSON.stringify(value);
    size += part.length + 1;
    if (size > MAX_RESULT_CHARS) {
      fail(`The result is longer than ${MAX_RESULT_CHARS} characters. Use a narrower query.`, "OUTPUT_TOO_LARGE");
    }
    parts.push(part);
  }
  return { result: `[${parts.join(",")}]`, count: matches.length, matches };
}

export default defineFunction({
  name: "json-query",
  description: "Selects and filters values from JSON text with a JSONPath query.",
  input: {
    type: "object",
    properties: {
      json: {
        type: "string",
        maxLength: MAX_JSON_CHARS,
        description:
          "The JSON text to search, up to 5000000 characters and 200 levels deep. Quote integers outside the safe integer range to keep them as text.",
      },
      query: {
        type: "string",
        minLength: 1,
        maxLength: MAX_QUERY_CHARS,
        description:
          "A JSONPath query that starts with $. Examples: $.customer.name reads one value, $.items[*].sku reads a field of every item, $.items[0:3] reads the first three items, $..email finds a key at any depth, and $.items[?@.price > 10 && @.inStock == true] keeps the items that pass a test. A filter compares with ==, !=, <, <=, > and >=, joins tests with &&, || and !, and tests that a key exists with [?@.key]. Functions such as length() are not supported.",
      },
    },
    required: ["json", "query"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      result: {
        type: "string",
        description: "The matched values as the text of one JSON array, in document order. It is [] when nothing matches.",
      },
      count: { type: "integer", description: "Number of matched values." },
      matches: {
        type: "array",
        items: {},
        description: "The same matched values as a list.",
      },
    },
    required: ["result", "count", "matches"],
    additionalProperties: false,
  },
  handler: (input) => query(input.json, input.query),
});
