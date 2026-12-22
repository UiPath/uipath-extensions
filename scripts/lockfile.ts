export const NPM_REGISTRY = "https://registry.npmjs.org/";
const NODE_MODULES = "node_modules/";

const packageName = (path: string): string | undefined => {
  const at = `/${path}`.lastIndexOf(`/${NODE_MODULES}`);
  return at === -1 ? undefined : path.slice(at + NODE_MODULES.length);
};

const DIGEST =
  "(?:sha1-[A-Za-z0-9+/]{27}=|sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)";
const INTEGRITY = new RegExp(`^${DIGEST}(?: ${DIGEST})*$`);

const LOADS_UNLISTED_PACKAGES = [
  "hasShrinkwrap",
  "_hasShrinkwrap",
  "bundleDependencies",
  "bundledDependencies",
];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// tests/fixtures/lockfile/resolved.json is the gate library's table, and this check must agree with it.
// An inBundle flag exempts nothing: npm ci installs such an entry from the registry with no hash check.
export function checkLockfileUrls(lockfile: unknown): string[] {
  const packages = isRecord(lockfile) ? lockfile.packages : undefined;
  if (!isRecord(packages)) return ["the lockfile has no packages object"];
  const problems: string[] = [];
  for (const [path, raw] of Object.entries(packages)) {
    if (path === "") continue;
    const entry = isRecord(raw) ? raw : {};
    const label = `${packageName(path) ?? path}@${typeof entry.version === "string" ? entry.version : "?"}`;
    if (entry.link === true) {
      problems.push(`${label}: is a link, not a registry package`);
    }
    for (const key of LOADS_UNLISTED_PACKAGES) {
      if (key in entry) {
        problems.push(
          `${label}: ${key} makes npm install packages that the lockfile does not list`,
        );
      }
    }
    if (
      typeof entry.resolved !== "string" ||
      !entry.resolved.startsWith(NPM_REGISTRY)
    ) {
      problems.push(
        `${label}: resolved is not under ${NPM_REGISTRY} (${path})`,
      );
    }
    if (
      typeof entry.integrity !== "string" ||
      !INTEGRITY.test(entry.integrity)
    ) {
      problems.push(`${label}: has no integrity hash`);
    }
  }
  return problems;
}

const SHA512 = /(?:^| )sha512-[A-Za-z0-9+/]{86}==(?: |$)/;

// The gate library still accepts a lone sha1, which is too weak to pin a tarball.
// npm writes sha512 for every npmjs package, so the index asks for it on top of checkLockfileUrls.
export function checkLockfileSha512(lockfile: unknown): string[] {
  const packages = isRecord(lockfile) ? lockfile.packages : undefined;
  if (!isRecord(packages)) return ["the lockfile has no packages object"];
  const problems: string[] = [];
  for (const [path, raw] of Object.entries(packages)) {
    if (path === "") continue;
    const entry = isRecord(raw) ? raw : {};
    if (typeof entry.integrity !== "string" || SHA512.test(entry.integrity)) {
      continue;
    }
    const version = typeof entry.version === "string" ? entry.version : "?";
    problems.push(
      `${packageName(path) ?? path}@${version}: integrity has no sha512 digest`,
    );
  }
  return problems;
}

export function checkLockfileTarballs(lockfile: unknown): string[] {
  const packages = isRecord(lockfile) ? lockfile.packages : undefined;
  if (!isRecord(packages)) return ["the lockfile has no packages object"];
  const problems: string[] = [];
  for (const [path, raw] of Object.entries(packages)) {
    const name = packageName(path);
    if (name === undefined) continue;
    const entry = isRecord(raw) ? raw : {};
    const version = typeof entry.version === "string" ? entry.version : "?";
    const file = `${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;
    if (entry.resolved !== `${NPM_REGISTRY}${name}/-/${file}`) {
      problems.push(
        `${name}@${version}: resolved is not the npmjs tarball of that package and version (${path})`,
      );
    }
  }
  return problems;
}
