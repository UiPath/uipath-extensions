import type { GhApi } from "../scripts/gh-api.ts";
import { nodeFoldersOf } from "../scripts/node-path.ts";

export interface Call {
  method: string;
  path: string;
  body: Record<string, string | boolean> | undefined;
}

export interface Routes {
  get?: Record<string, unknown>;
  getAll?: Record<string, unknown[]>;
  raw?: Record<string, string>;
  send?: Record<string, unknown>;
  failSend?: string[];
  strict?: boolean;
  absent?: string[];
}

const missing = (path: string): Error =>
  new Error(`gh api ${path} failed: gh: Not Found (HTTP 404)`);

export function fakeApi(routes: Routes): { api: GhApi; calls: Call[] } {
  const calls: Call[] = [];
  const unmatched = (path: string): Error =>
    !routes.strict || routes.absent?.includes(path)
      ? missing(path)
      : new Error(`gh api ${path} has no stub`);
  const api: GhApi = {
    async get(path) {
      if (!(path in (routes.get ?? {}))) throw unmatched(path);
      return routes.get?.[path];
    },
    async getAll(path) {
      if (!(path in (routes.getAll ?? {}))) throw unmatched(path);
      return routes.getAll?.[path] ?? [];
    },
    async raw(path) {
      const text = routes.raw?.[path];
      if (text === undefined) throw unmatched(path);
      return text;
    },
    async send(method, path, body) {
      calls.push({ method, path, body });
      if (routes.failSend?.includes(`${method} ${path}`)) {
        throw new Error(`gh api ${path} failed: HTTP 500`);
      }
      const route = `${method} ${path}`;
      if (routes.strict && !(route in (routes.send ?? {}))) {
        throw unmatched(route);
      }
      return routes.send?.[route] ?? {};
    },
  };
  return { api, calls };
}

export const REPO = "UiPath/uipath-extensions";
export const HEAD = "a".repeat(40);
export const BASE = "b".repeat(40);
export const SOURCE = "c".repeat(40);
export const SHA256 = "d".repeat(64);
export const OPEN_PULLS = `repos/${REPO}/pulls?state=open&base=main&per_page=100`;
export const ALL_OPEN_PULLS = `repos/${REPO}/pulls?state=open&per_page=100`;
export const QUEUE_REFS = `repos/${REPO}/git/matching-refs/heads/gh-readonly-queue/`;
export const historyOf = (folder: string): string =>
  `repos/${REPO}/commits?sha=${BASE}&path=${folder}&per_page=1`;
export const noHistory = (...nodes: string[]): Record<string, unknown[]> =>
  Object.fromEntries(
    nodes.flatMap(nodeFoldersOf).map((folder) => [historyOf(folder), []]),
  );

export const registration = (patch: Record<string, string> = {}): string =>
  Object.entries({
    id: "acme/data-cleanup",
    repo: "acme/maestro-extensions-data-cleanup",
    package: "uipath-extensions.acme.data-cleanup",
    tier: "community",
    security_contact: "security@acme.example",
    deprecated: "null",
    approved: "[]",
    ...patch,
  })
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
