import { type FetchJson, fetchJson } from "./dep-tree-gate.ts";
import type { PypiClient, PypiFile } from "./library.ts";

const PYPI = "https://pypi.org/pypi/";
const NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+!-]*$/;
const MAX_IN_FLIGHT = 8;

export function releaseUrl(name: string, version: string): string {
  if (!NAME.test(name)) throw new Error(`invalid PyPI name "${name}"`);
  if (!VERSION.test(version)) throw new Error(`invalid version "${version}"`);
  return `${PYPI}${name}/${encodeURIComponent(version)}/json`;
}

function parseFiles(url: string, doc: unknown): PypiFile[] {
  const urls = (doc as { urls?: unknown } | null)?.urls;
  if (!Array.isArray(urls)) throw new Error(`${url} has no urls list`);
  return urls.map((entry) => {
    const { digests, upload_time_iso_8601, yanked } = (entry ?? {}) as {
      digests?: { sha256?: unknown };
      upload_time_iso_8601?: unknown;
      yanked?: unknown;
    };
    const sha256 = digests?.sha256;
    if (
      typeof sha256 !== "string" ||
      typeof upload_time_iso_8601 !== "string" ||
      typeof yanked !== "boolean"
    ) {
      throw new Error(`${url} has a file entry with missing fields`);
    }
    return { sha256, uploadedAt: upload_time_iso_8601, yanked };
  });
}

export function createPypiClient(getJson: FetchJson = fetchJson): PypiClient {
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  const slot = async () => {
    if (inFlight < MAX_IN_FLIGHT) {
      inFlight += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  };
  const free = () => {
    const next = waiting.shift();
    if (next) next();
    else inFlight -= 1;
  };
  return {
    kind: "pypi",
    async release(name, version) {
      const url = releaseUrl(name, version);
      await slot();
      try {
        const doc = await getJson(url);
        return doc === undefined ? undefined : { files: parseFiles(url, doc) };
      } finally {
        free();
      }
    },
  };
}
