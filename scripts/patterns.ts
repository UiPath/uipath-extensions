export const PATTERNS = {
  repo: /^[A-Za-z0-9][A-Za-z0-9._-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/,
  commit: /^[0-9a-f]{40}([0-9a-f]{24})?$/,
  sha256: /^[0-9a-f]{64}$/,
  login: /^[A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?$/,
  node: /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/,
  nodePath:
    /^nodes\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.yaml$/,
  version:
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/,
  number: /^[1-9][0-9]{0,8}$/,
} as const;

export type PatternName = keyof typeof PATTERNS;

export function check(
  name: PatternName,
  value: unknown,
  label: string = name,
): string {
  if (typeof value !== "string" || !PATTERNS[name].test(value)) {
    throw new Error(`invalid ${label} "${String(value).slice(0, 80)}"`);
  }
  return value;
}

export function oneLine(text: string, limit = 200): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\u{2028}\u{2029}]+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 3)}...` : flat;
}

export const SOURCE_LIMITS = {
  files: 500,
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
} as const;

export const REGISTRATION_FILE = "registration.yaml";

const FILE_NAME = "[A-Za-z0-9_-][A-Za-z0-9._-]*";
const glob = (dir: string, extension: string): RegExp =>
  new RegExp(`^${dir}(?:/${FILE_NAME})*/${FILE_NAME}\\.${extension}$`);

const CONNECTOR_SOURCE: readonly RegExp[] = [
  /^app\/element\/(?:element|element-metadata|webhook)\.json$/,
  /^app\/element\/image\.svg$/,
];

// TODO(connector-v3-cleanup): V3 resources and hook scripts. Delete with the V3 format.
const CONNECTOR_V3_SOURCE: readonly RegExp[] = [
  new RegExp(
    `^app/element/standard-resources/(?!.*\\.swagger(?:\\.unified)?\\.json$)${FILE_NAME}\\.json$`,
  ),
  glob("app/element/hooks", "js"),
  glob("app/element/event-hooks", "js"),
];

const CONNECTOR_V4_SOURCE: readonly RegExp[] = [
  /^app\/element\/v4\/activities\.json$/,
  /^app\/element\/v4\/objects\/[A-Za-z0-9_-]+\/metadata\.json$/,
  /^app\/element\/v4\/scripts\/[A-Za-z0-9_-]+\.js$/,
];

export const DEFAULT_ICON_ENTRY = "assets/icon.png";
export const ICON_ENTRY = /^assets\/[A-Za-z0-9_-]{1,64}\.png$/;

export function assetsProblem(paths: readonly string[]): string | undefined {
  const found = paths.filter((path) => path.startsWith("assets/")).length;
  return found > 1
    ? `only one file may sit under assets/, found ${found}`
    : undefined;
}

export const SOURCE_ALLOW_LIST: readonly RegExp[] = [
  /^(?:registration\.yaml|package\.json|package-lock\.json|uipath\.json|project\.uiproj)$/,
  /^(?:tsconfig\.json|tsconfig\.typecheck\.json|README\.md|LICENSE)$/,
  /^uipath-extensions\.json$/,
  /^\.env\.example$/,
  ICON_ENTRY,
  /^maestro\/connection\.ts$/,
  glob("functions", "ts"),
  glob("tests", "ts"),
  glob("fixtures", "json"),
  /^(?:pyproject\.toml|uv\.lock)$/,
  /^(?:entry-points\.json|bindings\.json|langgraph\.json)$/,
  /^maestro\/(?:connection|credential|attachment)\.py$/,
  new RegExp(`^${FILE_NAME}\\.py$`),
  glob("src", "py"),
  ...CONNECTOR_SOURCE,
  ...CONNECTOR_V3_SOURCE,
  ...CONNECTOR_V4_SOURCE,
];

const TOOLING = "repository tooling files are not part of a node";
const AGENT = "agent instruction files are not part of a node";

const REFUSED_AT_ANY_DEPTH: ReadonlyMap<string, string> = new Map([
  [".npmrc", "a node may not ship an .npmrc"],
  ["node_modules", "a node folder cannot carry node_modules"],
]);

const REFUSED_AT_ROOT: ReadonlyMap<string, string> = new Map([
  [".github", "a node folder cannot carry workflows"],
  [".gitignore", "a node folder cannot carry ignore rules"],
  ["biome.json", TOOLING],
  ["commitlint.config.mjs", TOOLING],
  ["agents.md", AGENT],
  ["claude.md", AGENT],
  ["docs", "a node folder cannot carry docs/"],
]);

export function sourceFileProblem(relative: string): string | undefined {
  const [root = "", ...rest] = relative.split("/");
  const shown = JSON.stringify(oneLine(relative, 80));
  const reason =
    REFUSED_AT_ROOT.get(root.toLowerCase()) ??
    [root, ...rest]
      .map((segment) => REFUSED_AT_ANY_DEPTH.get(segment.toLowerCase()))
      .find((found) => found !== undefined);
  if (reason) return `${shown} is refused, ${reason}`;
  if (!SOURCE_ALLOW_LIST.some((allowed) => allowed.test(relative))) {
    return `${shown} is not on the source file allow list`;
  }
  return undefined;
}
