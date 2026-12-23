import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { UIPATH_PUBLISHER } from "./validate-registration.ts";

export interface Publisher {
  id: string;
  display_name: string;
  url?: string;
  github: { type: "org" | "user"; login: string; id: number };
  verified: { status: "verified" | "revoked"; domain?: string; date: string };
  members: { login: string; id: number }[];
  security_contact: string;
}

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);
const validateSchema = ajv.compile<Publisher>(
  JSON.parse(
    readFileSync(
      new URL("../schemas/publisher.schema.json", import.meta.url),
      "utf8",
    ),
  ),
);

export const publisherPathOf = (publisher: string): string =>
  `publishers/${publisher}.yaml`;

function repeatedMembers(members: Publisher["members"]): string[] {
  const problems: string[] = [];
  const logins = new Set<string>();
  const ids = new Set<number>();
  for (const { login, id } of members) {
    if (logins.has(login)) problems.push(`duplicate member login ${login}`);
    if (ids.has(id)) problems.push(`duplicate member id ${id}`);
    logins.add(login);
    ids.add(id);
  }
  return problems;
}

export function parsePublisher(
  text: string,
  publisher: string,
): { publisher: Publisher } | { problems: string[] } {
  if (publisher === UIPATH_PUBLISHER) {
    return {
      problems: [
        `${UIPATH_PUBLISHER} needs no publisher file, because nodes/${UIPATH_PUBLISHER}/ already has tier uipath`,
      ],
    };
  }
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { problems: [`not valid YAML: ${(error as Error).message}`] };
  }
  if (!validateSchema(data)) {
    return {
      problems: (validateSchema.errors ?? []).map(
        (error) => `${error.instancePath || "/"} ${error.message}`,
      ),
    };
  }
  if (data.id !== publisher) {
    return {
      problems: [`id ${data.id} differs from the file name ${publisher}`],
    };
  }
  const problems = repeatedMembers(data.members);
  return problems.length > 0 ? { problems } : { publisher: data };
}
