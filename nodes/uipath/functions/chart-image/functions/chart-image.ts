import { Buffer } from "node:buffer";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_DATA_CHARS = 1_000_000;
export const MAX_ROWS = 500;
export const MAX_SERIES = 8;
export const MAX_SLICES = 8;
export const MAX_VALUE = 1e15;
export const MAX_SVG_BYTES = 500_000;
export const MIN_VALUE = 1e-9;
export const DEFAULT_WIDTH = 800;
export const DEFAULT_HEIGHT = 450;

// Eight hues in a fixed order, so that neighbours stay apart for color-blind readers.
export const SERIES_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const SURFACE = "#ffffff";
const TEXT = "#191919";
const TEXT_SOFT = "#666666";
const GRID = "#e6e6e6";
const AXIS = "#b3b3b3";
const FONT = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const PAD = 24;
// The legend may not push the plot below this height.
const MIN_PLOT_HEIGHT = 60;

export type ChartType = "bar" | "line" | "pie";
type Row = { label: string; values: Array<number | null> };
type Table = { rows: Row[]; series: string[] };

export interface ChartInput {
  type: ChartType;
  data: string;
  labelKey: string;
  valueKeys: string;
  title?: string;
  width?: number;
  height?: number;
}

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

const NOT_XML = /[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

function clean(text: string): string {
  return text.replace(NOT_XML, "\uFFFD").replace(/\s+/g, " ").trim();
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// A rough width of text, as a part of the font size, because nothing here can measure a font.
// It leans to the wide side of Arial and Helvetica, so that a label is not wider than its
// estimate: W is 0.94 there, M and m 0.83, the widest capitals of A to Z 0.78. Capitals of other
// alphabets reach 1, as the Cyrillic Ю does, and their small letters 0.8.
function charWidth(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code > 0x2e7f) return 1;
  if (/[W@]/.test(ch)) return 1.02;
  if (/[mM%]/.test(ch)) return 0.9;
  if (/[A-Zw]/.test(ch)) return 0.78;
  if (/[0-9]/.test(ch)) return 0.64;
  if (/\p{Lu}/u.test(ch)) return 1;
  // Greek, Cyrillic and the scripts after them.
  if (code >= 0x370 && /\p{L}/u.test(ch)) return 0.85;
  return /[iljt.,:;'|! ]/.test(ch) ? 0.3 : 0.56;
}

export function textWidth(text: string, size: number): number {
  let units = 0;
  for (const ch of text) units += charWidth(ch);
  return units * size;
}

function fit(text: string, size: number, maxWidth: number): string {
  if (textWidth(text, size) <= maxWidth) return text;
  let kept = "";
  let units = 1;
  for (const ch of text) {
    units += charWidth(ch);
    if (units * size > maxWidth && kept !== "") break;
    kept += ch;
  }
  return `${kept.trimEnd()}…`;
}

// Cuts a text that is too wide and keeps its end, or with bothEnds its start and its end:
// revenue_2023_actual becomes …2023_actual or reven…actual.
function fitEnd(text: string, size: number, maxWidth: number, bothEnds: boolean): string {
  if (textWidth(text, size) <= maxWidth) return text;
  const chars = Array.from(text);
  let head = 0;
  let tail = 0;
  let units = 1;
  while (head + tail < chars.length) {
    const fromEnd = !bothEnds || tail <= head;
    units += charWidth((fromEnd ? chars[chars.length - 1 - tail] : chars[head]) as string);
    if (units * size > maxWidth && head + tail > 0) break;
    if (fromEnd) tail += 1;
    else head += 1;
  }
  return `${chars.slice(0, head).join("").trimEnd()}…${chars.slice(chars.length - tail).join("").trimStart()}`;
}

// The names of a legend or the labels of an axis, cut to fit. Names often differ only near the end, so when two of them
// would print the same text, the cut moves to the middle and then to the start. When no cut
// tells them apart, there are no names to print, and the caller tries more room or fails.
function fitNames(names: string[], size: number, maxWidth: number): string[] | undefined {
  const count = new Set(names).size;
  const cuts = [
    (name: string) => fit(name, size, maxWidth),
    (name: string) => fitEnd(name, size, maxWidth, true),
    (name: string) => fitEnd(name, size, maxWidth, false),
  ];
  for (const cutName of cuts) {
    const labels = names.map(cutName);
    if (new Set(labels).size === count) return labels;
  }
  return undefined;
}

// The colors of a chart cannot be matched to names that read the same.
function namesClash(): never {
  return fail("Two names in the legend read the same once they are cut to fit. Use a wider image or shorter names.", "CHART_LEGEND_NAMES_CLASH");
}

const px = (value: number): string => String(Math.round(value * 100) / 100);

// The first characters of a text, counted so that an emoji is never cut in half.
function cut(text: string, limit: number): string {
  return text.length <= limit ? text : Array.from(text).slice(0, limit).join("");
}

function labelOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return fail("A label must be text, a number, true or false.", "CHART_LABEL_NOT_TEXT");
  return cut(clean(String(value)), 200);
}

// A number as people write it: digits, an optional fraction and an optional exponent. Number()
// alone would also read 0x10 as 16 and 0b11 as 3.
const DECIMAL_TEXT = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i;

function numberOf(value: unknown, row: number, key: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : typeof value === "string" && DECIMAL_TEXT.test(value) ? Number(value) : Number.NaN;
  // A number too large for a double, such as 1e999, is a number out of range. It is not text.
  if (Number.isNaN(number)) {
    fail(`Row ${row + 1} has a value for "${key.slice(0, 80)}" that is not a number.`, "CHART_VALUE_NOT_NUMBER");
  }
  const size = Math.abs(number);
  if (size > MAX_VALUE || (size !== 0 && size < MIN_VALUE)) {
    fail(`Row ${row + 1} has a value for "${key.slice(0, 80)}" that is too large or too small to draw.`, "CHART_VALUE_OUT_OF_RANGE");
  }
  return number;
}

// Counts characters as the maxLength of the schema does: an emoji is one, though it takes two
// UTF-16 units.
export function countCharacters(text: string): number {
  let count = text.length;
  for (let i = 0; i < text.length - 1; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        count -= 1;
        i += 1;
      }
    }
  }
  return count;
}

export function readTable(data: string, labelKey: string, valueKeys: string): Table {
  // A text within the limit in UTF-16 units is within it in characters too, so it is not counted.
  if (data.length > MAX_DATA_CHARS && countCharacters(data) > MAX_DATA_CHARS) {
    fail(`The data has ${countCharacters(data)} characters. The limit is ${MAX_DATA_CHARS}.`, "INPUT_TOO_LARGE");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    fail("The data is not valid JSON.", "JSON_INVALID");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    fail("The data must be a JSON array with at least one row.", "CHART_NO_ROWS");
  }
  if (parsed.length > MAX_ROWS) {
    fail(`The data has ${parsed.length} rows. The limit is ${MAX_ROWS}.`, "CHART_TOO_MANY_ROWS");
  }
  const series = [...new Set(valueKeys.split(",").map((key) => key.trim()).filter((key) => key !== ""))];
  if (series.length === 0) fail("valueKeys must name at least one key.", "CHART_NO_SERIES");
  if (series.length > MAX_SERIES) {
    fail(`valueKeys names ${series.length} keys. The limit is ${MAX_SERIES}.`, "CHART_TOO_MANY_SERIES");
  }
  const rows = parsed.map((item: unknown, index: number): Row => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      fail(`Row ${index + 1} is not an object.`, "CHART_ROW_NOT_OBJECT");
    }
    const record = item as Record<string, unknown>;
    return {
      label: labelOf(Object.hasOwn(record, labelKey) ? record[labelKey] : undefined),
      values: series.map((key) => numberOf(Object.hasOwn(record, key) ? record[key] : undefined, index, key)),
    };
  });
  // A mistyped label key would otherwise draw a chart with no names and no error.
  if (!parsed.some((item) => Object.hasOwn(item as object, labelKey))) {
    fail(`No row has the label key "${labelKey.slice(0, 80)}".`, "CHART_LABEL_KEY_NOT_FOUND");
  }
  series.forEach((key, index) => {
    if (rows.every((row) => row.values[index] === null)) {
      fail(`No row has a number for "${key.slice(0, 80)}".`, "CHART_KEY_NOT_FOUND");
    }
  });
  // Two keys can differ only in white space or in a character XML cannot hold. They would get two
  // colors and one name.
  const names = series.map((key) => clean(key));
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) {
    fail(`Two keys in valueKeys read the same in the legend, as "${repeated.slice(0, 80)}". Rename one of them.`, "CHART_LEGEND_NAMES_CLASH");
  }
  return { rows, series: names };
}

export function niceTicks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 1;
  const rough = span / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((unit) => unit * power).find((candidate) => candidate >= rough) ?? 10 * power;
  const decimals = Math.min(100, Math.max(0, -Math.floor(Math.log10(step))));
  const first = Math.floor(min / step);
  const count = Math.min(Math.max(Math.ceil(max / step) - first, 1), 20);
  const ticks: number[] = [];
  for (let i = 0; i <= count; i += 1) ticks.push(Number(((first + i) * step).toFixed(decimals)));
  return ticks;
}

const COMPACT: Array<[number, string]> = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];

export function formatNumber(value: number, compact = false): string {
  const size = Math.abs(value);
  if (size >= 1e15 || (size !== 0 && size < 1e-6)) return value.toExponential(11).replace(/\.?0+e/, "e");
  if (compact) {
    for (const [unit, suffix] of COMPACT) {
      if (size >= unit) return `${Number((value / unit).toFixed(3))}${suffix}`;
    }
  }
  // Twelve digits tell 1.001 from 1.002 and still print 0.1 + 0.2 as 0.3.
  return value.toLocaleString("en-US", { maximumSignificantDigits: 12 });
}

const percent = (share: number): string => `${Number((share * 100).toFixed(1))}%`;

function text(x: number, y: number, body: string, options: { size?: number; anchor?: string; fill?: string; weight?: string } = {}): string {
  const anchor = options.anchor ? ` text-anchor="${options.anchor}"` : "";
  const weight = options.weight ? ` font-weight="${options.weight}"` : "";
  return `<text x="${px(x)}" y="${px(y)}" font-size="${options.size ?? 12}" fill="${options.fill ?? TEXT_SOFT}"${anchor}${weight}>${escapeXml(body)}</text>`;
}

// Labels for the ticks of one axis, with as many decimals as it takes to tell neighbours apart.
export function axisLabels(ticks: number[]): string[] {
  const distinct = (labels: string[]): boolean => new Set(labels).size === labels.length;
  const largest = Math.max(...ticks.map((tick) => Math.abs(tick)));
  const unit = largest >= 10_000 ? COMPACT.find(([size]) => largest >= size) : undefined;
  if (unit) {
    for (let digits = 0; digits <= 3; digits += 1) {
      const labels = ticks.map((tick) => (tick === 0 ? "0" : `${Number((tick / unit[0]).toFixed(digits))}${unit[1]}`));
      if (distinct(labels)) return labels;
    }
  }
  for (let digits = 0; digits <= 12; digits += 1) {
    const labels = ticks.map((tick) => tick.toLocaleString("en-US", { maximumFractionDigits: digits }));
    if (distinct(labels)) return labels;
  }
  return ticks.map((tick) => String(tick));
}

function barPath(x: number, zero: number, y: number, width: number): string {
  const radius = Math.min(4, width / 2, Math.abs(zero - y));
  const bend = y < zero ? radius : -radius;
  return `M${px(x)},${px(zero)}V${px(y + bend)}Q${px(x)},${px(y)} ${px(x + radius)},${px(y)}H${px(x + width - radius)}Q${px(x + width)},${px(y)} ${px(x + width)},${px(y + bend)}V${px(zero)}Z`;
}

// Draws the legend in at most maxRows rows and returns the y below it. Names flow from the left
// at their own width. When that takes too many rows, they go in equal columns and are cut to fit.
function legend(names: string[], top: number, width: number, maxRows: number, out: string[]): number {
  const inner = width - PAD * 2;
  type Item = { x: number; row: number; label: string };
  // room is the width a name may take. Without a column width, each item is as wide as its name.
  const place = (columnWidth: number | undefined, room: number): Item[] | undefined => {
    const labels = fitNames(names, 12, room);
    if (!labels) return undefined;
    const items: Item[] = [];
    let x = 0;
    let row = 0;
    for (const label of labels) {
      const itemWidth = columnWidth ?? 16 + textWidth(label, 12) + 18;
      if (x > 0 && x + itemWidth > inner + 0.5) {
        x = 0;
        row += 1;
      }
      items.push({ x, row, label });
      x += itemWidth;
    }
    return items;
  };
  // Names of 220 pixels at most keep the legend short. Names that only differ past that get the
  // whole width, and the chart fails only when the columns have no room to tell them apart.
  let placed = place(undefined, 220) ?? place(undefined, inner - 34);
  if (!placed || (placed[placed.length - 1]?.row ?? 0) >= maxRows) {
    const columnWidth = inner / Math.ceil(names.length / maxRows);
    placed = place(columnWidth, Math.max(columnWidth - 24, 8));
  }
  const items = placed ?? namesClash();
  for (const [index, item] of items.entries()) {
    const y = top + item.row * 20;
    out.push(`<rect x="${px(PAD + item.x)}" y="${px(y)}" width="10" height="10" rx="2" fill="${SERIES_COLORS[index]}"/>`);
    out.push(text(PAD + item.x + 16, y + 9.5, item.label, { fill: TEXT }));
  }
  return top + (items[items.length - 1]?.row ?? 0) * 20 + 24;
}

function drawAxes(table: Table, type: ChartType, top: number, width: number, height: number, out: string[]): void {
  const values = table.rows.flatMap((row) => row.values).filter((value): value is number => value !== null);
  let low = Math.min(...values);
  let high = Math.max(...values);
  // Values this close together cannot be told apart on an axis, so the axis starts at zero.
  if (type === "bar" || high - low <= Math.max(Math.abs(high), Math.abs(low)) * 1e-9) {
    low = Math.min(low, 0);
    high = Math.max(high, 0);
  }
  const ticks = niceTicks(low, high);
  const min = ticks[0] as number;
  const max = ticks[ticks.length - 1] as number;
  const compact = Math.max(Math.abs(min), Math.abs(max)) >= 10_000;
  const tickLabels = axisLabels(ticks);

  const left = PAD + Math.max(...tickLabels.map((label) => textWidth(label, 12))) + 10;
  const right = width - PAD;
  const bottom = height - PAD - 22;
  const plotWidth = Math.max(right - left, 10);
  const plotHeight = Math.max(bottom - top, 10);
  const yOf = (value: number): number => bottom - ((value - min) / (max - min)) * plotHeight;
  const count = table.rows.length;
  const band = plotWidth / count;
  const centerOf = (index: number): number => left + band * (index + 0.5);

  for (const [index, tick] of ticks.entries()) {
    const y = yOf(tick);
    out.push(`<line x1="${px(left)}" x2="${px(right)}" y1="${px(y)}" y2="${px(y)}" stroke="${tick === 0 ? AXIS : GRID}" stroke-width="1"/>`);
    out.push(text(left - 8, y + 4, tickLabels[index] as string, { anchor: "end" }));
  }

  const widest = Math.max(...table.rows.map((row) => Math.min(textWidth(row.label, 12), 110)));
  // A label at the edge is moved inward to stay in the image, and that takes room from the label
  // next to it. So labels are spaced, and cut, for the edge case as well as for the middle one.
  let every = Math.max(1, Math.ceil(Math.max(widest + 10, 1.5 * widest - band / 2) / band));
  // The labels that are printed are cut together, so two rows never read the same on the axis.
  // The room they get is only an estimate, so each try is placed and its real edges are read.
  // When two labels would read the same or touch, fewer labels are printed. One label alone
  // does neither, so this ends.
  let placed: Array<{ x: number; half: number; label: string }> = [];
  for (; ; every += 1) {
    const labelled = [...table.rows.entries()].filter(([, row]) => row.label !== "");
    let rows = labelled.filter(([index]) => index % every === 0);
    // The rows that are sampled can all be without a label. Then the first label there is is printed.
    if (rows.length === 0) rows = labelled.slice(0, 1);
    const room = Math.min(band * every - 10, (band * every + band / 2) / 1.5, (plotWidth + 20) / Math.max(rows.length, 1) - 10);
    const cutLabels = fitNames(rows.map(([, row]) => row.label), 12, room);
    if (!cutLabels) continue;
    placed = rows.map(([index], at) => {
      const label = cutLabels[at] as string;
      const half = textWidth(label, 12) / 2;
      return { x: Math.min(Math.max(centerOf(index), left - 10 + half), right + 10 - half), half, label };
    });
    if (placed.every((item, at) => at === 0 || (placed[at - 1] as { x: number; half: number }).x + (placed[at - 1] as { half: number }).half <= item.x - item.half)) break;
  }
  for (const item of placed) out.push(text(item.x, bottom + 18, item.label, { anchor: "middle" }));

  const tip = (row: Row, series: number): string =>
    `<title>${escapeXml(`${row.label}${table.series.length > 1 ? ` · ${table.series[series]}` : ""}: ${formatNumber(row.values[series] as number)}`)}</title>`;

  if (type === "bar") {
    const seriesCount = table.series.length;
    const gap = band / seriesCount >= 6 ? 2 : 0;
    const barWidth = Math.min(24, (band * 0.8 - gap * (seriesCount - 1)) / seriesCount);
    // Thinner bars would have to overlap their neighbours to be seen at all.
    if (barWidth < 1) {
      fail(
        `${count} rows with ${seriesCount} value ${seriesCount === 1 ? "key" : "keys"} need bars thinner than one pixel at this width. Use a wider image, fewer rows or value keys, or a line chart.`,
        "CHART_TOO_DENSE",
      );
    }
    const groupWidth = barWidth * seriesCount + gap * (seriesCount - 1);
    const zero = yOf(Math.min(Math.max(0, min), max));
    // A value is printed above its bar only when the widest one fits in the room of a row.
    const widestValue = Math.max(...values.map((value) => textWidth(formatNumber(value, compact), 12)));
    const labelBars = seriesCount === 1 && count <= 12 && band >= 44 && widestValue <= band - 6;
    for (const [index, row] of table.rows.entries()) {
      for (const [series, value] of row.values.entries()) {
        if (value === null) continue;
        const x = centerOf(index) - groupWidth / 2 + series * (barWidth + gap);
        const y = yOf(value);
        if (value !== 0) out.push(`<path d="${barPath(x, zero, y, barWidth)}" fill="${SERIES_COLORS[series]}">${tip(row, series)}</path>`);
        // Below a bar that reaches the bottom of the plot, a value would sit on the row name.
        const labelY = value < 0 ? y + 15 : y - 6;
        if (labelBars && labelY <= bottom) {
          out.push(text(x + barWidth / 2, labelY, formatNumber(value, compact), { anchor: "middle", fill: TEXT }));
        }
      }
    }
    return;
  }

  const markers = count <= 40;
  for (const [series] of table.series.entries()) {
    const color = SERIES_COLORS[series];
    let path = "";
    const dots: string[] = [];
    for (const [index, row] of table.rows.entries()) {
      const value = row.values[series];
      if (value === null || value === undefined) continue;
      const previous = index > 0 ? table.rows[index - 1]?.values[series] : null;
      const next = table.rows[index + 1]?.values[series];
      const joined = previous !== null && previous !== undefined;
      path += `${joined ? "L" : "M"}${px(centerOf(index))},${px(yOf(value))}`;
      const alone = !joined && (next === null || next === undefined);
      if (markers || alone) {
        dots.push(`<circle cx="${px(centerOf(index))}" cy="${px(yOf(value))}" r="4" fill="${color}" stroke="${SURFACE}" stroke-width="2">${tip(row, series)}</circle>`);
      }
    }
    out.push(`<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
    out.push(...dots);
  }
}

function drawPie(table: Table, top: number, width: number, height: number, out: string[]): void {
  // A row with no value is left out, as in a bar chart. It is not a slice of zero.
  let slices = table.rows.filter((row) => row.values[0] !== null).map((row) => ({ label: row.label, value: row.values[0] as number }));
  if (slices.some((slice) => slice.value < 0)) fail("A pie chart cannot show a negative value.", "CHART_NEGATIVE_VALUE");
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  if (!(total > 0) || !Number.isFinite(total)) fail("A pie chart needs values that add up to more than zero.", "CHART_NO_TOTAL");
  if (slices.length > MAX_SLICES) {
    // Keeps the largest slices in the order of the data and folds the rest into one.
    const kept = new Set([...slices.keys()].sort((a, b) => (slices[b]?.value ?? 0) - (slices[a]?.value ?? 0) || a - b).slice(0, MAX_SLICES - 1));
    const rest = slices.filter((_, index) => !kept.has(index)).reduce((sum, slice) => sum + slice.value, 0);
    // The name says how many rows it holds, and it is changed until no row has it.
    const labels = new Set(slices.map((slice) => slice.label));
    const base = `Other (${slices.length - kept.size} rows)`;
    let label = base;
    for (let n = 2; labels.has(label); n += 1) label = `${base} ${n}`;
    slices = [...slices.filter((_, index) => kept.has(index)), { label, value: rest }];
  }

  const bottom = height - PAD;
  const legendWidth = Math.min(260, (width - PAD * 2) * 0.45);
  const radius = Math.max(Math.min((bottom - top) / 2, (width - PAD * 3 - legendWidth) / 2), 10);
  const cx = PAD + radius;
  const cy = top + (bottom - top) / 2;
  let angle = -Math.PI / 2;
  for (const [index, slice] of slices.entries()) {
    if (slice.value === 0) continue;
    const share = slice.value / total;
    const tipText = `<title>${escapeXml(`${slice.label}: ${formatNumber(slice.value)} (${percent(share)})`)}</title>`;
    const fill = `fill="${SERIES_COLORS[index]}" stroke="${SURFACE}" stroke-width="2" stroke-linejoin="round"`;
    const end = angle + share * Math.PI * 2;
    const from = `${px(cx + radius * Math.cos(angle))},${px(cy + radius * Math.sin(angle))}`;
    const to = `${px(cx + radius * Math.cos(end))},${px(cy + radius * Math.sin(end))}`;
    angle = end;
    // An arc that starts and ends at the same rounded point draws nothing. It is either almost
    // the whole pie, drawn as a circle, or a slice too thin to see, left out.
    if (from === to) {
      if (share > 0.5) out.push(`<circle cx="${px(cx)}" cy="${px(cy)}" r="${px(radius)}" ${fill}>${tipText}</circle>`);
      continue;
    }
    out.push(`<path d="M${px(cx)},${px(cy)}L${from}A${px(radius)},${px(radius)} 0 ${share > 0.5 ? 1 : 0} 1 ${to}Z" ${fill}>${tipText}</path>`);
  }

  const rowHeight = Math.min(22, (bottom - top) / slices.length);
  const x = cx + radius + PAD;
  let y = cy - (rowHeight * slices.length) / 2;
  const names = fitNames(slices.map((slice) => slice.label), 12, Math.max(width - PAD - x - 16 - 52, 20)) ?? namesClash();
  for (const [index, slice] of slices.entries()) {
    const share = percent(slice.value / total);
    out.push(`<rect x="${px(x)}" y="${px(y + rowHeight / 2 - 5)}" width="10" height="10" rx="2" fill="${SERIES_COLORS[index]}"/>`);
    out.push(text(x + 16, y + rowHeight / 2 + 4, names[index] as string, { fill: TEXT }));
    out.push(text(width - PAD, y + rowHeight / 2 + 4, share, { anchor: "end" }));
    y += rowHeight;
  }
}

export function renderChart(input: ChartInput): { svg: string } {
  const width = input.width ?? DEFAULT_WIDTH;
  const height = input.height ?? DEFAULT_HEIGHT;
  if (!Number.isInteger(width) || width < 300 || width > 2000 || !Number.isInteger(height) || height < 240 || height > 2000) {
    fail("width must be a whole number from 300 to 2000, and height from 240 to 2000.", "CHART_BAD_SIZE");
  }
  // The schema already checks these. This holds when a caller gets past the schema.
  if (input.type !== "bar" && input.type !== "line" && input.type !== "pie") {
    fail("type must be bar, line or pie.", "CHART_BAD_TYPE");
  }
  for (const name of ["data", "labelKey", "valueKeys"] as const) {
    if (typeof input[name] !== "string") fail(`${name} must be text.`, "INVALID_INPUT");
  }
  if (input.title !== undefined && typeof input.title !== "string") fail("title must be text.", "INVALID_INPUT");
  const read = readTable(input.data, input.labelKey, input.valueKeys);
  // A row with no value at all is left out of a bar chart, so it takes no room there. In a line
  // chart it stays and leaves a gap.
  const table = input.type === "bar" ? { ...read, rows: read.rows.filter((row) => row.values.some((value) => value !== null)) } : read;
  if (input.type === "pie" && table.series.length !== 1) {
    fail("A pie chart shows one value key. Name one key in valueKeys.", "CHART_TOO_MANY_SERIES");
  }
  const title = cut(clean(input.title ?? ""), 200);
  const name = title || `${input.type} chart of ${table.series.join(", ")}`;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(name)}" font-family="${FONT}">`,
    `<rect width="${width}" height="${height}" fill="${SURFACE}"/>`,
  ];
  let top = PAD;
  if (title !== "") {
    out.push(text(PAD, top + 16, fit(title, 17, width - PAD * 2), { size: 17, fill: TEXT, weight: "600" }));
    top += 34;
  }
  if (input.type === "pie") {
    drawPie(table, top, width, height, out);
  } else {
    if (table.series.length > 1) {
      // Each legend row takes 20 pixels, and 12 more separate the legend from the plot.
      const maxRows = Math.max(1, Math.floor((height - top - PAD - 22 - 12 - MIN_PLOT_HEIGHT) / 20));
      top = legend(table.series, top, width, maxRows, out);
    }
    drawAxes(table, input.type, top + 8, width, height, out);
  }
  out.push("</svg>");
  const svg = out.join("");
  const bytes = Buffer.byteLength(svg, "utf8");
  if (bytes > MAX_SVG_BYTES) {
    fail(`The chart is ${bytes} bytes of SVG. The limit is ${MAX_SVG_BYTES}. Use fewer rows, fewer value keys or shorter labels.`, "CHART_TOO_LARGE");
  }
  return { svg };
}

export default defineFunction({
  name: "chart-image",
  description: "Draws a bar, line or pie chart from rows of JSON and returns it as an SVG image.",
  input: {
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: ["bar", "line", "pie"],
        description:
          "bar compares amounts, line shows change over an ordered axis such as time, and pie shows the parts of one total. Each bar needs at least one pixel of width, so many rows, or several value keys, need a wider image or a line chart. At a width of 300 that is about 170 rows with one value key.",
      },
      data: {
        type: "string",
        minLength: 2,
        maxLength: MAX_DATA_CHARS,
        description:
          "The rows to draw, as the text of a JSON array of objects, up to 500 rows. For example [{\"month\":\"Jan\",\"sales\":120,\"cost\":80},{\"month\":\"Feb\",\"sales\":150,\"cost\":95}]. A value can be a number or a decimal number written as text. A row with no value leaves a gap in a line and is left out of a bar or pie chart.",
      },
      labelKey: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "The key that names each row, such as month. Its values label the horizontal axis, or the slices of a pie. At least one row must have this key.",
      },
      valueKeys: {
        type: "string",
        minLength: 1,
        maxLength: 2000,
        description:
          "The key that holds the numbers to draw, such as sales. For a bar or line chart, list up to 8 keys with commas between them, such as sales,cost, and each key is drawn in its own color. A pie chart takes one key and shows at most 8 slices, so the smaller rows are added up in one slice named after their count, such as Other (3 rows).",
      },
      title: {
        type: "string",
        maxLength: 200,
        default: "",
        description: "A title to print above the chart. Leave it empty for no title.",
      },
      width: {
        type: "integer",
        minimum: 300,
        maximum: 2000,
        default: DEFAULT_WIDTH,
        description: "Width of the image in pixels, from 300 to 2000. Default is 800. A legend name or an axis label that does not fit is cut. When two axis labels would read the same after the cut, fewer labels are printed. When two legend names would, the chart fails with CHART_LEGEND_NAMES_CLASH, so use a wider image or shorter names.",
      },
      height: {
        type: "integer",
        minimum: 240,
        maximum: 2000,
        default: DEFAULT_HEIGHT,
        description: "Height of the image in pixels, from 240 to 2000. Default is 450.",
      },
    },
    required: ["type", "data", "labelKey", "valueKeys"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      svg: {
        type: "string",
        description:
          "The chart as SVG text, 500000 bytes at most in UTF-8. Save it as a .svg file or place it in an HTML page. A chart above the limit fails with CHART_TOO_LARGE, which takes hundreds of rows with several value keys and long labels.",
      },
    },
    required: ["svg"],
    additionalProperties: false,
  },
  handler: (input) => renderChart(input as ChartInput),
});
