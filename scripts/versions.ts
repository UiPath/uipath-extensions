import { readFileSync } from "node:fs";

const schema = JSON.parse(
  readFileSync(
    new URL("../schemas/registration.schema.json", import.meta.url),
    "utf8",
  ),
);

const SEMVER = new RegExp(
  schema.properties.approved.items.properties.version.pattern as string,
);

export interface Version {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseVersion(text: string): Version | undefined {
  const match = SEMVER.exec(text);
  if (!match) return undefined;
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined;
  return {
    major: major as number,
    minor: minor as number,
    patch: patch as number,
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

export const isVersion = (text: unknown): text is string =>
  typeof text === "string" && parseVersion(text) !== undefined;

// NuGet compares versions without case, so 1.0.0-RC.1 and 1.0.0-rc.1 are one package.
export const precedenceKey = (version: string): string =>
  (version.split("+")[0] ?? version).toLowerCase();

export function ordinal(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareIdentifier(a: string, b: string): number {
  const numeric = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (numeric[0] && numeric[1]) {
    const [x, y] = [BigInt(a), BigInt(b)];
    if (x === y) return 0;
    return x < y ? -1 : 1;
  }
  if (numeric[0]) return -1;
  if (numeric[1]) return 1;
  return ordinal(a.toLowerCase(), b.toLowerCase());
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  for (const key of ["major", "minor", "patch"] as const) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  if (x.prerelease.length === 0 || y.prerelease.length === 0) {
    return y.prerelease.length - x.prerelease.length;
  }
  const shared = Math.min(x.prerelease.length, y.prerelease.length);
  for (let i = 0; i < shared; i++) {
    const order = compareIdentifier(
      x.prerelease[i] as string,
      y.prerelease[i] as string,
    );
    if (order !== 0) return order;
  }
  return x.prerelease.length - y.prerelease.length;
}
