import { offsetOf, partsIn, utc } from "./_time.ts";

const TOKEN = /'(?:[^']|'')*'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|m|ss|s|SSS|a|ZZ|z/g;

export function checkLocale(locale: string): string {
  try {
    const [canonical] = Intl.getCanonicalLocales(locale);
    if (canonical === undefined) throw new RangeError("empty");
    return canonical;
  } catch {
    throw new Error(`"${locale}" is not a valid BCP 47 language tag, such as en-US, de-DE or fr.`);
  }
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function offsetText(ms: number, zone: string): string {
  const offset = offsetOf(ms, zone);
  const seconds = Math.abs(offset) / 1000;
  const text = `${offset < 0 ? "-" : "+"}${pad(Math.floor(seconds / 3600), 2)}:${pad(Math.floor(seconds / 60) % 60, 2)}`;
  return seconds % 60 === 0 ? text : `${text}:${pad(seconds % 60, 2)}`;
}

// ISO 8601 offsets carry no seconds, so a historical offset such as +00:19:32 is written in UTC instead.
export function isoText(ms: number, zone: string): string {
  if (offsetOf(ms, zone) % 60_000 !== 0) return new Date(ms).toISOString();
  const p = partsIn(ms, zone);
  const offset = offsetText(ms, zone);
  return (
    `${pad(p.year, 4)}-${pad(p.month, 2)}-${pad(p.day, 2)}T${pad(p.hour, 2)}:${pad(p.minute, 2)}:${pad(p.second, 2)}` +
    `.${pad(p.millisecond, 3)}${offset === "+00:00" ? "Z" : offset}`
  );
}

function name(locale: string, options: Intl.DateTimeFormatOptions, ms: number): string {
  return new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", timeZone: "UTC" }).format(ms);
}

export function formatDate(ms: number, pattern: string, zone: string, locale: string): string {
  if (pattern === "" || pattern === "iso") return isoText(ms, zone);
  if (pattern === "unix") return String(Math.floor(ms / 1000));
  if (pattern === "unixMs") return String(ms);
  const p = partsIn(ms, zone);
  const day = utc(p.year, p.month, p.day, 12);
  return pattern.replace(TOKEN, (token) => {
    switch (token) {
      case "yyyy":
        return pad(p.year, 4);
      case "yy":
        return pad(p.year % 100, 2);
      case "MMMM":
        return name(locale, { month: "long" }, day);
      case "MMM":
        return name(locale, { month: "short" }, day);
      case "MM":
        return pad(p.month, 2);
      case "M":
        return String(p.month);
      case "dd":
        return pad(p.day, 2);
      case "d":
        return String(p.day);
      case "EEEE":
        return name(locale, { weekday: "long" }, day);
      case "EEE":
        return name(locale, { weekday: "short" }, day);
      case "HH":
        return pad(p.hour, 2);
      case "H":
        return String(p.hour);
      case "hh":
        return pad(p.hour % 12 || 12, 2);
      case "h":
        return String(p.hour % 12 || 12);
      case "mm":
        return pad(p.minute, 2);
      case "m":
        return String(p.minute);
      case "ss":
        return pad(p.second, 2);
      case "s":
        return String(p.second);
      case "SSS":
        return pad(p.millisecond, 3);
      case "a":
        return (
          new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true, calendar: "gregory", timeZone: "UTC" })
            .formatToParts(utc(2000, 1, 1, p.hour))
            .find((part) => part.type === "dayPeriod")?.value ?? (p.hour < 12 ? "AM" : "PM")
        );
      case "ZZ":
        return offsetText(ms, zone);
      case "z":
        return zone;
      default:
        return token === "''" ? "'" : token.slice(1, -1).replace(/''/g, "'");
    }
  });
}
