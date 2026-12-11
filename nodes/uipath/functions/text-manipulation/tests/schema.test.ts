import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import node from "../functions/textManipulation.ts";
import { ERROR_CODES } from "../functions/_errors.ts";
import { OPERATIONS } from "../functions/_ops.ts";
import { problems, type Schema } from "./validate-schema.ts";
import { call, fails, textOf } from "./helpers.ts";

type Property = { type?: string; description?: string; enum?: string[]; default?: unknown };
const input = node.input as { properties: Record<string, Property>; required: string[]; additionalProperties: boolean };
const output = node.output as { properties: Record<string, Property>; required: string[] };

const EXPECTED_INPUTS = [
  "operation", "text", "interpretEscapes", "search", "replacement", "replaceAll", "caseSensitive", "pattern", "flags",
  "extractAll", "group", "groupName", "separator", "useRegex", "limit", "trimParts", "removeEmpty", "items", "skipEmpty",
  "blankIsEmpty", "caseType", "locale", "side", "characters", "trimString", "targetLength", "padString", "unit", "start",
  "end", "length", "maxLength", "ellipsis", "wordBoundary", "times", "prefix", "suffix", "form", "whitespaceMode",
  "newline", "preserveNewlines", "descending", "sortMode", "numeric", "format", "charset", "addBom", "stripBom",
  "urlScope", "plusAsSpace", "entityScope", "preserveLineBreaks", "decodeEntities", "filterMode", "classes",
];

describe("function definition", () => {
  test("has the name of the template operation and a description", () => {
    assert.equal(node.name, "textManipulation");
    assert.ok((node.description ?? "").length > 40);
  });

  test("the input schema lists exactly the fields that the handler can read", () => {
    assert.deepEqual(Object.keys(input.properties).sort(), [...EXPECTED_INPUTS].sort());
    assert.deepEqual(input.required, ["operation"]);
    assert.equal(input.additionalProperties, false);
  });

  test("every input and output field has a description", () => {
    for (const [name, property] of Object.entries(input.properties)) {
      assert.ok((property.description ?? "").length > 20, `input ${name}`);
    }
    for (const [name, property] of Object.entries(output.properties)) {
      assert.ok((property.description ?? "").length > 10, `output ${name}`);
    }
  });

  test("the operation enum matches the handler table and the description names each one", () => {
    const operation = input.properties.operation as Property;
    assert.deepEqual(operation.enum, [...OPERATIONS]);
    for (const name of OPERATIONS) assert.ok((operation.description ?? "").includes(name), `operation description misses ${name}`);
  });

  test("every field mentions the operations that read it", () => {
    const operationNames = new Set<string>(OPERATIONS);
    for (const [name, property] of Object.entries(input.properties)) {
      if (name === "operation" || name === "text" || name === "interpretEscapes") continue;
      const words = new Set((property.description ?? "").split(/[^A-Za-z]+/));
      assert.ok([...operationNames].some((operation) => words.has(operation)) || words.has("sortLines") || words.has("changeCase"), `${name} names no operation`);
    }
  });

  test("optional enum fields accept the empty string, as designers may send it for an unset value", () => {
    for (const [name, property] of Object.entries(input.properties)) {
      if (name === "operation" || property.enum === undefined) continue;
      assert.ok(property.enum.includes(""), `${name} must allow ""`);
    }
  });

  test("the split limit accepts the 0 that a designer sends for an unset value", () => {
    assert.deepEqual(problems(node.input as Schema, { operation: "split", text: "a,b", separator: ",", limit: 0 }), []);
    assert.equal(input.properties.limit?.default, 0);
  });

  test("the template lists the same single operation as the function", () => {
    const template = JSON.parse(readFileSync(new URL("../uipath-extensions.json", import.meta.url), "utf8")) as {
      display: { label: string; description: string };
      operations: { name: string; description: string }[];
      tags: string[];
    };
    assert.deepEqual(template.operations.map((operation) => operation.name), [node.name]);
    assert.ok(template.display.label.length >= 1 && template.display.label.length <= 40);
    assert.ok(template.display.description.length >= 1 && template.display.description.length <= 200);
    assert.doesNotMatch(`${template.display.label}${template.display.description}`, /[<>]/);
    assert.ok(template.tags.length <= 8 && template.tags.every((tag) => tag === tag.toLowerCase()));
    assert.doesNotMatch(JSON.stringify(template), /Describe what/);
  });
});

describe("empty strings count as not set", () => {
  test("an empty enum field uses the default", () => {
    assert.equal(textOf({ operation: "pad", text: "5", targetLength: 3, padString: "0", side: "", unit: "" }), "005");
    assert.equal(textOf({ operation: "trim", text: "  a  ", side: "", characters: "", trimString: "" }), "a");
    assert.equal(textOf({ operation: "encode", text: "a", format: "hex", charset: "" }), "61");
    assert.equal(textOf({ operation: "sortLines", text: "b\na", sortMode: "", locale: "" }), "a\nb");
    assert.equal(textOf({ operation: "regexReplace", text: "A", pattern: "a", flags: "", replacement: "x" }), "A");
    assert.equal(textOf({ operation: "normalizeWhitespace", text: "a  b", whitespaceMode: "collapse", newline: "" }), "a b");
  });

  test("an empty required choice is reported as missing", () => {
    fails({ operation: "changeCase", text: "a", caseType: "" }, "INVALID_INPUT", '"caseType" is required');
    fails({ operation: "encode", text: "a", format: "" }, "INVALID_INPUT", '"format" is required');
    fails({ operation: "filterCharacters", text: "a", filterMode: "", classes: ["digits"] }, "INVALID_INPUT", '"filterMode" is required');
  });

  test("an empty groupName does not shadow group", () => {
    assert.deepEqual(call({ operation: "regexExtract", text: "a1", pattern: "(\\d)", group: 1, groupName: "" }).items, ["1"]);
  });

  test("an empty text, search value or replacement keeps its meaning", () => {
    assert.equal(textOf({ operation: "replace", text: "abc", search: "b", replacement: "" }), "ac");
    assert.equal(textOf({ operation: "concat", text: "abc", prefix: "", suffix: "!" }), "abc!");
    assert.equal(textOf({ operation: "truncate", text: "abcdef", maxLength: 3, ellipsis: "" }), "abc");
  });
});

describe("handler through the function definition", () => {
  test("returns the typed output", async () => {
    const out = await node.handler({ operation: "trim", text: " a " }, {} as never);
    assert.deepEqual(out, { operation: "trim", text: "a", changed: true });
    assert.deepEqual(problems(node.output as Schema, out), []);
  });

  test("throws a FunctionError that carries a code a flow can branch on", async () => {
    await assert.rejects(
      async () => node.handler({ operation: "replace", text: "a", search: "" }, {} as never),
      (error: unknown) => {
        const failure = error as { name?: string; errorCode?: string };
        assert.equal(failure.name, "FunctionError");
        assert.equal(failure.errorCode, "INVALID_INPUT");
        return true;
      },
    );
  });

  test("the error codes are the documented set", () => {
    assert.deepEqual([...ERROR_CODES].sort(), [
      "DECODE_FAILED",
      "INPUT_TOO_LARGE",
      "INVALID_ESCAPE",
      "INVALID_INPUT",
      "INVALID_LOCALE",
      "INVALID_REGEX",
      "INVALID_REGEX_FLAGS",
      "INVALID_UNICODE",
      "OUTPUT_TOO_LARGE",
      "TOO_MANY_MATCHES",
      "UNMAPPABLE_CHARACTER",
      "UNSAFE_REGEX",
      "UNSUPPORTED_CHARSET",
    ]);
  });
});

describe("no secrets and no network", () => {
  test("the function source imports no network, file or process module", () => {
    const names = ["_ops", "_regex", "_text", "_case", "_codec", "_entities", "_errors", "_schema", "textManipulation"];
    for (const name of names) {
      const source = readFileSync(new URL(`../functions/${name}.ts`, import.meta.url), "utf8");
      assert.doesNotMatch(source, /from "node:(fs|http|https|net|child_process|dns|tls|vm|worker_threads)"/, name);
      assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|process\.env|eval)\b\s*\(/, name);
    }
  });
});
