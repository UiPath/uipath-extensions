import { appendFileSync } from "node:fs";
import type { Run } from "./exec.ts";

export interface GhApi {
  get(path: string): Promise<unknown>;
  getAll(path: string): Promise<unknown[]>;
  raw(path: string): Promise<string>;
  send(
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: Record<string, string | boolean>,
  ): Promise<unknown>;
}

const NOT_FOUND = /\(HTTP 404\)/;

export const isNotFound = (error: unknown): boolean =>
  NOT_FOUND.test(error instanceof Error ? error.message : String(error));

export async function readAt(
  api: GhApi,
  repo: string,
  path: string,
  ref: string,
): Promise<string | undefined> {
  try {
    return await api.raw(`repos/${repo}/contents/${path}?ref=${ref}`);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export function createApi(run: Run): GhApi {
  const call = async (args: string[], path: string): Promise<string> => {
    const result = await run("gh", ["api", ...args, path]);
    if (result.code !== 0) {
      throw new Error(`gh api ${path} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  };
  return {
    async get(path) {
      return JSON.parse(await call(["-X", "GET"], path));
    },
    async getAll(path) {
      const pages = JSON.parse(
        await call(["-X", "GET", "--paginate", "--slurp"], path),
      ) as unknown[][];
      return pages.flat();
    },
    raw(path) {
      return call(
        ["-X", "GET", "-H", "Accept: application/vnd.github.raw+json"],
        path,
      );
    },
    async send(method, path, body = {}) {
      const fields = Object.entries(body).flatMap(([key, value]) =>
        typeof value === "boolean"
          ? ["-F", `${key}=${value}`]
          : ["-f", `${key}=${value}`],
      );
      const text = await call(["-X", method, ...fields], path);
      return text.trim() === "" ? undefined : JSON.parse(text);
    },
  };
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
}

export function setOutputs(outputs: Record<string, string>): void {
  const lines = Object.entries(outputs).map(([key, value]) => {
    if (/[\r\n]/.test(value)) throw new Error(`output ${key} spans lines`);
    return `${key}=${value}\n`;
  });
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, lines.join(""));
  else process.stdout.write(lines.join(""));
}

export function runMain(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
