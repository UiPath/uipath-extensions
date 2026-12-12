import { describe, expect, it } from "vitest";
import convertFunction, { convert } from "../functions/convert.ts";

it("rejects integers outside the safely representable range in either direction", () => {
  expect(() => convert({ mode: "encode", text: '{"id":9007199254740993}' }))
    .toThrow(expect.objectContaining({ errorCode: "UNSAFE_NUMBER" }));
  expect(() => convert({ mode: "decode", text: "id: 9007199254740993" }))
    .toThrow(expect.objectContaining({ errorCode: "UNSAFE_NUMBER" }));
  expect(convert({ mode: "encode", text: '{"id":"9007199254740993"}' }))
    .toBe('id: "9007199254740993"');
});


describe("convert", () => {
  it("round trips nested data", () => {
    const value = { a: [1, 2, { b: "x, y" }], c: null, d: "line\nbreak" };
    const toon = convert({ mode: "encode", text: JSON.stringify(value) });
    expect(JSON.parse(convert({ mode: "decode", text: toon }))).toEqual(value);
  });

  it("uses the requested delimiter", () => {
    const text = JSON.stringify({ r: [{ a: 1, b: 2 }, { a: 3, b: 4 }] });
    expect(convert({ mode: "encode", text, delimiter: "|" })).toBe(
      "r[2|]{a|b}:\n  1|2\n  3|4",
    );
  });

  it("gives the error codes", () => {
    expect(() => convert({ mode: "encode", text: "{" })).toThrow(
      expect.objectContaining({ errorCode: "INVALID_JSON" }),
    );
    expect(() => convert({ mode: "decode", text: "x[2]: a" })).toThrow(
      expect.objectContaining({ errorCode: "INVALID_TOON" }),
    );
  });

  it("accepts a count mismatch only when strict is false", () => {
    expect(
      JSON.parse(convert({ mode: "decode", text: "x[2]: a", strict: false })),
    ).toBeDefined();
  });
});

describe("function contract", () => {
  it("describes every input property and closes the output", () => {
    const input = convertFunction.input as {
      properties: Record<string, { description?: string }>;
    };
    for (const [name, schema] of Object.entries(input.properties)) {
      expect(schema.description, `input ${name}`).toBeTruthy();
    }
    expect(convertFunction.output).toMatchObject({ additionalProperties: false });
  });
});

describe("indentSize", () => {
  it("applies a custom indent when encoding and when decoding", () => {
    const text = JSON.stringify({ a: { b: 1 } });
    const toon = convert({ mode: "encode", text, indentSize: 4 });
    expect(toon).toBe("a:\n    b: 1");
    expect(convert({ mode: "decode", text: toon, indentSize: 4 })).toBe(text);
  });
});
