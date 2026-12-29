import { spawnSync } from "node:child_process";

export const GIT_FIXTURE_TIMEOUT_MS = 60_000;

const SAFE = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "protocol.file.allow=always",
];

export const gitFixtureEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  // A detached maintenance process can race with deletion of the clone.
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
});

export function gitIn(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", [...SAFE, ...args], {
    cwd,
    encoding: "utf8",
    timeout: GIT_FIXTURE_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: gitFixtureEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

export const commit = (cwd: string, message: string): string => {
  gitIn(cwd, "commit", "-q", "--allow-empty", "-m", message);
  return gitIn(cwd, "rev-parse", "HEAD");
};
