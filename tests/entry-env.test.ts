import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

// Set by the runner, by an earlier step, or only by the index build.
const NOT_FROM_A_STEP = ["PATH", "RUNNER_TEMP", "RUN_ID"];

interface Job {
  env?: Record<string, unknown>;
  steps?: { run?: string; env?: Record<string, unknown> }[];
}

const passed = new Map<string, Set<string>>();
for (const file of readdirSync(new URL(".github/workflows/", ROOT))) {
  const workflow = parse(read(`.github/workflows/${file}`)) as {
    env?: Record<string, unknown>;
    jobs: Record<string, Job>;
  };
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      for (const [script] of step.run?.matchAll(/scripts\/[a-z-]+\.ts/g) ??
        []) {
        const names = passed.get(script) ?? new Set<string>();
        for (const env of [workflow.env, job.env, step.env]) {
          for (const name of Object.keys(env ?? {})) names.add(name);
        }
        passed.set(script, names);
      }
    }
  }
}

const readBy = (script: string): string[] =>
  [
    ...read(script).matchAll(
      /(?:requireEnv|optional)\("([A-Z_]+)"\)|process\.env\.([A-Z_]+)/g,
    ),
  ].map((match) => (match[1] ?? match[2]) as string);

describe("the environment of the scripts that workflows run", () => {
  it("finds the scripts that decide a pull request", () => {
    expect([...passed.keys()]).toEqual(
      expect.arrayContaining(
        ["report", "run-gates", "select"].map((name) => `scripts/${name}.ts`),
      ),
    );
  });

  it.each([...passed])("a workflow passes what %s reads", (script, names) => {
    const missing = readBy(script).filter(
      (name) =>
        !names.has(name) &&
        !NOT_FROM_A_STEP.includes(name) &&
        !(script === "scripts/pack-node.ts" && name === "NODE_ID"),
    );

    expect(missing).toEqual([]);
  });
});
