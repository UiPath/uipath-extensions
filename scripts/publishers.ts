import { type Dirent, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { UIPATH_PUBLISHER } from "./validate-registration.ts";
import { ordinal } from "./versions.ts";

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

const FOLDER = "publishers";
const PUBLISHER_FILE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.yaml$/;

export async function readPublishers(
  root: string,
): Promise<{ publishers: Map<string, Publisher>; problems: string[] }> {
  const publishers = new Map<string, Publisher>();
  const problems: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(join(root, FOLDER), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { publishers, problems };
  }
  entries.sort((a, b) => ordinal(a.name, b.name));
  for (const entry of entries) {
    const path = `${FOLDER}/${entry.name}`;
    const publisher = PUBLISHER_FILE.exec(entry.name)?.[1];
    if (publisher === undefined || !entry.isFile()) {
      problems.push(
        `${path} is not a publisher file, expected ${FOLDER}/<publisher>.yaml`,
      );
      continue;
    }
    const parsed = parsePublisher(
      await readFile(join(root, path), "utf8"),
      publisher,
    );
    if ("problems" in parsed) {
      problems.push(...parsed.problems.map((problem) => `${path}: ${problem}`));
    } else {
      publishers.set(publisher, parsed.publisher);
    }
  }
  return { publishers, problems };
}
