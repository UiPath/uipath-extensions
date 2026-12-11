import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { isKindFolder } from "../../scripts/node-path.ts";

const GIT_TIMEOUT_MS = 60_000;

function trackedFiles(root: string): string[] | undefined {
  if (!existsSync(join(root, ".git"))) return undefined;
  const result = spawnSync("git", ["ls-files", "-z", "--", "nodes"], {
    cwd: root,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return undefined;
  return result.stdout.split("\0").filter((path) => path !== "");
}

function foldersOnDisk(root: string): string[] {
  const nodes = join(root, "nodes");
  if (!existsSync(nodes)) return [];
  const folders = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name));
  return folders(nodes).flatMap((publisher) =>
    folders(publisher).flatMap((folder) =>
      isKindFolder(basename(folder)) ? folders(folder) : [],
    ),
  );
}

export function listNodeFolders(root: string): string[] {
  const tracked = trackedFiles(root);
  if (!tracked) return foldersOnDisk(root);
  const folders = new Set<string>();
  for (const path of tracked) {
    const [nodes, publisher, kind, node, ...files] = path.split("/");
    if (!nodes || !publisher || !kind || !isKindFolder(kind)) continue;
    if (node && files.length > 0) {
      folders.add(join(root, nodes, publisher, kind, node));
    }
  }
  return [...folders].sort();
}

export const foldersWithoutRegistration = (folders: string[]): string[] =>
  folders.filter((folder) => !existsSync(join(folder, "registration.yaml")));
