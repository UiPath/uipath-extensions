import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import dateTime from "../functions/dateTime.ts";

type Input = Parameters<typeof dateTime.handler>[0];
const ctx = {} as Parameters<typeof dateTime.handler>[1];
const run = (input: Input) => dateTime.handler(input, ctx) as { result: string; value: number };
const result = (input: Input) => run(input).result;

const fixtures = join(import.meta.dirname, "..", "fixtures");

describe("fixtures", () => {
  for (const file of readdirSync(fixtures).filter((name) => !name.endsWith(".fault.json"))) {
    const fixture = JSON.parse(readFileSync(join(fixtures, file), "utf8"));
    it(file, () => {
      assert.deepEqual(run(fixture.input), { ...fixture.output, operation: fixture.input.operation });
    });
  }
});

describe("parsing", () => {
  it("reads a date without an offset in timeZone", () => {
    assert.equal(result({ operation: "format", date: "2026-12-06 09:00", timeZone: "Europe/Paris" }), "2026-12-06T09:00:00.000+01:00");
    assert.equal(run({ operation: "format", date: "2026-12-06", timeZone: "Asia/Kolkata" }).value, Date.UTC(2026, 11, 5, 18, 30));
  });

  it("honors an explicit offset", () => {
    assert.equal(run({ operation: "format", date: "2026-12-06T10:00:00+05:30" }).value, Date.UTC(2026, 11, 6, 4, 30));
    assert.equal(run({ operation: "format", date: "2026-12-06T10:00:00-0800" }).value, Date.UTC(2026, 11, 6, 18));
  });

  it("uses now for an empty date", () => {
    const before = Date.now();
    const { value } = run({ operation: "format", date: "" });
    assert.ok(value >= before && value <= Date.now());
  });

  it("rejects text that is not an ISO 8601 date", () => {
    for (const date of ["12/06/2026", "2026-02-30", "2026-13-01", "2026-12-06T24:00", "tomorrow"]) {
      assert.throws(() => run({ operation: "format", date }), /is not an ISO 8601 date/, date);
    }
  });

  it("rejects offset hours above 23 and minutes above 59", () => {
    for (const date of ["2026-12-06T10:00:00+24:00", "2026-12-06T10:00:00+99:00", "2026-12-06T10:00:00+05:60"]) {
      assert.throws(() => run({ operation: "format", date }), /is not an ISO 8601 date/, date);
    }
    assert.equal(run({ operation: "format", date: "2026-12-06T10:00:00+14:00" }).value, Date.UTC(2026, 11, 5, 20));
  });

  it("rejects an unknown time zone and locale", () => {
    assert.throws(() => run({ operation: "format", date: "2026-12-06", timeZone: "Mars/Base" }), /not a valid IANA time zone/);
    assert.throws(() => run({ operation: "format", date: "2026-12-06", locale: "not a locale" }), /not a valid BCP 47 language tag/);
  });
});

describe("format", () => {
  const date = "2026-12-06T14:30:05.123Z";

  it("writes the presets", () => {
    assert.equal(result({ operation: "format", date }), "2026-12-06T14:30:05.123Z");
    assert.equal(result({ operation: "format", date, format: "unix" }), "1796567405");
    assert.equal(result({ operation: "format", date, format: "unixMs" }), "1796567405123");
  });

  it("writes every token", () => {
    assert.equal(
      result({ operation: "format", date, timeZone: "America/New_York", format: "yyyy yy MMMM MMM MM M dd d EEEE EEE HH H hh h mm m ss s SSS a ZZ z" }),
      "2026 26 December Dec 12 12 06 6 Sunday Sun 09 9 09 9 30 30 05 5 123 AM -05:00 America/New_York",
    );
  });

  it("keeps quoted text and doubled quotes", () => {
    assert.equal(result({ operation: "format", date, format: "'Day' d 'o''clock' ''" }), "Day 6 o'clock '");
  });

  it("names months and days in the locale", () => {
    assert.equal(result({ operation: "format", date, format: "EEEE d MMMM", locale: "fr-FR" }), "dimanche 6 décembre");
  });

  it("names months and days from the Gregorian calendar whatever the locale's default", () => {
    assert.equal(result({ operation: "format", date, format: "MMMM", locale: "ar-SA" }), "ديسمبر");
    assert.equal(result({ operation: "format", date, format: "MMMM", locale: "en-US-u-ca-hebrew" }), "December");
  });

  it("writes a historical offset with seconds in the pattern and falls back to UTC for ISO", () => {
    const old = { operation: "format", date: "1880-01-01T12:00:00Z", timeZone: "America/New_York" } as const;
    assert.equal(result(old), "1880-01-01T12:00:00.000Z");
    assert.equal(result({ ...old, format: "HH:mm:ss ZZ" }), "07:03:58 -04:56:02");
  });

  it("writes noon and midnight on a 12 hour clock", () => {
    assert.equal(result({ operation: "format", date: "2026-12-06T00:05:00Z", format: "h:mm a" }), "12:05 AM");
    assert.equal(result({ operation: "format", date: "2026-12-06T12:05:00Z", format: "h:mm a" }), "12:05 PM");
  });
});

describe("add and subtract", () => {
  it("keeps the clock time for calendar units across a daylight saving change", () => {
    assert.equal(
      result({ operation: "add", date: "2026-03-07T12:00", timeZone: "America/New_York", amount: 24, unit: "hour" }),
      "2026-03-08T13:00:00.000-04:00",
    );
    assert.equal(
      result({ operation: "subtract", date: "2026-11-02T12:00", timeZone: "America/New_York", amount: 1, unit: "week" }),
      "2026-10-26T12:00:00.000-04:00",
    );
  });

  it("clamps to the end of a shorter month", () => {
    assert.equal(result({ operation: "add", date: "2026-01-31", amount: 1, unit: "month" }), "2026-02-28T00:00:00.000Z");
    assert.equal(result({ operation: "add", date: "2024-02-29", amount: 1, unit: "year" }), "2025-02-28T00:00:00.000Z");
    assert.equal(result({ operation: "subtract", date: "2026-05-31", amount: 1, unit: "quarter" }), "2026-02-28T00:00:00.000Z");
  });

  it("moves a time that clocks skip forward past the gap", () => {
    assert.equal(
      result({ operation: "add", date: "2026-03-08T02:30", timeZone: "America/New_York", amount: 0, unit: "day" }),
      "2026-03-08T03:30:00.000-04:00",
    );
  });

  it("takes the first of two repeated times when clocks go back", () => {
    assert.equal(
      result({ operation: "format", date: "2026-11-01T01:30", timeZone: "America/New_York" }),
      "2026-11-01T01:30:00.000-04:00",
    );
  });

  it("keeps whole milliseconds for fractional exact amounts", () => {
    assert.equal(run({ operation: "add", date: "2026-12-06T00:00:00Z", amount: 0.5, unit: "millisecond" }).value, Date.UTC(2026, 11, 6));
    assert.equal(result({ operation: "add", date: "2026-12-06T00:00:00Z", amount: 0.0004, unit: "second" }), "2026-12-06T00:00:00.000Z");
    assert.equal(result({ operation: "subtract", date: "2026-12-06T00:00:00Z", amount: 1.5, unit: "millisecond" }), "2026-12-05T23:59:59.998Z");
  });

  it("allows fractions only for exact units", () => {
    assert.equal(result({ operation: "add", date: "2026-12-06T00:00:00Z", amount: 1.5, unit: "hour" }), "2026-12-06T01:30:00.000Z");
    assert.throws(() => run({ operation: "add", date: "2026-12-06", amount: 1.5, unit: "month" }), /amount must be a whole number/);
  });

  it("uses day when unit is empty and requires amount", () => {
    assert.equal(result({ operation: "add", date: "2026-12-06", amount: 2, unit: "" }), "2026-12-08T00:00:00.000Z");
    assert.throws(() => run({ operation: "subtract", date: "2026-12-06" }), /amount is required for subtract\./);
  });

  it("refuses a result outside years 1 to 9999", () => {
    assert.throws(() => run({ operation: "add", date: "9999-12-31", amount: 1, unit: "day" }), /outside the supported range/);
    assert.throws(() => run({ operation: "subtract", date: "0001-01-01", amount: 1, unit: "month" }), /outside the supported range/);
  });
});

describe("difference", () => {
  it("measures exact units, signed", () => {
    assert.equal(run({ operation: "difference", date: "2026-12-06T10:00:00Z", endDate: "2026-12-06T08:00:00Z", unit: "minute" }).value, -120);
  });

  it("counts days on the calendar across a daylight saving change", () => {
    const span = { date: "2026-03-07T12:00", endDate: "2026-03-08T12:00", timeZone: "America/New_York" };
    assert.equal(run({ operation: "difference", ...span, unit: "day" }).value, 1);
    assert.equal(run({ operation: "difference", ...span, unit: "hour" }).value, 23);
  });

  it("counts whole months, quarters and years", () => {
    assert.equal(run({ operation: "difference", date: "2026-01-31", endDate: "2026-02-27", unit: "month" }).value, 0);
    assert.equal(run({ operation: "difference", date: "2026-01-31", endDate: "2026-02-28", unit: "month" }).value, 1);
    assert.equal(run({ operation: "difference", date: "2026-01-15", endDate: "2026-12-14", unit: "quarter" }).value, 3);
    assert.equal(run({ operation: "difference", date: "2026-12-06", endDate: "2020-12-07", unit: "year" }).value, -5);
    assert.equal(Object.is(run({ operation: "difference", date: "2026-12-06", endDate: "2025-12-07", unit: "year" }).value, 0), true);
  });
});

describe("extract", () => {
  it("reads each part in timeZone", () => {
    const date = "2026-12-06T23:30:45.500Z";
    const zone = "Asia/Kolkata";
    const parts = { year: 2026, quarter: 4, month: 12, week: 50, day: 7, dayOfWeek: 1, dayOfYear: 341, hour: 5, minute: 0, second: 45, millisecond: 500 };
    for (const [part, expected] of Object.entries(parts)) {
      assert.equal(run({ operation: "extract", date, timeZone: zone, part }).value, expected, part);
    }
  });

  it("puts the first days of January in the previous ISO week year", () => {
    assert.equal(run({ operation: "extract", date: "2027-01-01", part: "week" }).value, 53);
    assert.equal(run({ operation: "extract", date: "2026-01-01", part: "week" }).value, 1);
  });

  it("requires part", () => {
    assert.throws(() => run({ operation: "extract", date: "2026-12-06" }), /part is required for extract\./);
  });
});

describe("round", () => {
  const date = "2026-12-06T14:30:05Z";

  it("rounds down, up and to the nearest unit", () => {
    assert.equal(result({ operation: "round", date, unit: "hour" }), "2026-12-06T14:00:00.000Z");
    assert.equal(result({ operation: "round", date, unit: "hour", mode: "up" }), "2026-12-06T15:00:00.000Z");
    assert.equal(result({ operation: "round", date: "2026-12-06T14:29:59Z", unit: "hour", mode: "nearest" }), "2026-12-06T14:00:00.000Z");
    assert.equal(result({ operation: "round", date: "2026-12-06T14:30:00Z", unit: "hour", mode: "nearest" }), "2026-12-06T15:00:00.000Z");
  });

  it("leaves a date already on the boundary alone when rounding up", () => {
    assert.equal(result({ operation: "round", date: "2026-12-01T00:00:00Z", unit: "month", mode: "up" }), "2026-12-01T00:00:00.000Z");
  });

  it("rounds within the repeated hour when clocks go back", () => {
    const second = { operation: "round", date: "2026-11-01T06:30:00Z", timeZone: "America/New_York", unit: "hour" } as const;
    assert.equal(result(second), "2026-11-01T01:00:00.000-05:00");
    assert.equal(result({ ...second, mode: "up" }), "2026-11-01T02:00:00.000-05:00");
    assert.equal(result({ ...second, date: "2026-11-01T05:30:00Z", mode: "up" }), "2026-11-01T01:00:00.000-05:00");
  });

  it("rounds both occurrences of a repeated half hour up to the next clock hour", () => {
    for (const offset of ["+11:00", "+10:30"]) {
      const input = { operation: "round", date: `2026-04-05T01:45:00${offset}`, timeZone: "Australia/Lord_Howe", unit: "hour" } as const;
      assert.equal(result({ ...input, mode: "up" }), "2026-04-05T02:00:00.000+10:30");
    }
  });

  it("rounds a repeated half hour to the nearest clock hour, with a tie going up", () => {
    const input = { operation: "round", timeZone: "Australia/Lord_Howe", unit: "hour", mode: "nearest" } as const;
    // 01:45+11:00 is 45 minutes from both 01:00+11:00 and 01:30+10:30, so the tie goes to the later boundary.
    assert.equal(result({ ...input, date: "2026-04-05T01:45:00+11:00" }), "2026-04-05T02:00:00.000+10:30");
    // 01:45+10:30 is 15 minutes from the next clock hour.
    assert.equal(result({ ...input, date: "2026-04-05T01:45:00+10:30" }), "2026-04-05T02:00:00.000+10:30");
  });

  it("rounds up from before the repeated half hour to the next clock hour", () => {
    assert.equal(
      result({ operation: "round", date: "2026-04-05T01:15:00+11:00", timeZone: "Australia/Lord_Howe", unit: "hour", mode: "up" }),
      "2026-04-05T02:00:00.000+10:30",
    );
  });

  it("rounds to clock hours across a 30 minute change", () => {
    const after = { operation: "round", date: "2026-10-03T15:40:00Z", timeZone: "Australia/Lord_Howe", unit: "hour" } as const;
    assert.equal(result(after), "2026-10-04T02:30:00.000+11:00");
    assert.equal(result({ ...after, mode: "up" }), "2026-10-04T03:00:00.000+11:00");
    assert.equal(result({ ...after, date: "2026-10-03T15:20:00Z", mode: "up" }), "2026-10-04T02:30:00.000+11:00");
  });

  it("starts weeks on Monday and quarters on their first month, in timeZone", () => {
    assert.equal(result({ operation: "round", date, unit: "week" }), "2026-11-30T00:00:00.000Z");
    assert.equal(result({ operation: "round", date: "2026-11-15T10:00:00Z", unit: "quarter", timeZone: "Europe/Paris" }), "2026-10-01T00:00:00.000+02:00");
    assert.equal(result({ operation: "round", date, unit: "day", mode: "up", timeZone: "Asia/Kolkata" }), "2026-12-07T00:00:00.000+05:30");
  });
});

it("preserves the second repeated hour when adding zero days", () => {
  assert.equal(result({ operation: "add", date: "2026-11-01T01:30:00-05:00", timeZone: "America/New_York", unit: "day", amount: 0 }), "2026-11-01T01:30:00.000-05:00");
});
