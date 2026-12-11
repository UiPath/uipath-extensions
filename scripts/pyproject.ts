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
