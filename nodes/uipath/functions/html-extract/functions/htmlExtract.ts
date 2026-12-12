import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { HTMLElement, type Node, parse, TextNode } from "node-html-parser";

const MAX_OUTPUT_LENGTH = 4_000_000;
const MAX_SELECTOR_LENGTH = 500;
const MAX_SELECTOR_DEPTH = 16;
const HIDDEN = new Set(["script", "style", "template", "noscript"]);
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font", "i", "kbd", "label",
  "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var",
]);

function textOf(root: Node): string {
  const parts: string[] = [];
  const stack: (Node | string)[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Node | string;
    if (typeof node === "string") {
      parts.push(node);
    } else if (node instanceof TextNode) {
      parts.push(node.text);
    } else if (node instanceof HTMLElement) {
      const tag = (node.tagName ?? "").toLowerCase();
      if (HIDDEN.has(tag) || node.hasAttribute("hidden")) continue;
      const block = !INLINE.has(tag);
      if (block) {
        parts.push(" ");
        stack.push(" ");
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
  }
  return parts.join("");
}

function visibleText(element: HTMLElement): string {
  if (element.closest("[hidden]")) return "";
  return textOf(element).replace(/\s+/g, " ").trim();
}

function checkSelector(selector: string): void {
  if (selector.length > MAX_SELECTOR_LENGTH) {
    throw new Error(`The selector is longer than ${MAX_SELECTOR_LENGTH} characters.`);
  }
  let depth = 0;
  for (const char of selector) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    if (depth > MAX_SELECTOR_DEPTH) {
      throw new Error(`The selector nests parentheses deeper than ${MAX_SELECTOR_DEPTH} levels.`);
    }
  }
}

function select(root: HTMLElement, selector: string): HTMLElement[] {
  checkSelector(selector);
  try {
    return root.querySelectorAll(selector);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`"${selector}" is not a valid CSS selector: ${reason}`);
  }
}

function tooLarge(): Error {
  return new Error(
    `The matches hold more than ${MAX_OUTPUT_LENGTH} characters. Use a selector that matches fewer or smaller elements.`,
  );
}

function checkBudget(matches: HTMLElement[]): void {
  const estimate = matches.reduce((sum, element) => sum + element.range[1] - element.range[0], 0);
  if (estimate > MAX_OUTPUT_LENGTH) throw tooLarge();
}

function tableRows(table: HTMLElement): string[][] {
  if (table.tagName !== "TABLE") {
    throw new Error(`table needs the selector to match a table element, and it matched ${table.tagName.toLowerCase()}.`);
  }
  return table
    .querySelectorAll("tr")
    .filter((row) => row.closest("table") === table)
    .map((row) =>
      row.childNodes
        .filter((cell): cell is HTMLElement => cell instanceof HTMLElement && (cell.tagName === "TD" || cell.tagName === "TH"))
        .map(visibleText),
    );
}

export default defineFunction({
  name: "htmlExtract",
  description: "Extracts text, HTML, attribute values or table rows from HTML by CSS selector.",
  input: {
    type: "object",
    properties: {
      html: {
        type: "string",
        maxLength: 1000000,
        description: "The HTML to read, a full page or a fragment, at most 1,000,000 characters.",
      },
      selector: {
        type: "string",
        minLength: 1,
        maxLength: 500,
        description:
          "CSS selector of the elements to extract, such as h1, div.price, a[href] or table#prices. At most 500 characters and 16 nested parentheses.",
      },
      returnValue: {
        type: "string",
        enum: ["", "text", "html", "outerHtml", "attribute", "table"],
        description:
          "What to read from each match. text is the visible text, without script, style or elements with the hidden attribute, with whitespace collapsed. html is the inner HTML. outerHtml includes the element itself. attribute reads the attribute named in attribute. table returns the rows of the first match, which must be a table. Empty means text.",
      },
      attribute: {
        type: "string",
        description: "Attribute to read when returnValue is attribute, such as href or src.",
      },
    },
    required: ["html", "selector"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      value: {
        type: "string",
        description:
          "The value of the first match. Empty when nothing matched, or in attribute mode when the first match has no such attribute.",
      },
      values: {
        type: "array",
        items: { type: "string" },
        description: "The value of every match in document order. In attribute mode, matches without the attribute are left out.",
      },
      count: {
        type: "integer",
        description: "Number of elements the selector matched.",
      },
      rows: {
        type: "array",
        items: { type: "array", items: { type: "string" } },
        description: "For table, the cell text of each row of the first match. Empty for the other modes.",
      },
    },
    required: ["value", "values", "count", "rows"],
    additionalProperties: false,
  },
  handler: (input) => {
    const mode = input.returnValue || "text";
    if (mode === "attribute" && !input.attribute) {
      throw new Error("attribute is required when returnValue is attribute.");
    }
    const root = parse(input.html, { blockTextElements: { script: true, noscript: true, style: true } });
    const matches = select(root, input.selector);
    if (mode === "attribute") {
      const attribute = input.attribute ?? "";
      const values = matches.flatMap((element) => element.getAttribute(attribute) ?? []);
      return { value: matches[0]?.getAttribute(attribute) ?? "", values, count: matches.length, rows: [] };
    }
    checkBudget(matches);
    const rows = mode === "table" && matches.length > 0 ? tableRows(matches[0]) : [];
    let total = 0;
    const values = matches.map((element) => {
      const value =
        mode === "html" ? element.innerHTML : mode === "outerHtml" ? element.outerHTML : visibleText(element);
      total += value.length;
      if (total > MAX_OUTPUT_LENGTH) throw tooLarge();
      return value;
    });
    return { value: values[0] ?? "", values, count: matches.length, rows };
  },
});
