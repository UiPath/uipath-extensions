import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { CONNECTOR_DIR, CONNECTOR_KEY } from "./pack-node.ts";
import { SOURCE_LIMITS } from "./patterns.ts";
import { UIPATH_PUBLISHER } from "./validate-registration.ts";

export { CONNECTOR_KEY };

const TOP = /^periodic-([^/]+)\//;
const MAX_FILE_BYTES = SOURCE_LIMITS.fileBytes;
const ELEMENT = `${CONNECTOR_DIR}/element.json`;

const KEY_PART = /^[a-z0-9]+$/;

// "uipath/websearch" -> "custom-community-websearch"
// "acme/websearch" -> "custom-community-websearch_acme"
export const connectorKeyFor = (node: string): string => {
  const parts = node.split("/");
  const [publisher, name] = parts;
  if (
    parts.length !== 2 ||
    !publisher ||
    !name ||
    !KEY_PART.test(publisher) ||
    !KEY_PART.test(name)
  ) {
    throw new Error(
      `the connector id ${JSON.stringify(node.slice(0, 80))} must be <publisher>/<name>, each part lowercase letters and digits only`,
    );
  }
  return publisher === UIPATH_PUBLISHER
    ? `custom-community-${name}`
    : `custom-community-${name}_${publisher}`;
};

export interface ConnectorZip {
  key: string;
  files: ReadonlyMap<string, Uint8Array>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readConnectorZip(
  bytes: Uint8Array,
  wanted: readonly string[] = [],
): ConnectorZip {
  const tops = new Set<string>();
  const files = new Map<string, Uint8Array>();
  const read = unzipSync(bytes, {
    filter: (entry) => {
      const top = TOP.exec(entry.name);
      tops.add(top?.[1] ?? "");
      const path = top ? entry.name.slice(top[0].length) : "";
      if (path !== ELEMENT && !wanted.includes(path)) return false;
      if (entry.originalSize > MAX_FILE_BYTES) {
        throw new Error(
          `${path} in the connector zip is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MiB`,
        );
      }
      return true;
    },
  });
  const [key] = tops;
  if (tops.size !== 1 || !key || !CONNECTOR_KEY.test(key)) {
    throw new Error(
      "the connector zip must hold one top folder periodic-<custom key>/",
    );
  }
  for (const [name, content] of Object.entries(read)) {
    files.set(name.slice(`periodic-${key}/`.length), content);
  }
  const element = files.get(ELEMENT);
  let parsed: unknown;
  try {
    parsed = element && JSON.parse(new TextDecoder().decode(element));
  } catch {}
  if (!isRecord(parsed) || parsed.key !== key) {
    throw new Error(
      `${ELEMENT} in the connector zip does not name the key ${key}`,
    );
  }
  return { key, files };
}

export async function readFolderKey(dir: string): Promise<string | undefined> {
  try {
    const element: unknown = JSON.parse(
      await readFile(join(dir, ELEMENT), "utf8"),
    );
    return isRecord(element) && typeof element.key === "string"
      ? element.key
      : undefined;
  } catch {
    return undefined;
  }
}
