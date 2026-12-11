import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Run = (
  command: string,
  args: string[],
  options?: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv },
) => Promise<ExecResult>;

export const run: Run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeout ?? 120_000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        const code = typeof error.code === "number" ? error.code : 1;
        resolve({
          code,
          stdout,
          stderr: typeof error.code === "number" ? stderr : error.message,
        });
      },
    );
  });

export const withToken =
  (inner: Run, token: () => string): Run =>
  async (command, args, options = {}) =>
    inner(command, args, {
      ...options,
      env: { ...process.env, ...options.env, GH_TOKEN: token() },
    });

export const isEntryPoint = (moduleUrl: string): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
};
