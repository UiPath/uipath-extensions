import { ordinal } from "./versions.ts";

export const ACTIVITIES_FILE = "app/element/v4/activities.json";
export const MAX_ACTIVITIES = 200;
export const MAX_ACTIVITY_NAMES = 100;
export const MAX_NAME_LENGTH = 100;
export const MAX_DISPLAY_NAME_LENGTH = 80;
export const MAX_ACTIVITY_DESCRIPTION_LENGTH = 300;

export interface Activity {
  name: string;
  display_name: string;
  description: string;
  trigger: boolean;
}

const CONTROL = /[\p{Cc}\u{2028}\u{2029}]+/gu;
const FORMAT = /(?![\u{200C}\u{200D}])\p{Cf}/gu;
const EDGE = /^[\s\u{200C}\u{200D}]+|[\s\u{200C}\u{200D}]+$/gu;
const HAS_HIDDEN = /[\p{Cc}\p{Cf}\u{2028}\u{2029}]/u;
const ACTIVITY_KEYS = ["name", "display_name", "description", "trigger"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clean = (value: string, max: number): string => {
  const text = value
    .replace(CONTROL, " ")
    .replace(FORMAT, "")
    .replace(/\s+/g, " ")
    .replace(EDGE, "");
  return Array.from(text).slice(0, max).join("").replace(EDGE, "");
};

const byDisplayName = (a: Activity, b: Activity): number =>
  ordinal(a.display_name, b.display_name) || ordinal(a.name, b.name);

function itemProblem(item: unknown, at: string): string | undefined {
  if (!isRecord(item)) return `${at} must be an object`;
  for (const key of ["name", "displayName", "description"]) {
    if (item[key] !== undefined && typeof item[key] !== "string") {
      return `${at}.${key} must be a string`;
    }
    if (typeof item[key] === "string" && /[<>]/.test(item[key])) {
      return `${at}.${key} must not contain "<" or ">"`;
    }
  }
  if (item.isTrigger !== undefined && typeof item.isTrigger !== "boolean") {
    return `${at}.isTrigger must be true or false`;
  }
  if (typeof item.name === "string") {
    const name = item.name.trim();
    if (name !== item.name || HAS_HIDDEN.test(name)) {
      return `${at}.name must have no outer space or hidden characters`;
    }
    if (name.length > MAX_NAME_LENGTH) {
      return `${at}.name must be at most ${MAX_NAME_LENGTH} characters`;
    }
  }
  return undefined;
}

export function activitiesFrom(text: string): Activity[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${ACTIVITIES_FILE} is not valid JSON`);
  }
  if (!Array.isArray(raw)) throw new Error(`${ACTIVITIES_FILE} must be a list`);
  if (raw.length > MAX_ACTIVITIES) {
    throw new Error(
      `${ACTIVITIES_FILE} lists ${raw.length} activities, over the cap of ${MAX_ACTIVITIES}`,
    );
  }
  const activities: Activity[] = [];
  for (const [index, item] of raw.entries()) {
    const problem = itemProblem(item, `${ACTIVITIES_FILE}[${index}]`);
    if (problem) throw new Error(problem);
    const { name, displayName, description, isTrigger } = item as Record<
      string,
      unknown
    >;
    if (typeof name !== "string" || name === "") continue;
    const display =
      typeof displayName === "string"
        ? clean(displayName, MAX_DISPLAY_NAME_LENGTH)
        : "";
    if (display === "") continue;
    activities.push({
      name,
      display_name: display,
      description:
        typeof description === "string"
          ? clean(description, MAX_ACTIVITY_DESCRIPTION_LENGTH)
          : "",
      trigger: isTrigger === true,
    });
  }
  return activities.sort(byDisplayName);
}

export function activitiesShape(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_ACTIVITIES) {
    return [`activities must be a list of at most ${MAX_ACTIVITIES} items`];
  }
  const problems: string[] = [];
  let previous: Activity | undefined;
  value.forEach((item, index) => {
    const at = `activities[${index}]`;
    if (
      !isRecord(item) ||
      Object.keys(item).sort().join() !== [...ACTIVITY_KEYS].sort().join() ||
      typeof item.name !== "string" ||
      item.name === "" ||
      item.name !== item.name.trim() ||
      HAS_HIDDEN.test(item.name) ||
      item.name.length > MAX_NAME_LENGTH ||
      typeof item.display_name !== "string" ||
      item.display_name === "" ||
      item.display_name !== clean(item.display_name, MAX_DISPLAY_NAME_LENGTH) ||
      typeof item.description !== "string" ||
      item.description !==
        clean(item.description, MAX_ACTIVITY_DESCRIPTION_LENGTH) ||
      /[<>]/.test(item.name + item.display_name + item.description) ||
      typeof item.trigger !== "boolean"
    ) {
      problems.push(`${at} is not a clean activity`);
      return;
    }
    const current = item as unknown as Activity;
    if (previous !== undefined && byDisplayName(previous, current) > 0) {
      problems.push(`${at} is out of display_name order`);
    }
    previous = current;
  });
  return problems;
}

export function activityNames(activities: readonly Activity[]): string[] {
  const names = [
    ...activities.filter((a) => !a.trigger),
    ...activities.filter((a) => a.trigger),
  ].map((a) => a.display_name);
  return [...new Set(names)].slice(0, MAX_ACTIVITY_NAMES);
}
