import type { Kind } from "./kind.ts";
import { check } from "./patterns.ts";

export const KIND_FOLDERS = {
  function: "functions",
  agent: "agents",
  connector: "connectors",
} as const satisfies Record<Kind, string>;

export type KindFolder = (typeof KIND_FOLDERS)[Kind];

export const KIND_FOLDER_NAMES: readonly KindFolder[] =
  Object.values(KIND_FOLDERS);

export const isKindFolder = (value: string): value is KindFolder =>
  (KIND_FOLDER_NAMES as readonly string[]).includes(value);

export const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface NodeLocation {
  folder: string;
  publisher: string;
  name: string;
  kindFolder: KindFolder;
}

export interface NodePath extends NodeLocation {
  file: string;
}

export const nodeIdOf = (node: Pick<NodeLocation, "publisher" | "name">) =>
  `${node.publisher}/${node.name}`;

export const flatPathOf = (node: Pick<NodeLocation, "publisher" | "name">) =>
  `nodes/${node.publisher}/${node.name}.yaml`;

// A node folder is nodes/<publisher>/<kind>/<name>/. A path with no kind folder
// in the third place is not a node path.
export function parseNodePath(path: string): NodePath | undefined {
  const [root, publisher = "", kindFolder = "", name = "", ...below] =
    path.split("/");
  if (root !== "nodes" || !SEGMENT.test(publisher)) return undefined;
  const file = below.join("/");
  if (!isKindFolder(kindFolder) || !SEGMENT.test(name) || file === "") {
    return undefined;
  }
  const folder = `nodes/${publisher}/${kindFolder}/${name}`;
  return { folder, publisher, name, kindFolder, file };
}

// nodes/<publisher>/<name>/ held a node before the kind folders. No reader takes
// it as a node folder now, and this names it so that a refusal can say why.
export function oldNodeFolderOf(path: string): string | undefined {
  const [root, publisher = "", name = "", ...below] = path.split("/");
  return root === "nodes" &&
    SEGMENT.test(publisher) &&
    SEGMENT.test(name) &&
    !isKindFolder(name) &&
    below.length > 0
    ? `nodes/${publisher}/${name}`
    : undefined;
}

export const NODE_FOLDER_RULE = `nodes/<publisher>/<kind>/<name>/ with the kind folder ${KIND_FOLDER_NAMES.join(", ")}`;

// The reason for the first path that sits in an old folder.
export function oldNodeFolderProblem(paths: string[]): string | undefined {
  for (const path of paths) {
    const old = oldNodeFolderOf(path);
    if (old !== undefined) {
      return `${old}/ is the old place of a node folder. A node folder is ${NODE_FOLDER_RULE}`;
    }
  }
  return undefined;
}

export function parseNodeFolder(folder: string): NodeLocation | undefined {
  const parsed = parseNodePath(`${folder}/-`);
  if (parsed?.folder !== folder) return undefined;
  const { file: _file, ...node } = parsed;
  return node;
}

export function nodeFoldersOf(node: string): string[] {
  const [publisher = "", name = ""] = check("node", node).split("/");
  return KIND_FOLDER_NAMES.map((kind) => `nodes/${publisher}/${kind}/${name}`);
}

export async function findNodeFolder(
  node: string,
  exists: (folder: string) => boolean | Promise<boolean>,
): Promise<string | undefined> {
  const found: string[] = [];
  for (const folder of nodeFoldersOf(node)) {
    if (await exists(folder)) found.push(folder);
  }
  if (found.length > 1) {
    throw new Error(
      `${node} has more than one folder (${found.join(", ")}), and a node has one`,
    );
  }
  return found[0];
}

export function kindFolderProblem(
  node: NodeLocation,
  kind: Kind,
): string | undefined {
  const expected = KIND_FOLDERS[kind];
  return node.kindFolder === expected
    ? undefined
    : `${node.folder}/ holds a node of kind ${kind}, which belongs in nodes/${node.publisher}/${expected}/${node.name}/`;
}
