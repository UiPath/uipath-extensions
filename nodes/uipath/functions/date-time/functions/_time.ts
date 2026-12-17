export const UNITS = ["millisecond", "second", "minute", "hour", "day", "week", "month", "quarter", "year"] as const;
export const PARTS = [
  "year",
  "quarter",
  "month",
  "week",
  "day",
  "dayOfWeek",
  "dayOfYear",
  "hour",
  "minute",
  "second",
  "millisecond",
] as const;

export type Unit = (typeof UNITS)[number];
export type Part = (typeof PARTS)[number];

export interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

const DAY = 86_400_000;
const EXACT: Partial<Record<Unit, number>> = { millisecond: 1, second: 1000, minute: 60_000, hour: 3_600_000 };
const MONTHS: Partial<Record<Unit, number>> = { month: 1, quarter: 3, year: 12 };

export function utc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

const MIN_MS = utc(1, 1, 1);
const MAX_MS = utc(10000, 1, 1) - 1;

export function checkRange(ms: number): number {
  if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) {
    throw new Error("The result is outside the supported range of years 1 to 9999.");
  }
  return ms;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(utc(year, month + 1, 1) - DAY).getUTCDate();
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let cached = formatters.get(zone);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(zone, cached);
  }
  return cached;
}

export function checkZone(zone: string): string {
  try {
    formatter(zone);
    return zone;
  } catch {
    throw new Error(`"${zone}" is not a valid IANA time zone, such as UTC, Europe/Paris or America/New_York.`);
  }
}

export function partsIn(ms: number, zone: string): Parts {
  const values: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(ms)) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
    millisecond: ((ms % 1000) + 1000) % 1000,
  };
}

function wallOf(ms: number, zone: string): number {
  const p = partsIn(ms, zone);
  return utc(p.year, p.month, p.day, p.hour, p.minute, p.second, p.millisecond);
}

export function offsetOf(ms: number, zone: string): number {
  return wallOf(ms, zone) - ms;
}

// A wall time can occur twice when clocks go back, or not at all when they go forward. occurrences
// lists the instants that show it, earliest first; a skipped time moves forward by the length of the gap.
function occurrences(p: Parts, zone: string): number[] {
  const wall = utc(p.year, p.month, p.day, p.hour, p.minute, p.second, p.millisecond);
  const before = wall - offsetOf(wall - DAY, zone);
  const after = wall - offsetOf(wall + DAY, zone);
  const valid = [...new Set([before, after])].filter((ms) => wallOf(ms, zone) === wall).sort((a, b) => a - b);
  return valid.length > 0 ? valid : [Math.max(before, after)];
}

export function fromParts(p: Parts, zone: string): number {
  return occurrences(p, zone)[0];
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

export function parseDate(text: string, field: string, zone: string): number {
  const match = ISO.exec(text.trim());
  const invalid = () =>
    new Error(`${field} "${text}" is not an ISO 8601 date, such as 2026-12-06, 2026-12-06T14:30 or 2026-12-06T14:30:00Z.`);
  if (!match) throw invalid();
  const [, y, mo, d, h = "0", mi = "0", s = "0", fraction = "", offset] = match;
  const p: Parts = {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s),
    millisecond: Number(fraction.padEnd(3, "0").slice(0, 3)),
  };
  if (
    p.year < 1 ||
    p.month < 1 ||
    p.month > 12 ||
    p.day < 1 ||
    p.day > daysInMonth(p.year, p.month) ||
    p.hour > 23 ||
    p.minute > 59 ||
    p.second > 59
  ) {
    throw invalid();
  }
  if (offset === undefined) return fromParts(p, zone);
  const wall = utc(p.year, p.month, p.day, p.hour, p.minute, p.second, p.millisecond);
  if (offset.toUpperCase() === "Z") return wall;
  const digits = offset.replace(":", "");
  const minutes = Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5));
  if (Number(digits.slice(1, 3)) > 23 || Number(digits.slice(3, 5)) > 59) throw invalid();
  return wall - (digits[0] === "-" ? -1 : 1) * minutes * 60_000;
}

export function add(ms: number, amount: number, unit: Unit, zone: string): number {
  if (amount === 0) return checkRange(ms);
  const exact = EXACT[unit];
  if (exact !== undefined) return checkRange(Math.trunc(ms + amount * exact));
  if (!Number.isInteger(amount)) throw new Error(`amount must be a whole number when unit is ${unit}.`);
  const p = partsIn(ms, zone);
  if (unit === "day" || unit === "week") {
    p.day += amount * (unit === "week" ? 7 : 1);
    const shifted = new Date(utc(p.year, p.month, p.day));
    Object.assign(p, { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() });
  } else {
    const total = p.year * 12 + p.month - 1 + amount * (MONTHS[unit] as number);
    p.year = Math.floor(total / 12);
    p.month = total - p.year * 12 + 1;
    if (p.year < 1 || p.year > 9999) checkRange(Number.NaN);
    p.day = Math.min(p.day, daysInMonth(p.year, p.month));
  }
  return checkRange(fromParts(p, zone));
}

function monthsBetween(start: number, end: number, zone: string): number {
  if (end < start) return -monthsBetween(end, start, zone);
  const a = partsIn(start, zone);
  const b = partsIn(end, zone);
  let months = (b.year - a.year) * 12 + b.month - a.month;
  if (months > 0 && add(start, months, "month", zone) > end) months--;
  return months;
}

export function difference(start: number, end: number, unit: Unit, zone: string): number {
  const exact = EXACT[unit];
  if (exact !== undefined) return (end - start) / exact;
  if (unit === "day" || unit === "week") {
    return (wallOf(end, zone) - wallOf(start, zone)) / (unit === "week" ? 7 * DAY : DAY);
  }
  return Math.trunc(monthsBetween(start, end, zone) / (MONTHS[unit] as number)) + 0;
}

function isoWeekday(p: Parts): number {
  return ((new Date(utc(p.year, p.month, p.day)).getUTCDay() + 6) % 7) + 1;
}

function isoWeek(p: Parts): number {
  const day = utc(p.year, p.month, p.day);
  const thursday = new Date(day + (4 - isoWeekday(p)) * DAY);
  const weekYearStart = utc(thursday.getUTCFullYear(), 1, 1);
  return Math.floor((thursday.getTime() - weekYearStart) / (7 * DAY)) + 1;
}

export function extract(ms: number, part: Part, zone: string): number {
  const p = partsIn(ms, zone);
  switch (part) {
    case "quarter":
      return Math.floor((p.month - 1) / 3) + 1;
    case "week":
      return isoWeek(p);
    case "dayOfWeek":
      return isoWeekday(p);
    case "dayOfYear":
      return Math.round((utc(p.year, p.month, p.day) - utc(p.year, 1, 1)) / DAY) + 1;
    default:
      return p[part];
  }
}

function startOf(ms: number, unit: Unit, zone: string): number {
  if (unit === "millisecond") return ms;
  const p = partsIn(ms, zone);
  const order: Unit[] = ["second", "minute", "hour", "day", "month", "year"];
  const level = order.indexOf(unit === "week" ? "day" : unit === "quarter" ? "month" : unit);
  p.millisecond = 0;
  if (level >= 1) p.second = 0;
  if (level >= 2) p.minute = 0;
  if (level >= 3) p.hour = 0;
  if (level >= 4) p.day = 1;
  if (level >= 5) p.month = 1;
  if (unit === "quarter") p.month = Math.floor((p.month - 1) / 3) * 3 + 1;
  if (unit === "week") {
    const shifted = new Date(utc(p.year, p.month, p.day - (isoWeekday(p) - 1)));
    Object.assign(p, { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() });
  }
  const found = occurrences(p, zone);
  return found.filter((at) => at <= ms).pop() ?? found[0];
}

function nextBoundary(start: number, unit: Unit, zone: string): number {
  const ahead = add(start, 1, unit, zone);
  const aligned = startOf(ahead, unit, zone);
  // Adding one elapsed hour across a 30-minute rollback can land back in the same clock hour.
  if (unit === "hour" && aligned === start) {
    const p = partsIn(start, zone);
    return checkRange(fromParts({ ...p, hour: p.hour + 1 }, zone));
  }
  return aligned > start ? aligned : ahead;
}

export function round(ms: number, unit: Unit, mode: "down" | "up" | "nearest", zone: string): number {
  const start = startOf(ms, unit, zone);
  if (mode === "down" || start === ms) return start;
  const next = nextBoundary(start, unit, zone);
  if (mode === "up") return next;
  return ms - start < next - ms ? start : next;
}
