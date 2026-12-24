import assert from "node:assert/strict";
import { test } from "node:test";
import chartImage, {
  axisLabels,
  type ChartInput,
  formatNumber,
  MAX_DATA_CHARS,
  MAX_ROWS,
  MAX_SVG_BYTES,
  niceTicks,
  readTable,
  renderChart,
  SERIES_COLORS,
  textWidth,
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
    const tag = /^<(\/?)([a-z]+)((?:\s+[a-zA-Z0-9-]+="[^"<]*")*)\s*(\/?)>/.exec(rest);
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

test("the value of a bar that reaches the bottom is not printed over the row name", () => {
  const svg = draw({ rows: [{ month: "Jan", sales: 10 }, { month: "Feb", sales: -10 }], width: 400, height: 240 });
  const placed = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((found) => ({ x: Number(found[1]), y: Number(found[2]), body: found[3] as string }));
  const feb = placed.find((item) => item.body === "Feb");
  assert.ok(feb);
  assert.ok(placed.some((item) => item.body === "10" && item.y < feb.y - 20));
  for (const item of placed) {
    if (item !== feb && Math.abs(item.x - feb.x) < 20) assert.ok(Math.abs(item.y - feb.y) >= 12, `"${item.body}" overlaps Feb`);
  }
  // With room below the bar, the value is still printed under it.
  const roomy = draw({ rows: [{ month: "a", sales: 10 }, { month: "b", sales: -4 }, { month: "c", sales: -10 }] });
  const times = (svg: string, label: string): number => textsOf(svg).filter((item) => item === label).length;
  assert.equal(times(roomy, "-4"), 1);
  // -10 is on the axis once. A second one would be the value under the bar.
  assert.equal(times(roomy, "-10"), 1);
  assert.equal(times(svg, "-10"), 1);
  assert.equal(times(roomy, "10"), 2);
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

test("a pie chart with one slice that is almost everything still draws it", () => {
  for (const [width, height] of [[300, 240], [800, 450], [2000, 2000]] as const) {
    for (const values of [[99999, 1], [1, 99999], [1e9, 1, 1], [1, 1e12, 1], [999999, 1]]) {
      const svg = draw({ type: "pie", rows: values.map((sales, index) => ({ month: `m${index}`, sales })), width, height });
      assertWellFormed(svg);
      const big = values.indexOf(Math.max(...values));
      const filled = [...svg.matchAll(/<(circle|path) [^>]*fill="(#[0-9a-f]{6})" stroke/g)].map((found) => found[2]);
      assert.ok(filled.includes(SERIES_COLORS[big] as string), `no slice for the large value at ${width}x${height}, ${values.join(",")}`);
      for (const arc of svg.matchAll(/L([\d.]+,[\d.]+)A[\d.]+,[\d.]+ 0 [01] 1 ([\d.]+,[\d.]+)Z/g)) {
        assert.notEqual(arc[1], arc[2], "an arc starts and ends at the same point");
      }
    }
  }
  const even = draw({ type: "pie", rows: [{ month: "a", sales: 1 }, { month: "b", sales: 1 }] });
  assert.equal(count(even, /<path d="M[^"]*A/g), 2);
});

test("a pie chart keeps the seven largest rows and adds up the rest in one slice", () => {
  const data = [5, 40, 1, 30, 2, 20, 3, 10, 4, 6].map((sales, index) => ({ month: `r${index}`, sales }));
  const svg = draw({ type: "pie", rows: data });
  const labels = textsOf(svg).filter((_, index) => index % 2 === 0);
  assert.deepEqual(labels, ["r0", "r1", "r3", "r5", "r7", "r8", "r9", "Other (3 rows)"]);
  assert.match(svg, /<title>Other \(3 rows\): 6 \(5%\)<\/title>/);
  assert.equal(count(svg, /<path d="M[^"]*A/g), 8);
  for (const color of SERIES_COLORS) assert.ok(svg.includes(`fill="${color}"`));
});

test("the leftover slice of a pie never takes the label of a row", () => {
  const legend = (labels: string[]): string[] => {
    const data = labels.map((month, index) => ({ month, sales: index === 0 ? 100 : index === 8 ? 1 : 10 }));
    return textsOf(draw({ type: "pie", rows: data })).filter((_, index) => index % 2 === 0);
  };
  assert.deepEqual(legend(["Other", "A", "B", "C", "D", "E", "F", "G", "H"]), ["Other", "A", "B", "C", "D", "E", "F", "Other (2 rows)"]);
  assert.equal(legend(["Other (2 rows)", "A", "B", "C", "D", "E", "F", "G", "H"]).at(-1), "Other (2 rows) 2");
  assert.equal(legend(["A", "B", "C", "D", "E", "F", "G", "Other (2 rows)", "Other (2 rows) 2"]).at(-1), "Other (2 rows) 3");
});

test("legend names that are cut to fit never print the same text", () => {
  const keys = ["revenue_2023_actual", "revenue_2023_budget", "revenue_2024_actual", "revenue_2024_budget"];
  const row = Object.fromEntries([["month", "Jan"], ...keys.map((key, index) => [key, index + 1])]);
  const bars = textsOf(draw({ rows: [row], valueKeys: keys.join(","), title: "T", width: 300, height: 240 })).slice(1, 5);
  assert.deepEqual(bars, ["…e_2023_actual", "…e_2023_budget", "…e_2024_actual", "…e_2024_budget"]);
  const products = "ABCDEFGH".split("").map((letter, index) => ({ month: `Product ${letter}`, sales: index + 1 }));
  const slices = textsOf(draw({ type: "pie", rows: products, width: 300, height: 240 })).filter((_, index) => index % 2 === 0);
  assert.deepEqual(slices, "ABCDEFGH".split("").map((letter) => `Pr…t ${letter}`));
  // Names that fit, or that differ at the start, are cut at the end as before.
  assert.deepEqual(textsOf(draw({ type: "pie", rows: [{ month: `North ${"x".repeat(60)}`, sales: 1 }, { month: `South ${"x".repeat(60)}`, sales: 2 }], width: 300 })).filter((_, index) => index % 2 === 0).map((label) => label.slice(0, 5)), ["North", "South"]);
  // The same name twice is not a clash, and names that differ only in the middle cannot be told apart.
  assert.ok(draw({ type: "pie", rows: [{ month: "x".repeat(80), sales: 1 }, { month: "x".repeat(80), sales: 2 }], width: 300 }));
  const middle = [{ month: "Sales in the north region 2023", sales: 1 }, { month: "Sales in the south region 2023", sales: 2 }];
  assert.equal(codeOf(() => draw({ type: "pie", rows: middle, width: 300, height: 240 })), "CHART_LEGEND_NAMES_CLASH");
  assert.ok(draw({ type: "pie", rows: middle, width: 600 }));
  // Long keys that differ only in the middle get the whole width of a wide image, not 220 pixels.
  const long = ["north", "south"].map((region) => `revenue_as_reported_in_the_board_pack_for_the_${region}_region_in_the_fiscal_year_2023_after_all_adjustments`);
  const wideRow = Object.fromEntries([["month", "Jan"], ...long.map((key, index) => [key, index + 1])]);
  assert.deepEqual(textsOf(draw({ rows: [wideRow], valueKeys: long.join(","), width: 2000 })).slice(0, 2), long);
  assert.equal(codeOf(() => draw({ rows: [wideRow], valueKeys: long.join(","), width: 300, height: 240 })), "CHART_LEGEND_NAMES_CLASH");
});

test("a value is printed above its bar only when every value fits in its row", () => {
  const valuesOf = (svg: string): string[] => textsOf(svg).filter((label) => /^[\d.,-]+[KMBT]?$/.test(label));
  const wide = [0, 1, 2, 3].map((n) => ({ month: `m${n}`, sales: 1234.56789 + n }));
  // At 300 pixels the four values are wider than their rows, so none is printed. The tooltips stay.
  const narrow = draw({ rows: wide, width: 300, height: 240 });
  assert.ok(!valuesOf(narrow).some((label) => label.startsWith("1,234.5") || label.startsWith("1234.5")), valuesOf(narrow).join(" "));
  assert.equal(count(narrow, /<title>m\d: 1,?23\d\.56789<\/title>/g), 4);
  const roomy = draw({ rows: wide, width: 800 });
  const printed = [...roomy.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="middle">(1,23\d\.\d+)<\/text>/g)].map((found) => ({ x: Number(found[1]), half: textWidth(found[2] as string, 12) / 2 }));
  assert.equal(printed.length, 4);
  for (let i = 1; i < printed.length; i += 1) {
    assert.ok((printed[i - 1] as { x: number; half: number }).x + (printed[i - 1] as { half: number }).half <= (printed[i] as { x: number }).x - (printed[i] as { half: number }).half);
  }
});

test("a bar chart leaves out a row with no value, and a line chart keeps its gap", () => {
  const sparse = Array.from({ length: 300 }, (_, i) => ({ month: `row ${i}`, sales: i === 150 ? 5 : null }));
  // 300 rows would need bars thinner than a pixel at this width. Only one row has a value.
  const bars = draw({ rows: sparse, width: 300 });
  assert.equal(count(bars, /<path d="M[^"]*Z"/g), 1);
  assert.ok(textsOf(bars).includes("row 150"));
  assert.equal(codeOf(() => draw({ rows: sparse.map((row, i) => ({ ...row, sales: i })), width: 300 })), "CHART_TOO_DENSE");
  // A row with a value for one key only stays, as a partial group.
  const partial = [{ month: "a", sales: 1, cost: 2 }, { month: "b" }, { month: "c", cost: 3 }];
  const grouped = draw({ rows: partial, valueKeys: "sales,cost" });
  assert.equal(count(grouped, /<path d="M[^"]*Z"/g), 3);
  assert.ok(!textsOf(grouped).includes("b") && textsOf(grouped).includes("c"));
  const line = draw({ type: "line", rows: partial, valueKeys: "sales,cost" });
  assert.ok(textsOf(line).includes("b"));
});

test("an axis label is printed when the rows that are sampled have none", () => {
  const data = [{ sales: 1 }, { month: "Customer satisfaction - North", sales: 2 }];
  for (const type of ["bar", "line"] as const) {
    const labels = textsOf(draw({ type, rows: data, width: 300, height: 240 })).filter((label) => /North|Customer/.test(label));
    assert.equal(labels.length, 1, type);
  }
  assert.ok(draw({ type: "line", rows: [{ sales: 1 }, { sales: 2 }], labelKey: "sales" }));
});

// The advance widths of Arial and Helvetica as a part of the font size, measured apart from the
// estimate that places the labels.
const ARIAL: Record<string, number> = { W: 0.944, M: 0.833, m: 0.833, O: 0.778, "@": 1.015, "%": 0.889, w: 0.722, "…": 1, " ": 0.278 };
const arialWidth = (label: string): number => 12 * [...label].reduce((sum, ch) => sum + (ARIAL[ch] ?? (/[0-9a-z]/.test(ch) ? 0.556 : /[A-Z]/.test(ch) ? 0.722 : 0.6)), 0);

test("labels made of wide letters do not overlap at their real width", () => {
  for (const letter of ["W", "M", "m", "O", "@", "%", "w"]) {
    for (const [width, rowCount] of [[320, 8], [300, 3], [800, 14], [517, 5]] as const) {
      const data = Array.from({ length: rowCount }, (_, i) => ({ month: `${letter.repeat(14)}${i}`, sales: i + 1 }));
      const svg = draw({ type: "line", rows: data, width, height: 240 });
      const placed = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="12" fill="#666666" text-anchor="middle">([^<]*)<\/text>/g)]
        .map((found) => ({ x: Number(found[1]), half: arialWidth(found[3] as string) / 2 }));
      assert.ok(placed.length >= 1);
      for (let i = 1; i < placed.length; i += 1) {
        const previous = placed[i - 1] as { x: number; half: number };
        const current = placed[i] as { x: number; half: number };
        assert.ok(previous.x + previous.half <= current.x - current.half, `${letter} ${rowCount} rows at ${width}: labels ${i - 1} and ${i} overlap`);
      }
    }
  }
});

test("labels in capitals of other alphabets do not overlap at their real width", () => {
  // Measured in Arial at size 12, apart from the estimate that places the labels.
  const measured: Record<string, number> = { "ШИРОКИЙ ФОРМАТ": 115, ΘΕΣΣΑΛΟΝΙΚΗ: 86, ÉÈÀÖÄÜ: 50 };
  for (const [label, real] of Object.entries(measured)) assert.ok(textWidth(label, 12) >= real, `${label} is ${textWidth(label, 12)}`);
  // No single capital there is wider than the font size, so 12 for each letter is an upper bound.
  const upper = (label: string): number => [...label].reduce((sum, ch) => sum + (ch === " " ? 3.4 : 12), 0);
  const names = ["СЕВЕРНЫЙ ФИЛИАЛ", "ЮЖНЫЙ ФИЛИАЛ", "ВОСТОЧНЫЙ ФИЛИАЛ", "ЗАПАДНЫЙ ФИЛИАЛ", "ШИРОКИЙ ФОРМАТ", "МОСКВА ЮГ"];
  for (const width of [800, 300, 1333]) {
    const svg = draw({ type: "line", rows: names.map((month, i) => ({ month, sales: i + 1 })), width });
    const placed = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="12" fill="#666666" text-anchor="middle">([^<]*)<\/text>/g)]
      .map((found) => ({ x: Number(found[1]), half: upper(found[3] as string) / 2 }));
    assert.ok(placed.length >= 1);
    for (let i = 1; i < placed.length; i += 1) {
      const previous = placed[i - 1] as { x: number; half: number };
      const current = placed[i] as { x: number; half: number };
      assert.ok(previous.x + previous.half <= current.x - current.half, `labels ${i - 1} and ${i} overlap at ${width}`);
    }
  }
});

test("two value keys that read the same in the legend are refused", () => {
  const data = [{ month: "Jan", "net sales": 5, "net  sales": 10, "net\tsales": 3 }];
  assert.equal(codeOf(() => draw({ rows: data, valueKeys: "net sales,net  sales" })), "CHART_LEGEND_NAMES_CLASH");
  assert.equal(codeOf(() => draw({ rows: data, valueKeys: "net sales,net\tsales" })), "CHART_LEGEND_NAMES_CLASH");
  assert.ok(draw({ rows: data, valueKeys: "net sales, net sales ,net sales" }));
});

test("axis labels that are cut to fit never print the same text", () => {
  const regions = ["North", "South", "East", "West", "Central"];
  const data = regions.map((region, index) => ({ month: `Customer satisfaction - ${region}`, sales: index + 1 }));
  for (const type of ["bar", "line"] as const) {
    const labels = textsOf(draw({ type, rows: data, width: 800 })).filter((label) => label.includes("…"));
    assert.equal(labels.length, 5, labels.join(" / "));
    for (const [index, label] of labels.entries()) assert.ok(label.endsWith(regions[index] as string), label);
  }
  // The same label on two rows is not a clash, and short labels are printed as they are.
  assert.equal(textsOf(draw({ rows: [{ month: "Jan", sales: 1 }, { month: "Jan", sales: 2 }] })).filter((label) => label === "Jan").length, 2);
  const middle = ["north", "south", "east", "west"].map((region, index) => ({ month: `Sales for the fiscal year 2023 in the ${region} region after all adjustments`, sales: index + 1 }));
  // Labels that no cut tells apart are printed less often, with the room that frees.
  const axisOf = (svg: string): string[] => textsOf(svg).filter((label) => label.startsWith("Sales for") || label.includes("region"));
  assert.equal(axisOf(draw({ rows: middle, width: 300 })).length, 1);
  assert.deepEqual(axisOf(draw({ rows: middle, width: 2000 })), middle.map((row) => row.month));
  const weeks = Array.from({ length: 52 }, (_, index) => ({ month: `Total revenue for week ${index + 1} after all adjustments`, sales: index + 1 }));
  const printed = textsOf(draw({ rows: weeks, width: 2000 })).filter((label) => label.endsWith("after all adjustments"));
  const weekNumbers = printed.map((label) => Number(/(\d+) after all adjustments$/.exec(label)?.[1]));
  assert.ok(weekNumbers.length >= 5 && weekNumbers.length < 52, `${weekNumbers.length} labels`);
  assert.equal(weekNumbers[0], 1);
  for (let i = 1; i < weekNumbers.length; i += 1) assert.ok((weekNumbers[i] as number) > (weekNumbers[i - 1] as number), weekNumbers.join(" "));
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

test("a label or title cut at its limit never ends in half an emoji", () => {
  const edge = `${"a".repeat(199)}😀 tail`;
  for (const type of ["bar", "line", "pie"] as const) {
    const output = renderChart({ type, data: JSON.stringify([{ month: edge, sales: 1 }, { month: "b", sales: 2 }]), labelKey: "month", valueKeys: "sales", title: edge, width: 2000 });
    assertWellFormed(output.svg);
    assert.doesNotMatch(output.svg, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    assert.ok(output.svg.includes("😀"));
  }
});

test("a number written as text may have a sign, a fraction and an exponent", () => {
  const read = (value: string): unknown => readTable(JSON.stringify([{ k: "a", v: value }]), "k", "v").rows[0]?.values[0];
  assert.deepEqual(["10", "-10", "+10", "1.5", ".5", "5.", "1e3", "1.5E-3", "  7  "].map(read), [10, -10, 10, 1.5, 0.5, 5, 1000, 0.0015, 7]);
});

test("a label key that no row has is refused", () => {
  const data = JSON.stringify(rows);
  assert.equal(codeOf(() => readTable(data, "Month", "sales")), "CHART_LABEL_KEY_NOT_FOUND");
  assert.equal(codeOf(() => readTable(data, "toString", "sales")), "CHART_LABEL_KEY_NOT_FOUND");
  for (const type of ["bar", "line", "pie"] as const) {
    assert.equal(codeOf(() => draw({ type, labelKey: "Month" })), "CHART_LABEL_KEY_NOT_FOUND");
  }
  // One row with the key is enough, and the others get an empty name.
  assert.deepEqual(readTable('[{"m":"a","v":1},{"v":2}]', "m", "v").rows.map((row) => row.label), ["a", ""]);
});

test("input of the wrong type is refused with an error code", () => {
  const base = { type: "bar", data: JSON.stringify(rows), labelKey: "month", valueKeys: "sales" };
  for (const type of ["Pie", "donut", "", undefined, 5]) {
    assert.equal(codeOf(() => renderChart({ ...base, type } as never)), "CHART_BAD_TYPE", String(type));
  }
  assert.equal(codeOf(() => renderChart({ ...base, type: "Pie", valueKeys: "sales,cost" } as never)), "CHART_BAD_TYPE");
  for (const bad of [{ data: [1] }, { data: undefined }, { labelKey: 5 }, { valueKeys: undefined }, { valueKeys: ["sales"] }, { title: 7 }]) {
    assert.equal(codeOf(() => renderChart({ ...base, ...bad } as never)), "INVALID_INPUT", JSON.stringify(bad));
    assert.equal(codeOf(() => chartImage.handler({ ...base, ...bad } as never, {} as never)), "INVALID_INPUT");
  }
});

test("values that differ only in their decimals are told apart in tooltips and on bars", () => {
  const data = [{ month: "a", sales: 1.001 }, { month: "b", sales: 1.002 }];
  for (const type of ["bar", "line", "pie"] as const) {
    const svg = draw({ type, rows: data });
    assert.match(svg, /<title>a: 1\.001[< ]/);
    assert.match(svg, /<title>b: 1\.002[< ]/);
  }
  const bars = textsOf(draw({ rows: data }));
  assert.ok(bars.includes("1.001") && bars.includes("1.002"));
  const big = textsOf(draw({ rows: [{ month: "a", sales: 12345 }, { month: "b", sales: 12349 }] }));
  assert.ok(big.includes("12.345K") && big.includes("12.349K"));
});

test("a pie row with no value is left out, and a row with zero is kept", () => {
  const svg = draw({ type: "pie", rows: [{ month: "a", sales: 5 }, { month: "gone", sales: null }, { month: "none" }, { month: "z", sales: 0 }, { month: "b", sales: 5 }] });
  assert.deepEqual(textsOf(svg), ["a", "50%", "z", "0%", "b", "50%"]);
  assert.equal(count(svg, /<path d="M[^"]*A/g), 2);
});

test("a point with no neighbours stays visible in a long line", () => {
  const data = Array.from({ length: 60 }, (_, i) => ({ month: `d${i}`, sales: i === 10 || i === 59 || (i >= 20 && i <= 30) ? 5 + i : null }));
  const svg = draw({ type: "line", rows: data });
  assertWellFormed(svg);
  // Markers are off above 40 rows, so the two circles are the points that no line reaches.
  assert.equal(count(svg, /<circle /g), 2);
  assert.match(svg, /<title>d10: 15<\/title>/);
  assert.match(svg, /<title>d59: 64<\/title>/);
  const path = /<path d="([^"]*)" fill="none"/.exec(svg)?.[1] as string;
  assert.equal(count(path, /M/g), 3);
  assert.equal(count(path, /L/g), 10);
});

test("labels along the bottom never overlap, also the ones moved in from the edge", () => {
  const letters = "abcdefghijklmnopqrstuvwxyzabcdefghijklmn";
  // Labels that differ only in the middle are printed less often, down to a first and a last one.
  const middle = `${"a".repeat(60)}#${"a".repeat(60)}`;
  const cases: Array<[number, number, string]> = [
    [14, 800, letters], [14, 300, letters], [3, 300, letters], [40, 2000, letters], [200, 800, "2026-01-01"], [9, 800, "short"], [500, 2000, letters],
    [3, 800, middle], [2, 800, middle], [4, 800, middle], [3, 300, middle], [7, 2000, middle], [26, 800, middle],
  ];
  // A sweep of sizes, since the labels are placed by measuring them and not by a formula alone.
  for (const width of [300, 517, 800, 1333, 2000]) {
    for (const rowCount of [1, 2, 3, 5, 8, 13, 21]) cases.push([rowCount, width, letters], [rowCount, width, middle], [rowCount, width, "x"]);
  }
  for (const [rowCount, width, label] of cases) {
    for (const type of ["bar", "line"] as const) {
      if (type === "bar" && rowCount > 100) continue;
      const data = Array.from({ length: rowCount }, (_, i) => ({ month: label.includes("#") ? label.replace("#", String.fromCharCode(98 + i)) : `${label}${i}`, sales: 100 + i }));
      const svg = draw({ type, rows: data, width });
      const placed = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="12" fill="#666666" text-anchor="middle">([^<]*)<\/text>/g)]
        .map((found) => ({ x: Number(found[1]), width: textWidth(found[3] as string, 12) }));
      assert.ok(placed.length >= 1, `${type} ${rowCount} rows at ${width}`);
      for (let i = 1; i < placed.length; i += 1) {
        const previous = placed[i - 1] as { x: number; width: number };
        const current = placed[i] as { x: number; width: number };
        assert.ok(previous.x + previous.width / 2 <= current.x - current.width / 2 + 0.01, `${type} ${rowCount} rows at ${width}: labels ${i - 1} and ${i} overlap`);
      }
      const first = placed[0] as { x: number; width: number };
      const last = placed[placed.length - 1] as { x: number; width: number };
      assert.ok(first.x - first.width / 2 >= 0 && last.x + last.width / 2 <= width);
    }
  }
});

test("a long title keeps a readable start, and a label is cut at 200 characters", () => {
  const title = "Quarterly revenue by region and product line for the full fiscal year";
  const small = textsOf(draw({ title, width: 300, height: 240 }));
  const shown = small.find((label) => label.startsWith("Quarterly")) as string;
  assert.ok(shown.endsWith("…") && shown.length >= 15 && title.startsWith(shown.slice(0, -1).trimEnd()), shown);
  assert.ok(textsOf(draw({ title, width: 2000 })).includes(title));
  const long = "x".repeat(500);
  assert.equal(readTable(JSON.stringify([{ k: long, v: 1 }]), "k", "v").rows[0]?.label, "x".repeat(200));
  assert.match(draw({ type: "pie", rows: [{ month: long, sales: 1 }], width: 2000 }), new RegExp(`<title>x{200}: 1 `));
  const wide = textsOf(draw({ rows: [{ month: "A label that is fairly long", sales: 1 }], width: 2000 }));
  assert.ok(wide.includes("A label that is fairly long"));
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
  for (const bad of ['"abc"', "true", "[1]", '{"a":1}', '"1,5"', '" "', '"Infinity"', '"0x"', '"0x10"', '"0b11"', '"0o17"', '"1_000"', '"1e"', '"--1"', '"NaN"']) {
    assert.equal(codeOf(() => readTable(`[{"k":"a","v":${bad}}]`, "k", "v")), "CHART_VALUE_NOT_NUMBER", bad);
  }
  // A number too large for a double is out of range, as text and as a JSON number. It is a number.
  for (const bad of ["1e16", "-1e16", "1e-10", '"1e300"', '"1e999"', '"-1e999"', "1e999", "-1e999"]) {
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

test("the largest line chart stays well formed and finite", () => {
  const data = Array.from({ length: MAX_ROWS }, (_, i) => Object.fromEntries([["month", `row ${i}`], ...Array.from({ length: 8 }, (_, s) => [`s${s}`, (i - 250) * (s + 1)])]));
  const keys = Array.from({ length: 8 }, (_, s) => `s${s}`).join(",");
  for (const width of [300, 2000]) {
    const svg = draw({ type: "line", rows: data, valueKeys: keys, width });
    assertWellFormed(svg);
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
    assert.ok(Buffer.byteLength(svg, "utf8") < 100_000, `${Buffer.byteLength(svg, "utf8")} bytes`);
  }
});

test("a chart over the size limit fails and names the limit", () => {
  const wide = (count: number, letter: string) => Array.from({ length: count }, (_, i) => ({ month: `${i}`.padEnd(200, letter), a: i + 1, b: i + 2, c: i + 3 }));
  const bytes = (input: Parameters<typeof draw>[0]): number => Buffer.byteLength(draw(input), "utf8");
  const big = { rows: wide(MAX_ROWS, "x"), valueKeys: "a,b,c", width: 2000 };
  assert.equal(codeOf(() => draw(big)), "CHART_TOO_LARGE");
  assert.throws(() => draw(big), new RegExp(`The limit is ${MAX_SVG_BYTES}\\.`));
  const under = bytes({ rows: wide(MAX_ROWS, "x"), valueKeys: "a", width: 2000 });
  assert.ok(under > 150_000 && under <= MAX_SVG_BYTES, `${under} bytes`);
  // The limit counts bytes, so the same chart with three-byte letters is refused.
  assert.ok(bytes({ rows: wide(MAX_ROWS, "x"), valueKeys: "a,b", width: 2000 }) <= MAX_SVG_BYTES);
  assert.equal(codeOf(() => draw({ rows: wide(MAX_ROWS, "中"), valueKeys: "a,b", width: 2000 })), "CHART_TOO_LARGE");
});

// The left and right edge of every bar, grouped by row, read from the bar paths.
function barGroups(svg: string, seriesCount: number): Array<{ left: number; right: number }> {
  const bars = [...svg.matchAll(/<path d="M([\d.]+),[\d.]+V[^"]*H[\d.]+Q([\d.]+),/g)].map((found) => [Number(found[1]), Number(found[2])]);
  const groups: Array<{ left: number; right: number }> = [];
  for (let i = 0; i < bars.length; i += seriesCount) {
    const group = bars.slice(i, i + seriesCount);
    groups.push({ left: Math.min(...group.map((bar) => bar[0] as number)), right: Math.max(...group.map((bar) => bar[1] as number)) });
  }
  return groups;
}

test("bar groups never overlap, and a chart too dense for its width is refused", () => {
  const rowsOf = (count: number, seriesCount: number): object[] =>
    Array.from({ length: count }, (_, i) => Object.fromEntries([["month", `r${i}`], ...Array.from({ length: seriesCount }, (_, s) => [`s${s}`, i + s + 1])]));
  const keysOf = (seriesCount: number): string => Array.from({ length: seriesCount }, (_, s) => `s${s}`).join(",");
  const fits: Array<[number, number, number]> = [[500, 1, 2000], [500, 1, 800], [150, 1, 300], [60, 8, 800], [180, 8, 2000], [12, 8, 300], [3, 2, 300]];
  for (const [count, seriesCount, width] of fits) {
    const svg = draw({ rows: rowsOf(count, seriesCount), valueKeys: keysOf(seriesCount), width });
    assertWellFormed(svg);
    const groups = barGroups(svg, seriesCount);
    assert.equal(groups.length, count, `${count}x${seriesCount} at ${width}`);
    for (let i = 1; i < groups.length; i += 1) {
      assert.ok((groups[i]?.left as number) >= (groups[i - 1]?.right as number), `groups ${i - 1} and ${i} overlap at ${count}x${seriesCount}, ${width}px`);
    }
    assert.ok((groups[0]?.left as number) >= 24 && (groups[groups.length - 1]?.right as number) <= width - 24);
    for (const group of groups) assert.ok(group.right - group.left >= seriesCount, "a bar is thinner than one pixel");
  }
  const dense: Array<[number, number, number]> = [[500, 8, 300], [500, 8, 2000], [500, 2, 800], [300, 1, 300], [80, 8, 800]];
  for (const [count, seriesCount, width] of dense) {
    assert.equal(codeOf(() => draw({ rows: rowsOf(count, seriesCount), valueKeys: keysOf(seriesCount), width })), "CHART_TOO_DENSE", `${count}x${seriesCount} at ${width}`);
    assertWellFormed(draw({ type: "line", rows: rowsOf(count, seriesCount), valueKeys: keysOf(seriesCount), width }));
  }
});

test("axis labels tell neighbouring ticks apart", () => {
  const axisOf = (values: number[], type: "bar" | "line" = "line"): string[] => {
    const svg = draw({ type, rows: values.map((sales, index) => ({ month: `m${index}`, sales })) });
    return [...svg.matchAll(/<text [^>]*text-anchor="end">([^<]*)<\/text>/g)].map((found) => found[1] as string);
  };
  assert.deepEqual(axisOf([10000, 10001]), ["10,000", "10,000.2", "10,000.4", "10,000.6", "10,000.8", "10,001"]);
  assert.deepEqual(axisOf([1.001, 1.002]), ["1.0005", "1.001", "1.0015", "1.002"]);
  assert.deepEqual(axisOf([12000, 30500], "bar"), ["0", "10K", "20K", "30K", "40K"]);
  assert.deepEqual(axisOf([1_200_000, 1_900_000]), ["1.2M", "1.4M", "1.6M", "1.8M", "2M"]);
  assert.deepEqual(axisOf([0, 2_500_000], "bar"), ["0", "0.5M", "1M", "1.5M", "2M", "2.5M"]);
  assert.deepEqual(axisOf([977, 1114]), ["950", "1,000", "1,050", "1,100", "1,150"]);
  const cases = [[10000, 10001], [1.001, 1.002], [1e15, 1e15 - 1000], [1e-9, 2e-9], [999999.5, 1000000.5], [-0.0003, 0.0004], [123456789, 123456790], [5, 5]];
  for (const values of cases) {
    for (const type of ["bar", "line"] as const) {
      const labels = axisOf(values, type);
      assert.equal(new Set(labels).size, labels.length, `${type} ${values.join(",")}: ${labels.join(" | ")}`);
    }
  }
  assert.deepEqual(axisLabels([0, 0.05, 0.1]), ["0", "0.05", "0.1"]);
});

test("a long legend is cut to fit above the plot at the smallest size", () => {
  const names = Array.from({ length: 8 }, (_, s) => `a rather long series name number ${s}`);
  const data = [1, 2, 3].map((n) => Object.fromEntries([["month", `m${n}`], ...names.map((name, s) => [name, n * (s + 1)])]));
  for (const [width, height, title] of [[300, 240, "A title"], [300, 240, ""], [800, 450, "A title"], [2000, 240, "A title"]] as const) {
    for (const type of ["bar", "line"] as const) {
      const svg = draw({ type, rows: data, valueKeys: names.join(","), width, height, title });
      assertWellFormed(svg);
      const swatches = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="10" height="10" rx="2"/g)].map((found) => ({ x: Number(found[1]), y: Number(found[2]) }));
      assert.equal(swatches.length, 8);
      const gridTop = Math.min(...[...svg.matchAll(/<line [^>]*y1="([\d.]+)"/g)].map((found) => Number(found[1])));
      const gridBottom = Math.max(...[...svg.matchAll(/<line [^>]*y1="([\d.]+)"/g)].map((found) => Number(found[1])));
      assert.ok(Math.max(...swatches.map((swatch) => swatch.y)) + 10 <= gridTop, `legend overlaps the plot at ${width}x${height}`);
      assert.ok(gridBottom - gridTop >= 55, `the plot is ${gridBottom - gridTop}px tall at ${width}x${height}`);
      assert.ok(Math.max(...swatches.map((swatch) => swatch.x)) < width - 24);
      const legendTexts = textsOf(svg).filter((label) => label.startsWith("a ") || label.startsWith("a…") || label === "…");
      for (const label of legendTexts) assert.ok(label.length <= 40);
    }
  }
  const wide = draw({ rows: data, valueKeys: names.slice(0, 3).join(","), width: 2000 });
  for (const name of names.slice(0, 3)) assert.ok(textsOf(wide).includes(name));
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
  assert.equal(formatNumber(1234.567), "1,234.567");
  assert.equal(formatNumber(1.001), "1.001");
  assert.equal(formatNumber(0.1 + 0.2), "0.3");
  assert.equal(formatNumber(12345, true), "12.345K");
  assert.equal(formatNumber(1.23456789e-7), "1.23456789e-7");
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

test("the handler returns the SVG and nothing else", async () => {
  const output = (await chartImage.handler(
    { type: "bar", data: JSON.stringify(rows), labelKey: "month", valueKeys: "sales", title: "Größe ✓" },
    {} as never,
  )) as { svg: string };
  assert.deepEqual(Object.keys(output), ["svg"]);
  assert.ok(output.svg.includes("Größe ✓"));
});
