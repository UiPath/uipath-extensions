import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { checkLocale, formatDate, isoText } from "./_format.ts";
import { add, checkZone, difference, extract, type Part, PARTS, parseDate, round, type Unit, UNITS } from "./_time.ts";

function dateOrNow(text: string | undefined, field: string, zone: string): number {
  return text === undefined || text.trim() === "" ? Date.now() : parseDate(text, field, zone);
}

function unitOf(value: string | undefined): Unit {
  return value ? (UNITS.find((unit) => unit === value) as Unit) : "day";
}

export default defineFunction({
  name: "dateTime",
  description: "Formats dates, adds or subtracts time, measures the time between two dates, and rounds or extracts part of a date, in any time zone.",
  input: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["format", "add", "subtract", "difference", "extract", "round"],
        description:
          "format writes date as text. add and subtract move date by amount units. difference measures from date to endDate in unit. extract reads one part of date. round moves date to the start or end of a unit.",
      },
      date: {
        type: "string",
        description:
          "ISO 8601 date, such as 2026-12-06, 2026-12-06T14:30 or 2026-12-06T14:30:00Z. Without an offset it is read in timeZone. Empty means now.",
      },
      endDate: {
        type: "string",
        description: "End date for difference, in the same forms as date. Empty means now.",
      },
      timeZone: {
        type: "string",
        maxLength: 64,
        description:
          "IANA time zone for reading dates without an offset, for calendar math and for the result, such as Europe/Paris. Empty means UTC.",
      },
      format: {
        type: "string",
        maxLength: 200,
        description:
          "Format for format. iso (the default when empty), unix (seconds), unixMs, or a pattern of yyyy yy MMMM MMM MM M dd d EEEE EEE HH H hh h mm m ss s SSS a ZZ z, with literal text in single quotes, such as dd MMM yyyy 'at' HH:mm.",
      },
      locale: {
        type: "string",
        maxLength: 35,
        description: "Language for month and day names in format, such as en-US or de-DE. Empty means en-US.",
      },
      amount: {
        type: "number",
        description: "How many units add or subtract moves date. Must be a whole number for day, week, month, quarter and year.",
      },
      unit: {
        type: "string",
        enum: ["", "millisecond", "second", "minute", "hour", "day", "week", "month", "quarter", "year"],
        description:
          "Unit for add, subtract, difference and round. Empty means day. Day and longer follow the calendar in timeZone, so adding a day keeps the clock time across a daylight saving change. Month, quarter and year differences count whole units.",
      },
      part: {
        type: "string",
        enum: ["", "year", "quarter", "month", "week", "day", "dayOfWeek", "dayOfYear", "hour", "minute", "second", "millisecond"],
        description: "Part for extract, read in timeZone. week is the ISO week number and dayOfWeek runs from 1 for Monday to 7 for Sunday.",
      },
      mode: {
        type: "string",
        enum: ["", "down", "up", "nearest"],
        description: "Direction for round. down is the start of the unit, up the start of the next one. Empty means down.",
      },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      operation: { type: "string", description: "The operation performed." },
      result: {
        type: "string",
        description:
          "The answer as text: the formatted date, the new date in ISO 8601 with the timeZone offset, or the number for difference and extract. Orchestrator stores an ISO 8601 date and time in UTC without milliseconds, which is the same instant. To show clock time in timeZone, use format with a pattern.",
      },
      value: {
        type: "number",
        description: "The answer as a number: milliseconds since 1970-01-01T00:00:00Z for a date, or the number for difference and extract.",
      },
    },
    required: ["result", "value"],
    additionalProperties: false,
  },
  handler: (input) => {
    const zone = checkZone(input.timeZone || "UTC");
    const date = dateOrNow(input.date, "date", zone);
    const unit = unitOf(input.unit);
    const asDate = (ms: number) => ({ operation: input.operation, result: isoText(ms, zone), value: ms });
    const asNumber = (n: number) => ({ operation: input.operation, result: String(n), value: n });
    switch (input.operation) {
      case "format":
        return { operation: input.operation, result: formatDate(date, input.format ?? "", zone, checkLocale(input.locale || "en-US")), value: date };
      case "add":
      case "subtract": {
        if (input.amount === undefined) throw new Error(`amount is required for ${input.operation}.`);
        return asDate(add(date, input.operation === "add" ? input.amount : -input.amount, unit, zone));
      }
      case "difference":
        return asNumber(difference(date, dateOrNow(input.endDate, "endDate", zone), unit, zone));
      case "extract": {
        if (!input.part) throw new Error("part is required for extract.");
        return asNumber(extract(date, PARTS.find((part) => part === input.part) as Part, zone));
      }
      case "round":
        return asDate(round(date, unit, (input.mode || "down") as "down" | "up" | "nearest", zone));
      default:
        throw new Error(`Unknown operation "${String(input.operation)}".`);
    }
  },
});
