import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reportCla } from "./cla.ts";
import { run as defaultRun, isEntryPoint } from "./exec.ts";
import { createApi, type GhApi, requireEnv, runMain } from "./gh-api.ts";
import { gatePassed, gatesPassed, parseHandOff } from "./hand-off.ts";
import type { GateResult } from "./library.ts";
import { check, oneLine } from "./patterns.ts";
import {
  postStatus,
  type ReportView,
  renderReport,
  sharedHeadComment,
  sharedHeadProblem,
  upsertComment,
} from "./post-report.ts";
import { refreshStatus } from "./pr-status.ts";
import { errorLine } from "./select.ts";

export interface ReportInputs {
  repo: string;
  event: string;
  runUrl: string;
  headSha: string;
  prHeadSha: string;
  headRepo: string;
  headBranch: string;
  selectResult: string;
  gateResult: string;
  kind: string;
  pr: number;
  node: string;
  version: string;
  reason: string;
  reportDir: string;
}

export interface ReportDeps {
  api: GhApi;
}

export interface Outcome {
  verdict: "success" | "failure" | "skipped";
}

const failedIds = (results: GateResult[]): string =>
  results
    .filter((r) => !gatePassed(r))
    .map((r) => oneLine(r.id, 40))
    .join(", ");

export async function report(
  deps: ReportDeps,
  input: ReportInputs,
): Promise<Outcome> {
  const { api } = deps;
  if (input.event !== "merge_group") {
    const shared = await sharedHeadProblem(
      api,
      input.repo,
      input.pr,
      input.headSha,
      input.headRepo,
      input.headBranch,
    );
    if (shared) {
      console.log(`::warning::no validate status posted: ${shared.problem}`);
      if (input.pr > 0) {
        await upsertComment(
          api,
          input.repo,
          input.pr,
          sharedHeadComment(shared),
        );
      }
      return { verdict: "skipped" };
    }
  }
  const status = async (
    state: "success" | "failure" | "error",
    description: string,
    view?: Omit<ReportView, "node" | "version" | "runUrl">,
  ) => {
    await postStatus(
      api,
      input.repo,
      input.headSha,
      state,
      description,
      input.runUrl,
    );
    if (view) await comment(view);
    try {
      await refreshStatus(api, input.repo, input.prHeadSha, input.headSha);
    } catch (error) {
      console.log(
        `::warning::could not update the status comment: ${errorLine(error)}`,
      );
    }
  };
  const comment = (view: Omit<ReportView, "node" | "version" | "runUrl">) =>
    upsertComment(
      api,
      input.repo,
      input.pr,
      renderReport({
        ...view,
        node: input.node,
        version: input.version,
        runUrl: input.runUrl,
      }),
    );
  const stop = async (message: string, results: GateResult[] = []) => {
    await status("failure", message, {
      verdict: "failure",
      problems: [message],
      results,
    });
    return { verdict: "failure" } as const;
  };

  if (input.selectResult !== "success") {
    await status(
      "error",
      "The gate workflow failed before a verdict. See the run.",
    );
    return { verdict: "failure" };
  }
  if (input.kind === "none") {
    await status("success", "No node source changed, nothing to gate.");
    return { verdict: "success" };
  }
  if (input.kind === "invalid") {
    await status("failure", input.reason, {
      verdict: "failure",
      problems: [input.reason],
      results: [],
    });
    return { verdict: "failure" };
  }
  if (input.kind !== "source") {
    await status(
      "error",
      "The gate workflow could not classify the pull request.",
    );
    return { verdict: "failure" };
  }
  check("node", input.node);
  check("version", input.version);
  if (input.gateResult === "cancelled") {
    await status("failure", "The gate job did not finish (cancelled).");
    return { verdict: "failure" };
  }
  if (input.gateResult !== "success") {
    return stop(`The gate job did not finish (${input.gateResult}).`);
  }

  let handOff: ReturnType<typeof parseHandOff>;
  try {
    handOff = parseHandOff(
      await readFile(join(input.reportDir, "gate-report.json"), "utf8"),
    );
  } catch (error) {
    return stop(
      `The gate report is unreadable: ${error instanceof Error ? error.message : error}`,
    );
  }
  const mismatches: string[] = [];
  const expected: [string, string | number, string | number][] = [
    ["pr", handOff.pr, input.pr],
    ["head_sha", handOff.head_sha, input.prHeadSha],
    ["node", handOff.node, input.node],
    ["version", handOff.version, input.version],
  ];
  for (const [name, got, want] of expected) {
    if (got !== want)
      mismatches.push(
        `${name} in the gate report differs from the pull request`,
      );
  }
  if (mismatches.length > 0)
    return stop(mismatches.join("; "), handOff.results);
  if (!gatesPassed(handOff)) {
    return stop(
      `Gates not passed: ${failedIds(handOff.results)}`,
      handOff.results,
    );
  }

  await status(
    "success",
    "All gates passed. A person reads the pull request diff.",
    { verdict: "success", problems: [], results: handOff.results },
  );
  return { verdict: "success" };
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const optional = (name: string) => process.env[name] ?? "";
    const kind = optional("KIND");
    const selected = kind !== "";
    const headSha = check("commit", requireEnv("HEAD_SHA"));
    const input: ReportInputs = {
      repo: check("repo", requireEnv("REPO")),
      event: requireEnv("EVENT"),
      runUrl: requireEnv("RUN_URL"),
      headSha,
      prHeadSha: check("commit", optional("PR_HEAD_SHA") || headSha),
      headRepo: optional("HEAD_REPO"),
      headBranch: optional("HEAD_BRANCH"),
      selectResult: requireEnv("SELECT_RESULT"),
      gateResult: optional("GATE_RESULT"),
      kind,
      pr: selected ? Number(check("number", requireEnv("PR"))) : 0,
      node: optional("NODE_ID"),
      version: optional("VERSION"),
      reason: optional("REASON"),
      reportDir: optional("REPORT_DIR"),
    };
    const api = createApi(defaultRun);
    const member = optional("MEMBER") === "true";
    const failed = (
      await Promise.allSettled([
        report({ api }, input),
        reportCla(api, { ...input, member }),
      ])
    ).flatMap((result) =>
      result.status === "rejected" ? [errorLine(result.reason)] : [],
    );
    if (failed.length > 0) throw new Error(failed.join("; "));
  });
}
