import { basename } from "node:path";
import type { Run } from "./exec.ts";
import type { GhApi } from "./gh-api.ts";
import { check } from "./patterns.ts";

export interface ReleaseAsset {
  name: string;
  sha256: string;
}

export interface ReleaseInfo {
  id: number;
  tag: string;
  draft: boolean;
  immutable: boolean;
  publishedAt: string | null;
  body: string;
  assets: ReleaseAsset[];
}

export interface DraftRequest {
  tag: string;
  target: string;
  title: string;
  body: string;
  files: string[];
}

export interface ReleaseStore {
  list(): Promise<ReleaseInfo[]>;
  tags(prefix: string): Promise<string[]>;
  createDraft(request: DraftRequest): Promise<ReleaseInfo>;
  publish(id: number): Promise<ReleaseInfo>;
  remove(id: number): Promise<void>;
  removeTag(tag: string): Promise<void>;
  download(tag: string, asset: string): Promise<string>;
}

interface ApiRelease {
  id: number;
  tag_name: string;
  draft: boolean;
  immutable?: boolean;
  published_at: string | null;
  body: string | null;
  assets: { name: string; digest?: string | null }[];
}

const UPLOADS = "https://uploads.github.com";
const TAG_PREFIX = "refs/tags/";
const NOT_FOUND = /\(HTTP 404\)/;
const NOT_PERMITTED = /Resource not accessible by integration \(HTTP 403\)/;

const toAsset = (asset: ApiRelease["assets"][number]): ReleaseAsset => ({
  name: asset.name,
  sha256: asset.digest?.replace(/^sha256:/, "") ?? "",
});

const toInfo = (data: ApiRelease): ReleaseInfo => ({
  id: data.id,
  tag: data.tag_name,
  draft: data.draft,
  immutable: data.immutable === true,
  publishedAt: data.published_at,
  body: data.body ?? "",
  assets: data.assets.map(toAsset),
});

const safe = (label: string, value: string): string => {
  if (value.startsWith("-") || /[\s\p{Cc}]/u.test(value)) {
    throw new Error(`invalid ${label} "${value.slice(0, 80)}"`);
  }
  return value;
};

export async function immutableReleasesEnabled(
  api: GhApi,
  repo: string,
): Promise<boolean | undefined> {
  try {
    const flag = (await api.get(
      `repos/${check("repo", repo)}/immutable-releases`,
    )) as { enabled?: boolean };
    return flag.enabled === true;
  } catch (error) {
    const { message } = error as Error;
    if (NOT_FOUND.test(message) || NOT_PERMITTED.test(message))
      return undefined;
    throw error;
  }
}

export async function immutableBlocker(deps: {
  api: GhApi;
  store: ReleaseStore;
  repo: string;
}): Promise<string | undefined> {
  const enabled = await immutableReleasesEnabled(deps.api, deps.repo);
  if (enabled === true) return undefined;
  if (enabled === false)
    return "immutable releases are not enabled on this repo";
  const [newest] = (await deps.store.list())
    .filter((release) => !release.draft && release.publishedAt !== null)
    .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  if (!newest || newest.immutable) return undefined;
  return `the immutable releases setting cannot be read and the newest release ${newest.tag} is not immutable`;
}

export async function removeMutable(
  store: ReleaseStore,
  release: ReleaseInfo,
): Promise<string> {
  try {
    await store.remove(release.id);
    await store.removeTag(release.tag);
    return "it was removed with its tag";
  } catch (error) {
    return `it could not be removed, delete the release and the tag ${release.tag} by hand (${(error as Error).message})`;
  }
}

export function createReleaseStore(deps: {
  api: GhApi;
  run: Run;
  repo: string;
}): ReleaseStore {
  const { api, run } = deps;
  const repo = check("repo", deps.repo);
  const list = async () =>
    (await api.getAll(`repos/${repo}/releases?per_page=100`)).map((release) =>
      toInfo(release as ApiRelease),
    );
  const upload = async (id: number, file: string): Promise<ReleaseAsset> => {
    const name = safe("asset", basename(file));
    const result = await run("gh", [
      "api",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/octet-stream",
      "--input",
      file,
      `${UPLOADS}/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(name)}`,
    ]);
    if (result.code !== 0) {
      throw new Error(
        `cannot upload ${name}: ${result.stderr.trim().split("\n").at(-1)}`,
      );
    }
    const asset = JSON.parse(result.stdout) as ApiRelease["assets"][number];
    return toAsset(asset);
  };
  const removeDraft = async (id: number): Promise<string> => {
    try {
      await api.send("DELETE", `repos/${repo}/releases/${id}`);
      return "the draft was removed";
    } catch (error) {
      return `the draft ${id} could not be removed (${(error as Error).message})`;
    }
  };
  return {
    list,
    async tags(prefix) {
      const refs = (await api.getAll(
        `repos/${repo}/git/matching-refs/tags/${safe("prefix", prefix)}`,
      )) as { ref: string }[];
      return refs.map(({ ref }) => ref.slice(TAG_PREFIX.length));
    },
    async createDraft(request) {
      const created = toInfo(
        (await api.send("POST", `repos/${repo}/releases`, {
          tag_name: safe("tag", request.tag),
          target_commitish: check("commit", request.target),
          name: request.title,
          body: request.body,
          draft: true,
        })) as ApiRelease,
      );
      try {
        const assets: ReleaseAsset[] = [];
        for (const file of request.files) {
          assets.push(await upload(created.id, file));
        }
        return { ...created, assets };
      } catch (error) {
        throw new Error(
          `cannot create the draft ${request.tag}, ${await removeDraft(created.id)}: ${(error as Error).message}`,
        );
      }
    },
    async publish(id) {
      const data = await api.send("PATCH", `repos/${repo}/releases/${id}`, {
        draft: false,
      });
      return toInfo(data as ApiRelease);
    },
    async remove(id) {
      await api.send("DELETE", `repos/${repo}/releases/${id}`);
    },
    async removeTag(tag) {
      await api.send(
        "DELETE",
        `repos/${repo}/git/refs/tags/${safe("tag", tag)}`,
      );
    },
    async download(tag, asset) {
      const result = await run("gh", [
        "release",
        "download",
        safe("tag", tag),
        "--repo",
        repo,
        "--pattern",
        safe("asset", asset),
        "--output",
        "-",
      ]);
      if (result.code !== 0) {
        throw new Error(`cannot download ${asset} of ${tag}`);
      }
      return result.stdout;
    },
  };
}

export const packageTag = (id: string, version: string): string =>
  `${id.replace("/", "__")}__${version}`;
