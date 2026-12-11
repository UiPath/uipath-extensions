import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { parseVersion } from "./versions.ts";

const schema = JSON.parse(
  readFileSync(
    new URL("../schemas/registration.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);
const validateSchema = ajv.compile(schema);

const flatRequirements = {
  type: "object",
  required: ["repo", "tier"],
  properties: {
    repo: {},
    tier: {},
  },
};
const validateFlat = ajv.compile(flatRequirements);

export type Layout = "flat" | "folder";

export const UIPATH_PUBLISHER = "uipath";

export const publisherTier = (id: string): "uipath" | "community" =>
  id.split("/")[0] === UIPATH_PUBLISHER ? "uipath" : "community";

interface Registration {
  id: string;
  package: string;
  tier?: string;
  maintainers?: { login: string; id: number }[];
  approved: { version: string }[];
}

const describe = (errors: typeof validateSchema.errors): string[] =>
  (errors ?? []).map(
    (error) => `${error.instancePath || "/"} ${error.message}`,
  );

export function validateRegistration(
  text: string,
  layout: Layout = "flat",
): string[] {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return [`not valid YAML: ${(error as Error).message}`];
  }
  if (!validateSchema(data)) return describe(validateSchema.errors);
  if (layout === "flat" && !validateFlat(data)) {
    return describe(validateFlat.errors);
  }
  const registration = data as Registration;
  const problems: string[] = [];
  const expectedPackage = `uipath-extensions.${registration.id.replace("/", ".")}`;
  if (registration.package !== expectedPackage) {
    problems.push(
      `package must be ${expectedPackage} for id ${registration.id}`,
    );
  }
  if (layout === "folder" && registration.tier !== undefined) {
    const expected = publisherTier(registration.id);
    if (registration.tier !== expected) {
      problems.push(
        `tier must be ${expected} for id ${registration.id}, because only nodes/${UIPATH_PUBLISHER}/ holds tier uipath`,
      );
    }
  }
  const seen = new Set<string>();
  for (const entry of registration.approved) {
    if (seen.has(entry.version)) {
      problems.push(`duplicate approved version ${entry.version}`);
    }
    seen.add(entry.version);
    if (parseVersion(entry.version) === undefined) {
      problems.push(`version "${entry.version}" is out of range`);
    }
  }
  const logins = new Set<string>();
  const ids = new Set<number>();
  for (const { login, id } of registration.maintainers ?? []) {
    if (logins.has(login)) problems.push(`duplicate maintainer login ${login}`);
    if (ids.has(id)) problems.push(`duplicate maintainer id ${id}`);
    logins.add(login);
    ids.add(id);
  }
  return problems;
}
