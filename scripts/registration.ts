import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import type { IndexReader } from "./library.ts";
import {
  flatPathOf,
  isKindFolder,
  NODE_FOLDER_RULE,
  parseNodePath,
} from "./node-path.ts";
import { REGISTRATION_FILE } from "./patterns.ts";
import { type Layout, publisherTier } from "./validate-registration.ts";
import { precedenceKey } from "./versions.ts";

export interface SourceRegistration {
  id: string;
  package: string;
  security_contact: string;
  deprecated?: null;
  kind?: "function" | "agent" | "connector";
  repo?: string;
  tier?: Tier;
  repo_id?: number;
  owner_id?: number;
  maintainers?: { login: string; id: number }[];
  approved: {
    version: string;
    status: string;
    status_reason: string | null;
    status_date: string;
    sha256?: string;
    surface_hash?: string;
    source_digest?: string;
    review?: string;
  }[];
}

export type Tier = "uipath" | "community";

export type Files = Map<string, string>;

export function tierOf(
  registration: { id?: unknown; tier?: Tier | undefined },
  layout: Layout,
): Tier | undefined {
  if (layout === "flat") return registration.tier;
  if (typeof registration.id !== "string") return undefined;
  const tier = publisherTier(registration.id);
  return registration.tier === undefined || registration.tier === tier
    ? tier
    : undefined;
}

const YAML_EXTENSION = /\.ya?ml$/i;
const PUBLISHER_DEPTH = 1;

async function readFolder(
  root: string,
  path: string,
  into: Files,
): Promise<void> {
  const entries = await readdir(join(root, path), { withFileTypes: true });
  const registration = entries.find(
    (entry) => entry.name === REGISTRATION_FILE,
  );
  if (!registration?.isFile()) {
    throw new Error(`${path} has no ${REGISTRATION_FILE} file`);
  }
  const file = `${path}/${REGISTRATION_FILE}`;
  into.set(file, await readFile(join(root, file), "utf8"));
}

async function readNodeSlots(
  root: string,
  dir: string,
  into: Files,
): Promise<void> {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      throw new Error(`${path} must not be a symlink`);
    }
    if (entry.isDirectory()) {
      await readFolder(root, path, into);
    } else if (entry.isFile() && YAML_EXTENSION.test(entry.name)) {
      throw new Error(`${path} is not in a node folder`);
    }
  }
}

async function walk(
  root: string,
  dir: string,
  depth: number,
  into: Files,
): Promise<void> {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (depth === PUBLISHER_DEPTH && entry.isSymbolicLink()) {
      throw new Error(`${path} must not be a symlink`);
    }
    if (entry.isDirectory()) {
      if (depth !== PUBLISHER_DEPTH) await walk(root, path, depth + 1, into);
      else if (isKindFolder(entry.name)) await readNodeSlots(root, path, into);
      else {
        throw new Error(
          `${path}/ is not in a kind folder. A node folder is ${NODE_FOLDER_RULE}`,
        );
      }
    } else if (entry.isFile() && YAML_EXTENSION.test(entry.name)) {
      if (!entry.name.endsWith(".yaml")) {
        throw new Error(`${path} must use the lower case .yaml extension`);
      }
      into.set(path, await readFile(join(root, path), "utf8"));
    }
  }
}

function rejectBothLayouts(files: Files): void {
  for (const path of files.keys()) {
    const node = parseNodePath(path);
    if (node?.file !== REGISTRATION_FILE) continue;
    const flat = flatPathOf(node);
    if (files.has(flat)) {
      throw new Error(
        `${flat} and ${node.folder}/ both exist, a node uses one layout`,
      );
    }
  }
}

export async function readNodeFiles(root: string): Promise<Files> {
  const files: Files = new Map();
  await walk(root, "nodes", 0, files).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  rejectBothLayouts(files);
  return files;
}

export function changedPaths(base: Files, head: Files): string[] {
  return [...new Set([...base.keys(), ...head.keys()])]
    .filter((path) => base.get(path) !== head.get(path))
    .sort();
}

export const asSourceRegistration = (text: string): SourceRegistration =>
  parse(text) as SourceRegistration;

const STATUS_ORDER = ["listed", "yanked", "blocked"];
const LOCKED_ENTRY_FIELDS = [
  "version",
  "sha256",
  "surface_hash",
  "source_digest",
  "review",
] as const;

export function sourceLockProblems(
  head: SourceRegistration,
  base: SourceRegistration | undefined,
  baseLayout: Layout,
): string[] {
  const problems: string[] = [];
  if (base) {
    for (const key of ["id", "package"] as const) {
      if (head[key] !== base[key]) {
        problems.push(`${key} cannot change in this pull request`);
      }
    }
    if (tierOf(head, "folder") !== tierOf(base, baseLayout)) {
      problems.push("tier cannot change in this pull request");
    }
    if (
      base.repo !== undefined &&
      head.repo !== undefined &&
      head.repo !== base.repo
    ) {
      problems.push("repo cannot change in this pull request");
    }
    for (const key of ["repo_id", "owner_id"] as const) {
      if (base[key] !== undefined && head[key] !== base[key]) {
        problems.push(`${key} cannot change in this pull request`);
      }
    }
    if (
      (base.maintainers ?? []).length > 0 &&
      (head.maintainers ?? []).length === 0
    ) {
      problems.push("maintainers cannot be removed in this pull request");
    }
  }
  if (base && base.approved.length > 0 && head.kind !== base.kind) {
    problems.push("kind cannot change in this pull request");
  }
  const earlier = base?.approved ?? [];
  earlier.forEach((was, index) => {
    const now = head.approved[index];
    if (now?.version !== was.version) {
      problems.push(
        `the approved list must keep ${was.version} at position ${index + 1}`,
      );
      return;
    }
    for (const key of LOCKED_ENTRY_FIELDS) {
      if (now[key] !== was[key]) {
        problems.push(`${was.version}: ${key} cannot change`);
      }
    }
    if (now.status === was.status) {
      for (const key of ["status_reason", "status_date"] as const) {
        if (now[key] !== was[key]) {
          problems.push(
            `${was.version}: ${key} cannot change while the status stays ${was.status}`,
          );
        }
      }
    }
    if (STATUS_ORDER.indexOf(now.status) < STATUS_ORDER.indexOf(was.status)) {
      problems.push(
        `${was.version}: status cannot go from ${was.status} back to ${now.status}`,
      );
    }
  });
  for (const added of head.approved.slice(earlier.length)) {
    if (added.status !== "listed") {
      problems.push(`${added.version} is a new entry and must be listed`);
    }
  }
  const keys = head.approved.map((entry) => precedenceKey(entry.version));
  const twin = keys.find((key, index) => keys.indexOf(key) !== index);
  if (twin !== undefined) {
    problems.push(
      `versions differing only in case or build metadata (${twin})`,
    );
  }
  return problems;
}

export function indexReader(files: Files): IndexReader {
  const registrations = [...files.values()].map(asSourceRegistration);
  const ids = registrations.map((r) => r.id);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate !== undefined) {
    throw new Error(`duplicate registration id ${duplicate}`);
  }
  return {
    kind: "index",
    async existingNames() {
      return registrations.map((r) => r.id);
    },
    async registration(id) {
      const found = registrations.find((r) => r.id === id);
      if (
        !found ||
        (found.repo_id === undefined && found.owner_id === undefined)
      ) {
        return undefined;
      }
      return { repoId: found.repo_id, ownerId: found.owner_id };
    },
  };
}
