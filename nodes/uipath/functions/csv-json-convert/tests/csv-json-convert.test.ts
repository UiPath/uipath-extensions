import assert from "node:assert/strict";
import { test } from "node:test";
import csvJsonConvert, { parseCsv, toCsv, toJson as toJsonWithRows } from "../functions/csv-json-convert.ts";

const json = (value: unknown) => JSON.stringify(value);
const bom = String.fromCharCode(0xfeff);

test("jsonToCsv preserves JSON numeric literals in cells and nested JSON", () => {
  assert.equal(toCsv('[{"id":9007199254740993}]', ",").result, "id\n9007199254740993");
  assert.equal(toCsv('[[-9007199254740993,1e999]]', ",").result, "-9007199254740993,1e999");
  assert.equal(toCsv('[[{"id":9007199254740993}]]', ",").result, '"{""id"":9007199254740993}"');
  assert.equal(toCsv("[[0.1234567890123456789,1e-999]]", ",").result, "0.1234567890123456789,1e-999");
  assert.equal(errorCodeOf(() => toCsv('[{"id":1},9007199254740993]', ",")), "JSON_MIXED_ITEMS");
});


function toJson(text: string, delimiter: string, hasHeader: boolean, typedValues = false) {
  const { result, rowCount } = toJsonWithRows(text, delimiter, hasHeader, typedValues);
  return { result, rowCount };
}

function errorCodeOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return (error as { errorCode?: unknown }).errorCode;
  }
  return undefined;
}

test("csvToJson reads a header row into objects", () => {
  assert.deepEqual(toJson("a,b\n1,2\n3,4", ",", true), {
    result: json([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]),
    rowCount: 2,
  });
});

test("csvToJson without a header returns arrays", () => {
  assert.deepEqual(toJson("a,b\n1,2", ",", false), { result: json([["a", "b"], ["1", "2"]]), rowCount: 2 });
});

test("csvToJson honours the other delimiters", () => {
  for (const delimiter of [";", "\t", "|"]) {
    const text = ["a", "b"].join(delimiter) + "\n" + ["1", "2"].join(delimiter);
    assert.deepEqual(toJson(text, delimiter, true), { result: json([{ a: "1", b: "2" }]), rowCount: 1 });
  }
});

test("csvToJson keeps a line break and a delimiter inside quotes", () => {
  assert.deepEqual(toJson('a,b\n"x\ny","p,q"', ",", true), { result: json([{ a: "x\ny", b: "p,q" }]), rowCount: 1 });
  assert.deepEqual(toJson('a\n"x\r\ny"', ",", true), { result: json([{ a: "x\r\ny" }]), rowCount: 1 });
});

test("csvToJson handles CRLF rows, a BOM and a trailing newline without adding a record", () => {
  assert.deepEqual(toJson("﻿a,b\r\n1,2\r\n", ",", true), { result: json([{ a: "1", b: "2" }]), rowCount: 1 });
});

test("csvToJson skips a blank physical line", () => {
  assert.deepEqual(toJson("a\n\nb\n\n", ",", false), { result: json([["a"], ["b"]]), rowCount: 2 });
});

test("csvToJson keeps a quoted empty record in the middle of the input", () => {
  assert.deepEqual(toJson('a\n""\nb', ",", false), { result: json([["a"], [""], ["b"]]), rowCount: 3 });
});

test("csvToJson keeps a quoted empty record at the end of the input", () => {
  assert.deepEqual(toJson('a\n""', ",", false), { result: json([["a"], [""]]), rowCount: 2 });
  assert.deepEqual(toJson('a\n""\n', ",", false), { result: json([["a"], [""]]), rowCount: 2 });
});

test("csvToJson keeps a record made only of delimiters", () => {
  assert.deepEqual(toJson("a,b\n,", ",", false), { result: json([["a", "b"], ["", ""]]), rowCount: 2 });
});

test("csvToJson fills a short row with empty strings", () => {
  assert.deepEqual(toJson("a,b\n1", ",", true), { result: json([{ a: "1", b: "" }]), rowCount: 1 });
});

test("csvToJson rejects a duplicate header name", () => {
  assert.equal(errorCodeOf(() => toJson("a,a\n1,2", ",", true)), "CSV_DUPLICATE_HEADER");
});

test("csvToJson allows a duplicate first row when there is no header", () => {
  assert.deepEqual(toJson("a,a\n1,2", ",", false), { result: json([["a", "a"], ["1", "2"]]), rowCount: 2 });
});

test("csvToJson rejects a row with a non-empty cell beyond the header", () => {
  assert.equal(errorCodeOf(() => toJson("a,b\n1,2,3", ",", true)), "CSV_ROW_TOO_LONG");
  assert.throws(() => toJson("a,b\n1,2\n3,4,5", ",", true), { message: "Data row 2 has more cells than the header." });
});

test("csvToJson accepts a trailing delimiter that adds only an empty cell", () => {
  assert.deepEqual(toJson("a,b\n1,2,", ",", true), { result: json([{ a: "1", b: "2" }]), rowCount: 1 });
});

test("csvToJson rejects an unclosed quote", () => {
  assert.equal(errorCodeOf(() => toJson('a,b\n"x', ",", true)), "CSV_UNCLOSED_QUOTE");
});

test("csvToJson rejects text after a closing quote", () => {
  for (const text of ['a,b\n"x"y,2', 'a\n"x"y', 'a\n"x" ,', 'a\n""x', 'a\n"x""y"z']) {
    assert.equal(errorCodeOf(() => toJson(text, ",", true)), "CSV_TEXT_AFTER_QUOTE", JSON.stringify(text));
    assert.equal(errorCodeOf(() => toJson(text, ",", false)), "CSV_TEXT_AFTER_QUOTE", JSON.stringify(text));
  }
});

test("csvToJson accepts a closing quote followed by a delimiter, a line break or the end", () => {
  assert.deepEqual(toJson('a,b\n"x","y"\r\n"p",q\n"r","s"', ",", true), {
    result: json([
      { a: "x", b: "y" },
      { a: "p", b: "q" },
      { a: "r", b: "s" },
    ]),
    rowCount: 3,
  });
});

test("csvToJson keeps a quote that sits inside an unquoted field", () => {
  assert.deepEqual(toJson('a\nx"y', ",", true), { result: json([{ a: 'x"y' }]), rowCount: 1 });
});

test("the handler reports an unclosed quote and text after a closing quote", () => {
  const run = (text: string) => () => csvJsonConvert.handler({ direction: "csvToJson", text }, {} as never);
  assert.throws(run('a,b\n"x'), { errorCode: "CSV_UNCLOSED_QUOTE", message: "The CSV has an unclosed quote." });
  assert.throws(run('a\n"x"y'), {
    errorCode: "CSV_TEXT_AFTER_QUOTE",
    message: "The CSV has text after a closing quote.",
  });
});

test("jsonToCsv writes the union of keys in first-seen order and leaves a missing key empty", () => {
  assert.deepEqual(toCsv(json([{ a: 1 }, { b: 2, a: 3 }]), ","), { result: "a,b\n1,\n3,2", rowCount: 2 });
});

test("jsonToCsv keeps the textual order of integer and escaped keys across records", () => {
  const input = String.raw`[{"10":"ten","text":"} , \"","\u0032":"two","nested":{"7":8}},{"2":"dos","1":"one"}]`;
  assert.deepEqual(toCsv(input, ","), {
    result: '10,text,2,nested,1\nten,"} , """,two,"{""7"":8}",\n,,dos,,one',
    rowCount: 2,
  });
});


test("jsonToCsv does not read an inherited property for a missing key", () => {
  assert.deepEqual(toCsv(json([{ toString: "a" }, { x: 1 }]), ","), { result: "toString,x\na,\n,1", rowCount: 2 });
  assert.deepEqual(toCsv('[{"__proto__":"p"},{"x":1}]', ","), { result: "__proto__,x\np,\n,1", rowCount: 2 });
  assert.deepEqual(toCsv(json([{ constructor: "c" }, { x: 1 }]), ","), { result: "constructor,x\nc,\n,1", rowCount: 2 });
});

test("jsonToCsv quotes a delimiter, a quote and a line break", () => {
  assert.deepEqual(toCsv(json([["a;b", 'say "hi"', "x\ny"]]), ";"), { result: '"a;b";"say ""hi""";"x\ny"', rowCount: 1 });
});

test("jsonToCsv writes null, an object and an array as cells", () => {
  assert.deepEqual(toCsv(json([{ a: null, b: { c: 1 }, d: [1, 2] }]), ";"), {
    result: 'a;b;d\n;"{""c"":1}";[1,2]',
    rowCount: 1,
  });
});

test("jsonToCsv quotes an empty record of one cell so it survives a round trip", () => {
  const csv = toCsv(json([[""], ["a"], [""]]), ",");
  assert.deepEqual(csv, { result: '""\na\n""', rowCount: 3 });
  assert.deepEqual(toJson(csv.result, ",", false), { result: json([[""], ["a"], [""]]), rowCount: 3 });
});

test("jsonToCsv quotes an empty value in a one-column object list so it survives a round trip", () => {
  const csv = toCsv(json([{ a: "x" }, { a: "" }, { a: null }]), ",");
  assert.deepEqual(csv, { result: 'a\nx\n""\n""', rowCount: 3 });
  assert.deepEqual(toJson(csv.result, ",", true), { result: json([{ a: "x" }, { a: "" }, { a: "" }]), rowCount: 3 });
});

test("jsonToCsv leaves an empty cell in a row of several cells unquoted", () => {
  assert.deepEqual(toCsv(json([["a", ""], ["", "b"]]), ","), { result: "a,\n,b", rowCount: 2 });
});

test("jsonToCsv returns an empty result for an empty array", () => {
  assert.deepEqual(toCsv("[]", ","), { result: "", rowCount: 0 });
});

test("jsonToCsv rejects a record with no columns instead of dropping it", () => {
  for (const input of ["[[]]", '[[],["a"]]', '[["a"],[]]', "[{}]", "[{},{}]"]) {
    assert.equal(errorCodeOf(() => toCsv(input, ",")), "JSON_EMPTY_RECORD", input);
  }
});

test("jsonToCsv keeps an empty object when another object supplies the columns", () => {
  const csv = toCsv('[{},{"a":1}]', ",");
  assert.deepEqual(csv, { result: 'a\n""\n1', rowCount: 2 });
  assert.deepEqual(toJson(csv.result, ",", true), { result: json([{ a: "" }, { a: "1" }]), rowCount: 2 });
});

test("jsonToCsv quotes a cell that starts with a BOM so it survives a round trip", () => {
  const array = toCsv(json([[`${bom}value`, "x"]]), ",");
  assert.deepEqual(array, { result: `"${bom}value",x`, rowCount: 1 });
  assert.deepEqual(toJson(array.result, ",", false), { result: json([[`${bom}value`, "x"]]), rowCount: 1 });

  const keyed = toCsv(json([{ [`${bom}key`]: 1 }]), ",");
  assert.deepEqual(keyed, { result: `"${bom}key"\n1`, rowCount: 1 });
  assert.deepEqual(toJson(keyed.result, ",", true), { result: json([{ [`${bom}key`]: "1" }]), rowCount: 1 });

  const only = toCsv(json([[bom]]), ",");
  assert.deepEqual(toJson(only.result, ",", false), { result: json([[bom]]), rowCount: 1 });
});

test("jsonToCsv leaves a BOM inside a cell unquoted", () => {
  assert.deepEqual(toCsv(json([[`a${bom}b`]]), ","), { result: `a${bom}b`, rowCount: 1 });
});

test("jsonToCsv rejects bad input", () => {
  assert.equal(errorCodeOf(() => toCsv("{", ",")), "JSON_INVALID");
  assert.equal(errorCodeOf(() => toCsv('{"a":1}', ",")), "JSON_NOT_ARRAY");
  assert.equal(errorCodeOf(() => toCsv('[{"a":1},[1]]', ",")), "JSON_MIXED_ITEMS");
  assert.equal(errorCodeOf(() => toCsv("[1,2]", ",")), "JSON_MIXED_ITEMS");
});

test("parseCsv drops a leading BOM", () => {
  assert.deepEqual(parseCsv("﻿a,b", ","), [["a", "b"]]);
});

test("rows holds the parsed records next to the JSON string", () => {
  const out = toJsonWithRows("a,b\n1,x", ",", true);
  assert.deepEqual(out.rows, [{ a: "1", b: "x" }]);
  assert.equal(out.result, json(out.rows));
  assert.deepEqual(toJsonWithRows("a,b\n1,x", ",", false).rows, [["a", "b"], ["1", "x"]]);
  assert.deepEqual(toJsonWithRows("a\n", ",", true).rows, []);
});

test("typed values are off by default and every cell stays a string", () => {
  assert.deepEqual(toJsonWithRows("a,b\n-5,true", ",", true).rows, [{ a: "-5", b: "true" }]);
});

test("typed values keep -5 as the number -5", () => {
  assert.deepEqual(toJsonWithRows("n\n-5\n5\n-0.5\n0\n10.25", ",", true, true).rows, [
    { n: -5 },
    { n: 5 },
    { n: -0.5 },
    { n: 0 },
    { n: 10.25 },
  ]);
  assert.equal(toJsonWithRows("n\n-5", ",", true, true).result, '[{"n":-5}]');
});

test("typed values read only the exact words true and false as booleans", () => {
  assert.deepEqual(toJsonWithRows("a,b,c,d\ntrue,false,TRUE,False", ",", true, true).rows, [
    { a: true, b: false, c: "TRUE", d: "False" },
  ]);
});

test("typed values keep empty cells as empty strings, not null or zero", () => {
  assert.deepEqual(toJsonWithRows("a,b\n,x", ",", true, true).rows, [{ a: "", b: "x" }]);
  assert.deepEqual(toJsonWithRows("a,b\n1", ",", true, true).rows, [{ a: 1, b: "" }]);
});

test("typed values leave text that does not round-trip as a string", () => {
  const cells = ["007", "1.50", "1e5", "+5", " 5", "5 ", "0x10", "-0", ".5", "5.", "1,5", "NaN", "Infinity", "-", "12345678901234567890"];
  const row = cells.map((c) => (c.includes(",") ? `"${c}"` : c)).join(",");
  const header = cells.map((_, i) => `c${i}`).join(",");
  const out = toJsonWithRows(`${header}\n${row}`, ",", true, true);
  assert.deepEqual(out.rows, [Object.fromEntries(cells.map((c, i) => [`c${i}`, c]))]);
});

test("typed values keep a whole number as text when a number cannot hold its exact value", () => {
  const cells = ["1000000000000000100", "-1000000000000000100", "9007199254740993"];
  const out = toJsonWithRows(`a,b,c\n${cells.join(",")}`, ",", true, true);
  assert.deepEqual(out.rows, [{ a: cells[0], b: cells[1], c: cells[2] }]);
  assert.deepEqual(toJsonWithRows("a,b\n9007199254740991,1000000000000000000", ",", true, true).rows, [
    { a: 9007199254740991, b: 1000000000000000000 },
  ]);
});

test("typed values also apply to rows without a header", () => {
  assert.deepEqual(toJsonWithRows("a,1\ntrue,-5", ",", false, true).rows, [["a", 1], [true, -5]]);
});

test("the handler returns rows and honours typedValues", () => {
  const run = (typedValues?: boolean) =>
    csvJsonConvert.handler({ direction: "csvToJson", text: "n\n-5", typedValues } as never, {} as never);
  assert.deepEqual(run(), { direction: "csvToJson", result: '[{"n":"-5"}]', rowCount: 1, rows: [{ n: "-5" }] });
  assert.deepEqual(run(true), { direction: "csvToJson", result: '[{"n":-5}]', rowCount: 1, rows: [{ n: -5 }] });
});

test("jsonToCsv leaves formula-looking text alone when escapeFormulas is off", () => {
  assert.equal(toCsv(json([{ f: "=SUM(A1)" }]), ",", false).result, "f\n=SUM(A1)");
});

test("jsonToCsv escapes formulas by default", () => {
  assert.equal(toCsv(json([{ f: '=HYPERLINK("https://attacker.example","click")' }]), ",").result, 'f\n"\'=HYPERLINK(""https://attacker.example"",""click"")"');
  assert.equal(toCsv(json([{ "=x": "v" }]), ",").result, "'=x\nv");
  assert.equal(toCsv(json([{ a: "\t=1+1" }]), ",").result, "a\n'\t=1+1");
  assert.equal(toCsv(json([{ a: "-1+2", b: "-5" }]), ",").result, "a,b\n'-1+2,-5");
});

test("jsonToCsv refuses sparse records whose output passes the cell cap, before building any row", () => {
  const records = Array.from({ length: 10_000 }, (_, i) => ({ [`k${i}`]: 1 }));
  const begin = performance.now();
  assert.throws(() => toCsv(json(records), ","), (error: { errorCode?: string; message?: string }) => {
    assert.equal(error.errorCode, "OUTPUT_TOO_LARGE");
    assert.match(error.message ?? "", /10000 columns and 10000 rows, more than 1000000 cells/);
    return true;
  });
  assert.ok(performance.now() - begin < 2_000);
});

test("jsonToCsv accepts output at the cell cap", () => {
  const records = Array.from({ length: 1_000 }, (_, i) => ({ [`k${i}`]: 1 }));
  assert.equal(toCsv(json(records), ",").rowCount, 1_000);
});

test("csvToJson refuses a wide header over many short rows", () => {
  const header = Array.from({ length: 2_000 }, (_, i) => `c${i}`).join(",");
  const text = `${header}\n${"x\n".repeat(1_000)}`;
  assert.throws(() => toJson(text, ",", true), { errorCode: "OUTPUT_TOO_LARGE" });
  assert.equal(toJson(`${header}\n${"x\n".repeat(500)}`, ",", true).rowCount, 500);
});

test("the handler refuses text over the limit in both directions without echoing it", () => {
  const text = "<secret>".repeat(625_001);
  for (const direction of ["csvToJson", "jsonToCsv"] as const) {
    assert.throws(
      () => csvJsonConvert.handler({ direction, text } as never, {} as never),
      (error: { errorCode?: string; message?: string }) => {
        assert.equal(error.errorCode, "INPUT_TOO_LARGE");
        assert.equal(error.message, "The text has 5000008 characters. The limit is 5000000.");
        return true;
      },
    );
  }
});

test("escapeFormulas prefixes a cell that starts with =, + or @", () => {
  const rows = json([{ a: "=SUM(A1)", b: "+1+1", c: "@cmd", d: "ok" }]);
  assert.equal(toCsv(rows, ",", true).result, "a,b,c,d\n'=SUM(A1),'+1+1,'@cmd,ok");
});

test("escapeFormulas prefixes a - that is not part of a number", () => {
  const rows = json([{ a: "-1+2", b: "-cmd", c: "-", d: "--5", e: "-5e", f: "- 5" }]);
  assert.equal(toCsv(rows, ",", true).result, "a,b,c,d,e,f\n'-1+2,'-cmd,'-,'--5,'-5e,'- 5");
});

test("escapeFormulas prefixes a cell that starts with a tab, carriage return or line feed", () => {
  const rows = json([{ a: "\t=1+1", b: "\r=1+1", c: "\n=1+1", d: "x\t=1" }]);
  assert.equal(toCsv(rows, ",", true).result, "a,b,c,d\n'\t=1+1,\"'\r=1+1\",\"'\n=1+1\",x\t=1");
  assert.equal(toCsv(json([["\t=1"]]), "\t", true).result, '"\'\t=1"');
});

test("escapeFormulas guards a header key that starts with a tab, carriage return or line feed", () => {
  assert.equal(toCsv(json([{ "\t=k": "v" }]), ",", true).result, "'\t=k\nv");
  assert.equal(toCsv(json([{ "\r=k": "v" }]), ",", true).result, "\"'\r=k\"\nv");
});

test("escapeFormulas keeps -5 and -0.5 as they are", () => {
  assert.equal(toCsv(json([{ a: -5, b: "-5", c: "-0.5", d: -0.5 }]), ",", true).result, "a,b,c,d\n-5,-5,-0.5,-0.5");
  assert.equal(toCsv(json([["-5", "=1"]]), ",", true).result, "-5,'=1");
});

test("escapeFormulas also guards header keys and keeps CSV quoting", () => {
  assert.equal(toCsv(json([{ "=k": "=a,b" }]), ",", true).result, "'=k\n\"'=a,b\"");
});

test("the handler passes escapeFormulas to jsonToCsv", () => {
  const run = (escapeFormulas?: boolean) =>
    csvJsonConvert.handler({ direction: "jsonToCsv", text: json([["=1"]]), escapeFormulas } as never, {} as never);
  assert.deepEqual(run(), { direction: "jsonToCsv", result: "'=1", rowCount: 1 });
  assert.deepEqual(run(true), { direction: "jsonToCsv", result: "'=1", rowCount: 1 });
  assert.deepEqual(run(false), { direction: "jsonToCsv", result: "=1", rowCount: 1 });
});
