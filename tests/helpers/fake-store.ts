import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type {
  ReleaseAsset,
  ReleaseInfo,
  ReleaseStore,
} from "../../scripts/releases.ts";

export interface FakeStoreOptions {
  now?: Date;
  immutable?: boolean;
  failRemoveTag?: boolean;
  contents?: Record<string, string>;
  draftAssets?: (assets: ReleaseAsset[]) => ReleaseAsset[];
  publishedAssets?: (assets: ReleaseAsset[]) => ReleaseAsset[];
}

export function fakeStore(
  initial: ReleaseInfo[] = [],
  options: FakeStoreOptions = {},
) {
  const releases = [...initial];
  const taken = new Set(initial.filter((r) => !r.draft).map((r) => r.tag));
  const log: string[] = [];
  let nextId = 1000;
  const store: ReleaseStore = {
    async list() {
      return structuredClone(releases);
    },
    async tags(prefix) {
      return [...taken].filter((tag) => tag.startsWith(prefix));
    },
    async createDraft(request) {
      log.push(`create ${request.tag}`);
      const assets = await Promise.all(
        request.files.map(async (file) => ({
          name: basename(file),
          sha256: createHash("sha256")
            .update(await readFile(file))
            .digest("hex"),
        })),
      );
      const draft: ReleaseInfo = {
        id: nextId++,
        tag: request.tag,
        draft: true,
        immutable: false,
        publishedAt: null,
        body: request.body,
        assets: options.draftAssets?.(assets) ?? assets,
      };
      releases.push(draft);
      return structuredClone(draft);
    },
    async publish(id) {
      const found = releases.find((r) => r.id === id);
      if (!found) throw new Error(`no release ${id}`);
      log.push(`publish ${found.tag}`);
      found.draft = false;
      found.immutable = options.immutable ?? true;
      found.publishedAt = (options.now ?? new Date()).toISOString();
      found.assets = options.publishedAssets?.(found.assets) ?? found.assets;
      taken.add(found.tag);
      return structuredClone(found);
    },
    async remove(id) {
      const at = releases.findIndex((r) => r.id === id);
      if (at < 0) throw new Error(`no release ${id}`);
      log.push(`remove ${releases[at]?.tag}`);
      releases.splice(at, 1);
    },
    async removeTag(tag) {
      if (options.failRemoveTag) throw new Error("HTTP 500");
      log.push(`remove-tag ${tag}`);
      taken.delete(tag);
    },
    async download(tag, asset) {
      const text = options.contents?.[`${tag}/${asset}`];
      if (text === undefined) throw new Error(`cannot download ${asset}`);
      return text;
    },
  };
  return { store, releases, taken, log };
}

let counter = 1;

export const release = (patch: Partial<ReleaseInfo> & { tag: string }) =>
  ({
    id: counter++,
    draft: false,
    immutable: true,
    publishedAt: "2026-12-10T00:00:00Z",
    body: "",
    assets: [],
    ...patch,
  }) satisfies ReleaseInfo;
