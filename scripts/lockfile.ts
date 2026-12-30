import { readdir } from "node:fs/promises";
import { join } from "node:path";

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
    // npm treats any truthy link as a symlink, so one spelling is not enough
    if (entry.link) {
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

// Every package folder under `modules`, and every node_modules folder anywhere below a package:
// npm installs only directly under a package, so a deeper one came from inside a tarball.
async function installedPaths(dir: string, modules: string): Promise<string[]> {
  const entries = await readdir(join(dir, modules), {
    withFileTypes: true,
  }).catch(() => []);
  const paths: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const path = `${modules}/${entry.name}`;
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      paths.push(...(await installedPaths(dir, path)));
      continue;
    }
    paths.push(path);
    if (entry.isDirectory()) paths.push(...(await nestedModules(dir, path)));
  }
  return paths;
}

async function nestedModules(dir: string, folder: string): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(join(dir, folder), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const path = `${folder}/${entry.name}`;
    paths.push(
      ...(entry.name === "node_modules"
        ? await installedPaths(dir, path)
        : await nestedModules(dir, path)),
    );
  }
  return paths;
}

// Run after npm ci: a package folder that the lockfile does not list came from somewhere the lockfile checks never saw.
export async function installedTreeProblems(
  dir: string,
  lockfile: unknown,
): Promise<string[]> {
  const packages = isRecord(lockfile) ? lockfile.packages : undefined;
  const listed = isRecord(packages) ? packages : {};
  return (await installedPaths(dir, "node_modules"))
    .filter((path) => !(path in listed))
    .map((path) => `${path} is installed but the lockfile does not list it`);
}
