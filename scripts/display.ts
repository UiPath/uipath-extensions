import type { Run } from "./exec.ts";
import { oneLine, PATTERNS } from "./patterns.ts";

export const MANIFEST_FILE = "uipath-extensions.json";
export const MAX_MANIFEST_BYTES = 65_536;
export const MAX_LABEL_LENGTH = 40;
export const MAX_DESCRIPTION_LENGTH = 200;
export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;

export const compactJson = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16)}`,
  );

const TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const COLOR_KEYS = ["iconBackground", "iconBackgroundDark", "iconColor"];
const TEXT_KEYS = ["label", "description"];
const DISPLAY_KEYS = [...TEXT_KEYS, "tags", ...COLOR_KEYS, "icon"];
const CONTENT_PREFIX = "content/";

interface DisplayIcon {
  path: string;
  sha256: string;
}

export interface Display {
  label: string;
  description: string;
  tags: string[];
  iconBackground?: string;
  iconBackgroundDark?: string;
  iconColor?: string;
  icon?: DisplayIcon;
}

export const iconPath = (node: string, version: string): string =>
  `icons/${node}/${version}.png`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textProblem(
  field: string,
  value: unknown,
  max: number,
): string | undefined {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    return `${field} must be 1 to ${max} characters`;
  }
  return /[<>]/.test(value)
    ? `${field} must not contain "<" or ">"`
    : undefined;
}

export function displayShape(value: unknown): string[] {
  if (!isRecord(value)) return ["display must be an object"];
  const problems = Object.keys(value)
    .filter((key) => !DISPLAY_KEYS.includes(key))
    .map((key) => `display has the unexpected key ${JSON.stringify(key)}`);
  for (const problem of [
    textProblem("display.label", value.label, MAX_LABEL_LENGTH),
    textProblem(
      "display.description",
      value.description,
      MAX_DESCRIPTION_LENGTH,
    ),
  ]) {
    if (problem !== undefined) problems.push(problem);
  }
  for (const key of COLOR_KEYS) {
    const color = value[key];
    if (
      Object.hasOwn(value, key) &&
      !(typeof color === "string" && COLOR.test(color))
    ) {
      problems.push(`display.${key} must be a #RRGGBB color`);
    }
  }
  if (Object.hasOwn(value, "icon")) {
    const { icon } = value;
    if (
      !isRecord(icon) ||
      Object.keys(icon).sort().join() !== "path,sha256" ||
      typeof icon.path !== "string" ||
      icon.path === "" ||
      typeof icon.sha256 !== "string" ||
      !PATTERNS.sha256.test(icon.sha256)
    ) {
      problems.push(
        "display.icon must be an object with a path and a sha256 and no other key",
      );
    }
  }
  const { tags } = value;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS) {
    problems.push(`display.tags must be an array of at most ${MAX_TAGS} items`);
    return problems;
  }
  tags.forEach((tag, index) => {
    if (
      typeof tag !== "string" ||
      tag.length > MAX_TAG_LENGTH ||
      !TAG.test(tag)
    ) {
      problems.push(
        `display.tags[${index}] must be 1 to ${MAX_TAG_LENGTH} characters of lowercase letters, digits and single hyphens`,
      );
    }
  });
  return problems;
}

export function displayFromManifest(
  manifest: Record<string, unknown>,
): Display | undefined {
  if (!Object.hasOwn(manifest, "display")) return undefined;
  const { display } = manifest;
  const candidate: unknown = isRecord(display)
    ? {
        label: display.label,
        description: display.description,
        tags: manifest.tags === undefined ? [] : manifest.tags,
        ...Object.fromEntries(
          COLOR_KEYS.filter((key) => display[key] !== undefined).map((key) => [
            key,
            display[key],
          ]),
        ),
      }
    : display;
  const [problem] = displayShape(candidate);
  if (problem !== undefined) {
    throw new Error(`${MANIFEST_FILE} display is invalid: ${problem}`);
  }
  return candidate as Display;
}

export class UnreadableNupkgError extends Error {
  constructor(message: string) {
    super(`cannot read the nupkg, ${message}`);
    this.name = "UnreadableNupkgError";
  }
}

export async function readNupkgEntry(
  nupkgPath: string,
  file: string,
  optional = false,
): Promise<Uint8Array | undefined> {
  // Loaded here so that the scripts that never read a nupkg do not load the gate library.
  const { PackedArchiveError, readPackedEntries } = await import(
    "@uipath/uipath-extensions-gates"
  );
  let packed: Record<string, Uint8Array>;
  try {
    packed = await readPackedEntries(nupkgPath);
  } catch (error) {
    if (!(error instanceof PackedArchiveError)) throw error;
    throw new UnreadableNupkgError(error.message);
  }
  const names = Object.keys(packed).filter(
    (name) => name === file || name === CONTENT_PREFIX + file,
  );
  const [name] = names;
  if (optional && names.length === 0) return undefined;
  const bytes = name === undefined ? undefined : packed[name];
  if (names.length !== 1 || bytes === undefined) {
    throw new Error(
      `the nupkg must hold exactly one ${file}, found ${names.length}`,
    );
  }
  return bytes;
}

export async function readNupkgJson(
  nupkgPath: string,
  file: string,
  optional = false,
): Promise<Record<string, unknown> | undefined> {
  const bytes = await readNupkgEntry(nupkgPath, file, optional);
  if (bytes === undefined) return undefined;
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw new Error(`${file} is larger than ${MAX_MANIFEST_BYTES} bytes`);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    throw new Error(
      `${file} is not valid JSON: ${oneLine((error as Error).message, 120)}`,
    );
  }
  if (!isRecord(value)) {
    throw new Error(`${file} must be a JSON object`);
  }
  return value;
}

// The build repo still passes run; it can go once that caller changes.
export async function readNupkgManifest(
  _run: Run,
  nupkgPath: string,
): Promise<Record<string, unknown>> {
  return (await readNupkgJson(nupkgPath, MANIFEST_FILE)) as Record<
    string,
    unknown
  >;
}
