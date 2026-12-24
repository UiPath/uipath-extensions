import assert from "node:assert/strict";
import { test } from "node:test";
import chartImage, {
  type ChartInput,
  formatNumber,
  MAX_DATA_CHARS,
  MAX_ROWS,
  niceTicks,
  readTable,
  renderChart,
  SERIES_COLORS,
} from "../functions/chart-image.ts";

const rows = [
  { month: "Jan", sales: 120, cost: 80 },
  { month: "Feb", sales: 150, cost: 95 },
  { month: "Mar", sales: 90, cost: 110 },
];

function draw(input: Partial<ChartInput> & { rows?: unknown }): string {
  const { rows: data = rows, ...rest } = input;
  return renderChart({ type: "bar", data: JSON.stringify(data), labelKey: "month", valueKeys: "sales", ...rest }).svg;
}

const count = (svg: string, pattern: RegExp): number => svg.match(pattern)?.length ?? 0;
const textsOf = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((found) => found[1] as string);

function codeOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return (error as { errorCode?: unknown }).errorCode;
  }
  return undefined;
}

// Every tag opens and closes in order, and no text holds a raw < or &.
function assertWellFormed(svg: string): void {
  const open: string[] = [];
  let rest = svg;
  while (rest !== "") {
    const tag = /^<(\/?)([a-z]+)((?: [a-zA-Z0-9-]+="[^"<]*")*)(\/?)>/.exec(rest);
    if (tag) {
      const [whole, closing, name, , selfClosing] = tag;
      if (closing) assert.equal(open.pop(), name, `</${name}> closes the wrong tag`);
      else if (!selfClosing) open.push(name as string);
      rest = rest.slice(whole.length);
    } else {
      const body = /^[^<]+/.exec(rest);
      assert.ok(body, `unexpected markup at: ${rest.slice(0, 60)}`);
      assert.doesNotMatch(body[0].replace(/&(amp|lt|gt|quot);/g, ""), /&/);
      rest = rest.slice(body[0].length);
    }
  }
  assert.deepEqual(open, []);
}

test("a bar chart draws one bar for each row and labels the axis", () => {
  const svg = draw({ title: "Sales by month" });
  assertWellFormed(svg);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="800" height="450" viewBox="0 0 800 450" role="img" aria-label="Sales by month"/);
  assert.equal(count(svg, /<path d="M[^"]*Z" fill="#257de0">/g), 3);
  const texts = textsOf(svg);
  for (const label of ["Sales by month", "Jan", "Feb", "Mar", "0", "50", "100", "150", "120", "90"]) {
    assert.ok(texts.includes(label), `missing ${label}`);
  }
  assert.match(svg, /<title>Feb: 150<\/title>/);
});

test("several value keys draw one color each and a legend", () => {
  const svg = draw({ valueKeys: "sales, cost" });
  assertWellFormed(svg);
  assert.equal(count(svg, /<path d="M[^"]*Z" fill="#257de0">/g), 3);
  assert.equal(count(svg, /<path d="M[^"]*Z" fill="#f47230">/g), 3);
  assert.equal(count(svg, /<rect [^>]*rx="2" fill="#(257de0|f47230)"\/>/g), 2);
  assert.ok(textsOf(svg).includes("sales") && textsOf(svg).includes("cost"));
  assert.match(svg, /<title>Mar · cost: 110<\/title>/);
  assert.equal(count(draw({}), /rx="2"/g), 0);
  assert.equal(draw({ valueKeys: "sales,sales, ,cost" }), svg);
});

test("a bar grows from zero, down for a negative value", () => {
  const svg = draw({ rows: [{ month: "a", sales: 10 }, { month: "b", sales: -10 }, { month: "c", sales: 0 }] });
  const bars = [...svg.matchAll(/<path d="M[\d.]+,([\d.]+)V([\d.]+)Q/g)].map((found) => [Number(found[1]), Number(found[2])]);
  assert.equal(bars.length, 2);
  const [up, down] = bars as [[number, number], [number, number]];
  assert.equal(up[0], down[0]);
  assert.ok(up[1] < up[0] && down[1] > down[0]);
  assert.ok(textsOf(svg).includes("-10") && textsOf(svg).includes("10"));
});

test("a line chart draws one path for each value key and breaks at a gap", () => {
  const data = [
    { month: "Jan", sales: 1, cost: 5 },
    { month: "Feb", sales: 2, cost: null },
    { month: "Mar", sales: 3, cost: 7 },
    { month: "Apr", sales: "4.5" },
  ];
  const svg = draw({ type: "line", rows: data, valueKeys: "sales,cost" });
  assertWellFormed(svg);
  const paths = [...svg.matchAll(/<path d="([^"]*)" fill="none" stroke="(#[0-9a-f]{6})" stroke-width="2"/g)];
  assert.deepEqual(paths.map((found) => found[2]), ["#257de0", "#f47230"]);
  assert.equal(count(paths[0]?.[1] as string, /M/g), 1);
  assert.equal(count(paths[0]?.[1] as string, /L/g), 3);
  assert.equal(count(paths[1]?.[1] as string, /M/g), 2);
  assert.equal(count(svg, /<circle [^>]*fill="#257de0"/g), 4);
  assert.equal(count(svg, /<circle [^>]*fill="#f47230"/g), 2);
  assert.match(svg, /<title>Apr · sales: 4\.5<\/title>/);
});

test("a long line chart drops the markers and thins the axis labels", () => {
  const data = Array.from({ length: 300 }, (_, i) => ({ month: `day ${i + 1}`, sales: 1000 + i }));
  const svg = draw({ type: "line", rows: data });
  assertWellFormed(svg);
  assert.equal(count(svg, /<circle/g), 0);
  const days = textsOf(svg).filter((label) => label.startsWith("day "));
  assert.ok(days.length > 3 && days.length < 20, `${days.length} labels`);
  assert.ok(textsOf(svg).includes("1,000") && !textsOf(svg).includes("0"));
});

test("a pie chart draws one slice for each row with its share", () => {
  const svg = draw({ type: "pie", rows: [{ month: "a", sales: 50 }, { month: "b", sales: 30 }, { month: "c", sales: 20 }, { month: "d", sales: 0 }] });
  assertWellFormed(svg);
  assert.equal(count(svg, /<path d="M[^"]*A[^"]*Z"/g), 3);
  assert.deepEqual(textsOf(svg), ["a", "50%", "b", "30%", "c", "20%", "d", "0%"]);
  assert.match(svg, /<title>b: 30 \(30%\)<\/title>/);
  const whole = draw({ type: "pie", rows: [{ month: "all", sales: 7 }] });
  assert.equal(count(whole, /<circle /g), 1);
  assert.deepEqual(textsOf(whole), ["all", "100%"]);
});

test("a pie chart keeps the seven largest rows and adds up the rest as Other", () => {
  const data = [5, 40, 1, 30, 2, 20, 3, 10, 4, 6].map((sales, index) => ({ month: `r${index}`, sales }));
  const svg = draw({ type: "pie", rows: data });
  const labels = textsOf(svg).filter((_, index) => index % 2 === 0);
  assert.deepEqual(labels, ["r0", "r1", "r3", "r5", "r7", "r8", "r9", "Other"]);
  assert.match(svg, /<title>Other: 6 \(5%\)<\/title>/);
  assert.equal(count(svg, /<path d="M[^"]*A/g), 8);
  for (const color of SERIES_COLORS) assert.ok(svg.includes(`fill="${color}"`));
});

test("a pie chart refuses what it cannot show", () => {
  assert.equal(codeOf(() => draw({ type: "pie", valueKeys: "sales,cost" })), "CHART_TOO_MANY_SERIES");
  assert.equal(codeOf(() => draw({ type: "pie", rows: [{ month: "a", sales: 5 }, { month: "b", sales: -1 }] })), "CHART_NEGATIVE_VALUE");
  assert.equal(codeOf(() => draw({ type: "pie", rows: [{ month: "a", sales: 0 }, { month: "b", sales: 0 }] })), "CHART_NO_TOTAL");
});

test("text from the data is escaped and cannot add markup", () => {
  const evil = '</text><script>alert(1)</script><text onload="x">&amp;';
  const data = [{ month: evil, sales: 1, [evil]: 2 }, { month: 'a" onmouseover="x', sales: 2, [evil]: 3 }];
  for (const type of ["bar", "line", "pie"] as const) {
    const svg = draw({ type, rows: data, title: evil });
    assertWellFormed(svg);
    assert.equal(count(svg, /<script|onload="|onmouseover="/g), 0);
    assert.match(svg, /&lt;script&gt;/);
  }
  const keyed = renderChart({ type: "bar", data: JSON.stringify(data), labelKey: evil, valueKeys: `sales,${evil}` }).svg;
  assertWellFormed(keyed);
  assert.equal(count(keyed, /<script/g), 0);
});

test("characters that XML does not allow are replaced", () => {
  const svg = draw({ rows: [{ month: "a\u0000b\u0007c\ud800d\uffff", sales: 1 }], title: "line1\nline2\ttab" });
  assertWellFormed(svg);
  assert.ok(textsOf(svg).includes("a\ufffdb\ufffdc\ufffdd\ufffd"));
  assert.ok(textsOf(svg).includes("line1 line2 tab"));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for control characters
  assert.doesNotMatch(svg, /[\u0000-\u001f\ud800-\udfff\uffff]/);
});

test("long labels and titles are cut to fit", () => {
  const long = "x".repeat(500);
  const svg = draw({ rows: [{ month: long, sales: 1 }, { month: "b", sales: 2 }], title: long, width: 300, height: 240 });
  assertWellFormed(svg);
  for (const label of textsOf(svg)) assert.ok(label.length < 60, label);
  assert.ok(textsOf(svg).some((label) => label.endsWith("…")));
});

test("a value can be a number or a number as text, and nothing else", () => {
  assert.deepEqual(readTable('[{"k":"a","v":"12.5"},{"k":"b","v":" 3 "},{"k":"c","v":""},{"k":"d","v":null},{"k":"e"}]', "k", "v").rows.map((row) => row.values[0]), [12.5, 3, null, null, null]);
  for (const bad of ['"abc"', "true", "[1]", '{"a":1}', '"1,5"', '" "', '"Infinity"', '"0x"']) {
    assert.equal(codeOf(() => readTable(`[{"k":"a","v":${bad}}]`, "k", "v")), "CHART_VALUE_NOT_NUMBER", bad);
  }
  for (const bad of ["1e16", "-1e16", "1e-10", '"1e300"']) {
    assert.equal(codeOf(() => readTable(`[{"k":"a","v":${bad}}]`, "k", "v")), "CHART_VALUE_OUT_OF_RANGE", bad);
  }
  assert.equal(codeOf(() => readTable('[{"k":{"x":1},"v":1}]', "k", "v")), "CHART_LABEL_NOT_TEXT");
  assert.deepEqual(readTable('[{"k":5,"v":1},{"k":true,"v":1},{"v":1}]', "k", "v").rows.map((row) => row.label), ["5", "true", ""]);
});

test("the data must be a list of objects within the limits", () => {
  assert.equal(codeOf(() => readTable("{", "k", "v")), "JSON_INVALID");
  assert.equal(codeOf(() => readTable("[]", "k", "v")), "CHART_NO_ROWS");
  assert.equal(codeOf(() => readTable('{"k":1}', "k", "v")), "CHART_NO_ROWS");
  assert.equal(codeOf(() => readTable("[1]", "k", "v")), "CHART_ROW_NOT_OBJECT");
  assert.equal(codeOf(() => readTable("[[1]]", "k", "v")), "CHART_ROW_NOT_OBJECT");
  assert.equal(codeOf(() => readTable('[{"k":"a","v":1}]', "k", " , ")), "CHART_NO_SERIES");
  assert.equal(codeOf(() => readTable('[{"k":"a","v":1}]', "k", "a,b,c,d,e,f,g,h,i")), "CHART_TOO_MANY_SERIES");
  assert.equal(codeOf(() => readTable('[{"k":"a","v":1}]', "k", "v,typo")), "CHART_KEY_NOT_FOUND");
  assert.equal(codeOf(() => readTable('[{"k":"a"}]', "k", "toString")), "CHART_KEY_NOT_FOUND");
  assert.equal(codeOf(() => readTable('[{"k":"a"}]', "k", "__proto__")), "CHART_KEY_NOT_FOUND");
  const many = (length: number): string => JSON.stringify(Array.from({ length }, (_, i) => ({ k: i, v: i })));
  assert.equal(readTable(many(MAX_ROWS), "k", "v").rows.length, MAX_ROWS);
  assert.equal(codeOf(() => readTable(many(MAX_ROWS + 1), "k", "v")), "CHART_TOO_MANY_ROWS");
  assert.equal(codeOf(() => readTable(`[{"k":"${"a".repeat(MAX_DATA_CHARS)}"}]`, "k", "v")), "INPUT_TOO_LARGE");
});

test("the size must be within the limits", () => {
  for (const size of [{ width: 299 }, { width: 2001 }, { height: 239 }, { height: 2001 }, { width: 400.5 }]) {
    assert.equal(codeOf(() => draw(size)), "CHART_BAD_SIZE");
  }
  assert.match(draw({ width: 300, height: 240 }), /width="300" height="240" viewBox="0 0 300 240"/);
  assert.match(draw({ width: 2000, height: 2000 }), /viewBox="0 0 2000 2000"/);
});

test("the largest chart stays well formed and finite", () => {
  const data = Array.from({ length: MAX_ROWS }, (_, i) => Object.fromEntries([["month", `row ${i}`], ...Array.from({ length: 8 }, (_, s) => [`s${s}`, (i - 250) * (s + 1)])]));
  const keys = Array.from({ length: 8 }, (_, s) => `s${s}`).join(",");
  for (const type of ["bar", "line"] as const) {
    for (const width of [300, 2000]) {
      const svg = draw({ type, rows: data, valueKeys: keys, width });
      assertWellFormed(svg);
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
      assert.ok(svg.length < 3_000_000, `${svg.length} characters`);
    }
  }
});

test("values at the edges of the range still give a finite axis", () => {
  const cases = [
    [1e15, 1e15],
    [1e15, 1e15 - 0.125],
    [-1e15, 1e15],
    [1e-9, 2e-9],
    [0, 0],
    [5, 5],
    [-3, -3],
    [0.1, 0.2, 0.3],
    [999999999999999, 1],
  ];
  for (const values of cases) {
    for (const type of ["bar", "line"] as const) {
      const svg = draw({ type, rows: values.map((sales, index) => ({ month: `m${index}`, sales })) });
      assertWellFormed(svg);
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/, `${type} ${values.join(",")}`);
    }
  }
});

test("niceTicks covers the range with round steps", () => {
  assert.deepEqual(niceTicks(0, 150), [0, 50, 100, 150]);
  assert.deepEqual(niceTicks(0, 97), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(niceTicks(-8000, 30500), [-10000, 0, 10000, 20000, 30000, 40000]);
  assert.deepEqual(niceTicks(0.1, 0.3), [0.1, 0.15, 0.2, 0.25, 0.3]);
  assert.deepEqual(niceTicks(0, 0), [0, 0.2]);
  assert.deepEqual(niceTicks(977, 1114), [950, 1000, 1050, 1100, 1150]);
});

test("formatNumber writes short labels", () => {
  assert.equal(formatNumber(1234.567), "1,234.57");
  assert.equal(formatNumber(0.000123), "0.000123");
  assert.equal(formatNumber(12000, true), "12K");
  assert.equal(formatNumber(-1500, true), "-1.5K");
  assert.equal(formatNumber(2_500_000, true), "2.5M");
  assert.equal(formatNumber(3e9, true), "3B");
  assert.equal(formatNumber(4e12, true), "4T");
  assert.equal(formatNumber(950, true), "950");
  assert.equal(formatNumber(1e15), "1e+15");
  assert.equal(formatNumber(0), "0");
});

test("the handler returns the SVG and the same image as a data URI", async () => {
  const output = (await chartImage.handler(
    { type: "bar", data: JSON.stringify(rows), labelKey: "month", valueKeys: "sales", title: "Größe ✓" },
    {} as never,
  )) as { svg: string; dataUri: string };
  assert.deepEqual(Object.keys(output), ["svg", "dataUri"]);
  const prefix = "data:image/svg+xml;base64,";
  assert.ok(output.dataUri.startsWith(prefix));
  assert.equal(Buffer.from(output.dataUri.slice(prefix.length), "base64").toString("utf8"), output.svg);
  assert.ok(output.svg.includes("Größe ✓"));
});
