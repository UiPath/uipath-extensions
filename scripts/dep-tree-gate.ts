import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "./exec.ts";
import type { NpmRegistryClient } from "./library.ts";

const REGISTRY = "https://registry.npmjs.org/";
const NAME = /^(@[A-Za-z0-9~][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~][A-Za-z0-9._~-]*$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

export type FetchJson = (url: string) => Promise<unknown | undefined>;

const backoff = (attempt: number) =>
  new Promise((resolve) =>
    setTimeout(resolve, 1000 * 2 ** attempt + Math.random() * 250),
  );

export const fetchJson = async (
  url: string,
  opts: { retries?: number } = {},
): Promise<unknown | undefined> => {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt += 1) {
    let status: number | undefined;
    let failure: unknown;
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) return undefined;
      if (response.ok) return await response.json();
      status = response.status;
      failure = new Error(`${url} answered ${status}`);
    } catch (error) {
      failure = error;
    }
    const transient = status === undefined || status === 429 || status >= 500;
    if (!transient || attempt >= retries) throw failure;
    await backoff(attempt);
  }
};

export type PostJson = (url: string, body: unknown) => Promise<unknown>;

export const postJson: PostJson = async (url, body) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
};

export function packumentUrl(name: string): string {
  if (!NAME.test(name)) throw new Error(`invalid package name "${name}"`);
  return `${REGISTRY}${name.replace("/", "%2f")}`;
}

export function versionUrl(name: string, version: string): string {
  if (!VERSION.test(version)) throw new Error(`invalid version "${version}"`);
  return `${packumentUrl(name)}/${version}`;
}

interface VersionDoc {
  dist?: { integrity?: string };
  hasInstallScript?: boolean;
  scripts?: Record<string, string>;
}

const INSTALL_HOOKS = ["preinstall", "install", "postinstall"];

export function createRegistryClient(
  run: Run,
  getJson: FetchJson = fetchJson,
): NpmRegistryClient {
  const versionDoc = async (name: string, version: string) =>
    (await getJson(versionUrl(name, version))) as VersionDoc | undefined;
  const packuments = new Map<string, Promise<unknown>>();
  const audit = async (cwd: string) => {
    const result = await run("npm", ["audit", "signatures"], { cwd });
    if (result.code === 0) return { ok: true, problems: [] as string[] };
    const lines = `${result.stdout}\n${result.stderr}`
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return { ok: false, problems: lines.slice(0, 10) };
  };
  return {
    kind: "npm-registry",
    async integrity(name, version) {
      return (await versionDoc(name, version))?.dist?.integrity;
    },
    async publishedAt(name, version) {
      let packument = packuments.get(name);
      if (!packument) {
        packument = getJson(packumentUrl(name));
        packuments.set(name, packument);
      }
      const time = ((await packument) as { time?: Record<string, string> })
        ?.time;
      return time?.[version];
    },
    async installScripts(name, version) {
      const doc = await versionDoc(name, version);
      if (!doc) return undefined;
      return (
        doc.hasInstallScript === true ||
        INSTALL_HOOKS.some((hook) => doc.scripts?.[hook] !== undefined)
      );
    },
    auditSignatures: audit,
    async tarballDiff(name, from, to) {
      versionUrl(name, from);
      versionUrl(name, to);
      const cwd = await mkdtemp(join(tmpdir(), "npm-diff-"));
      try {
        const result = await run(
          "npm",
          [
            "diff",
            "--no-color",
            `--diff=${name}@${from}`,
            `--diff=${name}@${to}`,
          ],
          { cwd },
        );
        if (result.code !== 0) {
          throw new Error(
            result.stderr.trim().split("\n").at(-1) || "npm diff",
          );
        }
        return result.stdout;
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
