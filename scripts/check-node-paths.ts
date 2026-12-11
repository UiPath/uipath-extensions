import type { Kind } from "./kind.ts";
import {
  isKindFolder,
  kindFolderProblem,
  NODE_FOLDER_RULE,
  parseNodeFolder,
  SEGMENT,
} from "./node-path.ts";

const PACKAGE_PREFIX = "uipath-extensions.";
const MAX_PACKAGE = 100;

const segmentProblem = (path: string, label: string, value: string) =>
  `${path}: ${label} "${value}" must be lowercase letters, digits and single hyphens, with no leading or trailing hyphen`;

export interface NodeFolder {
  folder: string;
  id: string | undefined;
  kind?: Kind | undefined;
}

export function checkNodePaths(
  paths: string[],
  folders: NodeFolder[],
): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split("/");
    if (parts[0] !== "nodes" || parts.length < 2) {
      problems.push(`${path} is not under nodes/`);
      continue;
    }
    if (parts.length === 2) {
      if (path !== "nodes/.gitkeep") {
        problems.push(
          `${path} has no publisher folder, use nodes/<publisher>/<kind>/<name>/`,
        );
      }
      continue;
    }
    const [, publisher = "", third = "", name] = parts;
    if (parts.length === 3 && third === "README.md") {
      if (!SEGMENT.test(publisher)) {
        problems.push(segmentProblem(path, "publisher", publisher));
      }
      continue;
    }
    if (!isKindFolder(third)) {
      problems.push(`${path} is not in a kind folder, use ${NODE_FOLDER_RULE}`);
      continue;
    }
    if (parts.length === 4 || name === undefined) {
      problems.push(
        `${path} has no node folder, use nodes/<publisher>/${third}/<name>/`,
      );
      continue;
    }
    for (const [label, value] of [
      ["publisher", publisher],
      ["node", name],
    ] as const) {
      if (!SEGMENT.test(value)) {
        problems.push(segmentProblem(path, label, value));
      }
    }
    if (
      PACKAGE_PREFIX.length + publisher.length + 1 + name.length >
      MAX_PACKAGE
    ) {
      problems.push(`${path}: package id is over ${MAX_PACKAGE} characters`);
    }
    const id = `${publisher}/${name}`;
    const folder = `nodes/${publisher}/${third}/${name}`;
    const other = seen.get(id);
    if (other !== undefined && other !== folder) {
      problems.push(
        `${id} has the folders ${other}/ and ${folder}/, and a node has one`,
      );
    }
    seen.set(id, other ?? folder);
  }
  for (const { folder, id, kind } of folders) {
    const node = parseNodeFolder(folder);
    if (node === undefined) {
      problems.push(`${folder}/ is not a node folder, use ${NODE_FOLDER_RULE}`);
      continue;
    }
    const expected = `${node.publisher}/${node.name}`;
    if (id !== expected) {
      problems.push(
        `${folder}/registration.yaml has id ${JSON.stringify(id)}, expected "${expected}"`,
      );
    }
    const wrongKind =
      kind === undefined
        ? `${folder}/ has no kind that its files and registration agree on`
        : kindFolderProblem(node, kind);
    if (wrongKind) problems.push(wrongKind);
  }
  const registered = new Set(folders.map((f) => f.folder));
  for (const folder of new Set(seen.values())) {
    if (!registered.has(folder)) {
      problems.push(`${folder}/ has no registration.yaml`);
    }
  }
  return [...new Set(problems)];
}
