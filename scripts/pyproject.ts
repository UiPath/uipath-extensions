import { parse } from "smol-toml";

export function pyprojectVersion(text: string): string | undefined {
  let data: Record<string, unknown>;
  try {
    data = parse(text);
  } catch {
    return undefined;
  }
  const project = data.project;
  if (typeof project !== "object" || project === null) return undefined;
  const { version } = project as Record<string, unknown>;
  return typeof version === "string" ? version : undefined;
}

const PYPI_INDEX = "https://pypi.org/simple";
const PYPI_FILES = "https://files.pythonhosted.org/";

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// uv sync fetches and builds what uv.lock names before any gate reads it, so every
// package must come from PyPI, and only the node itself may be a local source.
export function uvLockSourceProblems(text: string): string[] {
  let lock: Record<string, unknown>;
  try {
    lock = parse(text);
  } catch {
    return ["uv.lock is not valid TOML"];
  }
  const packages = Array.isArray(lock.package) ? lock.package : [];
  const problems: string[] = [];
  for (const raw of packages) {
    const pkg = isTable(raw) ? raw : {};
    const label = `${String(pkg.name)}@${String(pkg.version)}`;
    const source = isTable(pkg.source) ? pkg.source : {};
    const [kind, ...more] = Object.keys(source);
    const local =
      (kind === "virtual" || kind === "editable") && source[kind] === ".";
    if (
      more.length > 0 ||
      !(local || (kind === "registry" && source.registry === PYPI_INDEX))
    ) {
      problems.push(
        `${label}: source must be ${PYPI_INDEX}, found ${JSON.stringify(source)}`,
      );
    }
    const files = [pkg.sdist, ...(Array.isArray(pkg.wheels) ? pkg.wheels : [])];
    for (const file of files) {
      const url = isTable(file) ? file.url : undefined;
      if (
        url !== undefined &&
        !(typeof url === "string" && url.startsWith(PYPI_FILES))
      ) {
        problems.push(
          `${label}: file ${String(url)} is not under ${PYPI_FILES}`,
        );
      }
    }
  }
  return problems;
}
