import { Buffer } from "node:buffer";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_DATA_CHARS = 1_000_000;
export const MAX_ROWS = 500;
export const MAX_SERIES = 8;
export const MAX_SLICES = 8;
export const MAX_VALUE = 1e15;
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

// A rough width of text in pixels, because nothing here can measure a font.
function charWidth(ch: string): number {
  if (ch.charCodeAt(0) > 0x2e7f) return 1;
  if (/[A-Z0-9mwMW@%]/.test(ch)) return 0.64;
  return /[iljt.,:;'|! ]/.test(ch) ? 0.3 : 0.54;
}

function textWidth(text: string, size: number): number {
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

const px = (value: number): string => String(Math.round(value * 100) / 100);

function labelOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return fail("A label must be text, a number, true or false.", "CHART_LABEL_NOT_TEXT");
  return clean(String(value)).slice(0, 200);
}

function numberOf(value: unknown, row: number, key: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) {
    fail(`Row ${row + 1} has a value for "${key.slice(0, 80)}" that is not a number.`, "CHART_VALUE_NOT_NUMBER");
  }
  const size = Math.abs(number);
  if (size > MAX_VALUE || (size !== 0 && size < MIN_VALUE)) {
    fail(`Row ${row + 1} has a value for "${key.slice(0, 80)}" that is too large or too small to draw.`, "CHART_VALUE_OUT_OF_RANGE");
  }
  return number;
}

export function readTable(data: string, labelKey: string, valueKeys: string): Table {
  if (data.length > MAX_DATA_CHARS) {
    fail(`The data has ${data.length} characters. The limit is ${MAX_DATA_CHARS}.`, "INPUT_TOO_LARGE");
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
  series.forEach((key, index) => {
    if (rows.every((row) => row.values[index] === null)) {
      fail(`No row has a number for "${key.slice(0, 80)}".`, "CHART_KEY_NOT_FOUND");
    }
  });
  return { rows, series: series.map((key) => clean(key)) };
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
  if (size >= 1e15 || (size !== 0 && size < 1e-6)) return value.toExponential(2).replace(/\.?0+e/, "e");
  if (compact) {
    for (const [unit, suffix] of COMPACT) {
      if (size >= unit) return `${Number((value / unit).toFixed(2))}${suffix}`;
    }
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: size < 1 ? 6 : 2 });
}

const percent = (share: number): string => `${Number((share * 100).toFixed(1))}%`;

function text(x: number, y: number, body: string, options: { size?: number; anchor?: string; fill?: string; weight?: string } = {}): string {
  const anchor = options.anchor ? ` text-anchor="${options.anchor}"` : "";
  const weight = options.weight ? ` font-weight="${options.weight}"` : "";
  return `<text x="${px(x)}" y="${px(y)}" font-size="${options.size ?? 12}" fill="${options.fill ?? TEXT_SOFT}"${anchor}${weight}>${escapeXml(body)}</text>`;
}

function barPath(x: number, zero: number, y: number, width: number): string {
  const radius = Math.min(4, width / 2, Math.abs(zero - y));
  const bend = y < zero ? radius : -radius;
  return `M${px(x)},${px(zero)}V${px(y + bend)}Q${px(x)},${px(y)} ${px(x + radius)},${px(y)}H${px(x + width - radius)}Q${px(x + width)},${px(y)} ${px(x + width)},${px(y + bend)}V${px(zero)}Z`;
}

// Draws the legend in rows from the left and returns the y below it.
function legend(names: string[], top: number, width: number, out: string[]): number {
  let x = PAD;
  let y = top;
  for (const [index, name] of names.entries()) {
    const label = fit(name, 12, 220);
    const itemWidth = 16 + textWidth(label, 12) + 18;
    if (x > PAD && x + itemWidth > width - PAD) {
      x = PAD;
      y += 20;
    }
    out.push(`<rect x="${px(x)}" y="${px(y)}" width="10" height="10" rx="2" fill="${SERIES_COLORS[index]}"/>`);
    out.push(text(x + 16, y + 9.5, label, { fill: TEXT }));
    x += itemWidth;
  }
  return y + 24;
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
  const tickLabels = ticks.map((tick) => formatNumber(tick, compact));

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
  const every = Math.max(1, Math.ceil((widest + 10) / band));
  for (const [index, row] of table.rows.entries()) {
    if (index % every === 0 && row.label !== "") {
      const label = fit(row.label, 12, Math.max(110, band * every - 10));
      const half = textWidth(label, 12) / 2;
      const x = Math.min(Math.max(centerOf(index), left - 10 + half), right + 10 - half);
      out.push(text(x, bottom + 18, label, { anchor: "middle" }));
    }
  }

  const tip = (row: Row, series: number): string =>
    `<title>${escapeXml(`${row.label}${table.series.length > 1 ? ` · ${table.series[series]}` : ""}: ${formatNumber(row.values[series] as number)}`)}</title>`;

  if (type === "bar") {
    const seriesCount = table.series.length;
    const gap = band / seriesCount >= 6 ? 2 : 0;
    const barWidth = Math.max(Math.min(24, (band * 0.8 - gap * (seriesCount - 1)) / seriesCount), 0.5);
    const groupWidth = barWidth * seriesCount + gap * (seriesCount - 1);
    const zero = yOf(Math.min(Math.max(0, min), max));
    const labelBars = seriesCount === 1 && count <= 12 && band >= 44;
    for (const [index, row] of table.rows.entries()) {
      for (const [series, value] of row.values.entries()) {
        if (value === null) continue;
        const x = centerOf(index) - groupWidth / 2 + series * (barWidth + gap);
        const y = yOf(value);
        if (value !== 0) out.push(`<path d="${barPath(x, zero, y, barWidth)}" fill="${SERIES_COLORS[series]}">${tip(row, series)}</path>`);
        if (labelBars) {
          out.push(text(x + barWidth / 2, value < 0 ? y + 15 : y - 6, formatNumber(value, compact), { anchor: "middle", fill: TEXT }));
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
  let slices = table.rows.map((row) => ({ label: row.label, value: row.values[0] ?? 0 }));
  if (slices.some((slice) => slice.value < 0)) fail("A pie chart cannot show a negative value.", "CHART_NEGATIVE_VALUE");
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  if (!(total > 0) || !Number.isFinite(total)) fail("A pie chart needs values that add up to more than zero.", "CHART_NO_TOTAL");
  if (slices.length > MAX_SLICES) {
    // Keeps the largest slices in the order of the data and folds the rest into one.
    const kept = new Set([...slices.keys()].sort((a, b) => (slices[b]?.value ?? 0) - (slices[a]?.value ?? 0) || a - b).slice(0, MAX_SLICES - 1));
    const rest = slices.filter((_, index) => !kept.has(index)).reduce((sum, slice) => sum + slice.value, 0);
    slices = [...slices.filter((_, index) => kept.has(index)), { label: "Other", value: rest }];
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
    if (share > 0.999999) {
      out.push(`<circle cx="${px(cx)}" cy="${px(cy)}" r="${px(radius)}" ${fill}>${tipText}</circle>`);
      continue;
    }
    const end = angle + share * Math.PI * 2;
    const from = `${px(cx + radius * Math.cos(angle))},${px(cy + radius * Math.sin(angle))}`;
    const to = `${px(cx + radius * Math.cos(end))},${px(cy + radius * Math.sin(end))}`;
    out.push(`<path d="M${px(cx)},${px(cy)}L${from}A${px(radius)},${px(radius)} 0 ${share > 0.5 ? 1 : 0} 1 ${to}Z" ${fill}>${tipText}</path>`);
    angle = end;
  }

  const rowHeight = Math.min(22, (bottom - top) / slices.length);
  const x = cx + radius + PAD;
  let y = cy - (rowHeight * slices.length) / 2;
  for (const [index, slice] of slices.entries()) {
    const share = percent(slice.value / total);
    out.push(`<rect x="${px(x)}" y="${px(y + rowHeight / 2 - 5)}" width="10" height="10" rx="2" fill="${SERIES_COLORS[index]}"/>`);
    out.push(text(x + 16, y + rowHeight / 2 + 4, fit(slice.label, 12, Math.max(width - PAD - x - 16 - 52, 20)), { fill: TEXT }));
    out.push(text(width - PAD, y + rowHeight / 2 + 4, share, { anchor: "end" }));
    y += rowHeight;
  }
}

export function renderChart(input: ChartInput): { svg: string; dataUri: string } {
  const width = input.width ?? DEFAULT_WIDTH;
  const height = input.height ?? DEFAULT_HEIGHT;
  if (!Number.isInteger(width) || width < 300 || width > 2000 || !Number.isInteger(height) || height < 240 || height > 2000) {
    fail("width must be a whole number from 300 to 2000, and height from 240 to 2000.", "CHART_BAD_SIZE");
  }
  const table = readTable(input.data, input.labelKey, input.valueKeys);
  if (input.type === "pie" && table.series.length !== 1) {
    fail("A pie chart shows one value key. Name one key in valueKeys.", "CHART_TOO_MANY_SERIES");
  }
  const title = clean(input.title ?? "").slice(0, 200);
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
    if (table.series.length > 1) top = legend(table.series, top, width, out);
    drawAxes(table, input.type, top + 8, width, height, out);
  }
  out.push("</svg>");
  const svg = out.join("");
  return { svg, dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}` };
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
        description: "bar compares amounts, line shows change over an ordered axis such as time, and pie shows the parts of one total.",
      },
      data: {
        type: "string",
        minLength: 2,
        maxLength: MAX_DATA_CHARS,
        description:
          "The rows to draw, as the text of a JSON array of objects, up to 500 rows. For example [{\"month\":\"Jan\",\"sales\":120,\"cost\":80},{\"month\":\"Feb\",\"sales\":150,\"cost\":95}]. A value can be a number or a number written as text. A row with no value leaves a gap.",
      },
      labelKey: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "The key that names each row, such as month. Its values label the horizontal axis, or the slices of a pie.",
      },
      valueKeys: {
        type: "string",
        minLength: 1,
        maxLength: 2000,
        description:
          "The key that holds the numbers to draw, such as sales. For a bar or line chart, list up to 8 keys with commas between them, such as sales,cost, and each key is drawn in its own color. A pie chart takes one key and shows at most 8 slices, so smaller rows are added up as Other.",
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
        description: "Width of the image in pixels, from 300 to 2000. Default is 800.",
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
        description: "The chart as SVG text. Save it as a .svg file or place it in an HTML page.",
      },
      dataUri: {
        type: "string",
        description: "The same image as a data URI that starts with data:image/svg+xml;base64, for the src of an img tag.",
      },
    },
    required: ["svg", "dataUri"],
    additionalProperties: false,
  },
  handler: (input) => renderChart(input as ChartInput),
});
