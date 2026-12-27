import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cacheProblems,
  ciProblems,
  claProblems,
  commonProblems,
  type Doc,
  expression,
  gateProblems,
  LIBRARY_TESTS_ENV,
  loadWorkflows,
  prStatusProblems,
  publishStatusProblems,
  reviewSignalProblems,
  rulesetProblems,
  triggerProblems,
} from "./workflow-policy.ts";

const workflows = loadWorkflows();
const gate = workflows["gate.yml"] as Doc;
const ci = workflows["ci.yml"] as Doc;
const publishStatus = workflows["publish-status.yml"] as Doc;
const cla = workflows["cla.yml"] as Doc;
const prStatus = workflows["pr-status.yml"] as Doc;
const reviewSignal = workflows["review-signal.yml"] as Doc;
const ruleset = workflows["ruleset.yml"] as Doc;

type Step = {
  if?: string;
  env?: Record<string, string>;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  "continue-on-error"?: boolean;
  shell?: string;
};
type Job = {
  env?: Record<string, string>;
  defaults?: Record<string, unknown>;
  if?: string;
  "continue-on-error"?: boolean;
  outputs?: Record<string, string>;
  needs?: unknown;
  permissions?: Record<string, string>;
  environment?: string;
  concurrency?: Record<string, unknown>;
  "timeout-minutes"?: number;
  container?: string;
  steps: Step[];
};
type Mutable = {
  env?: Record<string, string>;
  defaults?: Record<string, unknown>;
  on: Record<string, Record<string, unknown>>;
  permissions?: unknown;
  jobs: Record<string, Job>;
};

function mutatedWith(
  base: Doc,
  problems: (doc: Doc) => string[],
  change: (doc: Mutable) => void,
): string[] {
  const copy = structuredClone(base) as unknown as Mutable;
  change(copy);
  return problems(copy as unknown as Doc);
}

const mutated = (change: (doc: Mutable) => void): string[] =>
  mutatedWith(gate, gateProblems, change);
const mutatedCi = (change: (doc: Mutable) => void): string[] =>
  mutatedWith(ci, ciProblems, change);

const mutatedPublish = (change: (doc: Mutable) => void): string[] =>
  mutatedWith(publishStatus, publishStatusProblems, change);
const mutatedCla = (change: (doc: Mutable) => void): string[] =>
  mutatedWith(cla, claProblems, change);

const job = (doc: Mutable, id: string): Job => {
  const found = doc.jobs[id];
  if (!found) throw new Error(`no job ${id}`);
  return found;
};

const step = (doc: Mutable, id: string, prefix: string): Step => {
  const found = job(doc, id).steps.find((s) => s.uses?.startsWith(prefix));
  if (!found) throw new Error(`no ${prefix} step in ${id}`);
  return found;
};

const idStep = (d: Mutable, id: string): Step => {
  const found = job(d, id).steps.find((s) => s.run?.endsWith(`${id}.ts`));
  if (!found) throw new Error(`no ${id}.ts step in ${id}`);
  return found;
};

describe("the committed workflows", () => {
  it("has the seven workflows", () => {
    expect(Object.keys(workflows)).toEqual([
      "ci.yml",
      "cla.yml",
      "gate.yml",
      "pr-status.yml",
      "publish-status.yml",
      "review-signal.yml",
      "ruleset.yml",
    ]);
  });

  it.each(Object.entries(workflows))(
    "%s passes the common policy",
    (_n, doc) => {
      expect(commonProblems(doc)).toEqual([]);
    },
  );

  it("keeps workflow_run in gate.yml and pr-status.yml only and the CI name", () => {
    expect(triggerProblems(workflows)).toEqual([]);
  });

  it("gate.yml passes the gate policy", () => {
    expect(gateProblems(gate)).toEqual([]);
  });

  it("gate.yml names no fetch or bump secret, variable, artifact or bot slug", () => {
    expect(JSON.stringify(gate)).not.toMatch(
      /FETCH_APP|BUMP_APP|BOT_SLUG|source-diff|fetched|environment":"(fetch|bump)"/,
    );
  });

  it("names no fetch or bump App secret in any workflow", () => {
    for (const doc of Object.values(workflows)) {
      expect(JSON.stringify(doc)).not.toMatch(/FETCH_APP|BUMP_APP/);
    }
  });

  it("ci.yml passes the ci policy", () => {
    expect(ciProblems(ci)).toEqual([]);
  });

  it("no job of the pull_request workflow asks for packages read or reads a token that reaches packages", () => {
    const jobs = Object.values((ci as Mutable).jobs);
    for (const job of jobs) {
      expect(job.permissions ?? {}).not.toHaveProperty("packages");
    }
    expect(JSON.stringify(ci)).not.toMatch(/NODE_AUTH_TOKEN|npm\.pkg\.github/);
  });

  it("publish-status.yml passes the publish status policy", () => {
    expect(publishStatusProblems(publishStatus)).toEqual([]);
  });

  it("pr-status.yml passes the pull request status policy", () => {
    expect(prStatusProblems(prStatus)).toEqual([]);
  });

  it("review-signal.yml passes the review signal policy", () => {
    expect(reviewSignalProblems(reviewSignal)).toEqual([]);
  });

  it("ruleset.yml passes the ruleset check policy", () => {
    expect(rulesetProblems(ruleset)).toEqual([]);
  });

  it("cla.yml passes the cla policy", () => {
    expect(claProblems(cla)).toEqual([]);
  });
});

describe("the trigger policy rejects", () => {
  it("a workflow_run trigger outside gate.yml and pr-status.yml", () => {
    const ci = { ...workflows["ci.yml"], on: { workflow_run: {} } } as Doc;
    expect(triggerProblems({ ...workflows, "ci.yml": ci })).toContain(
      "ci.yml is triggered by workflow_run",
    );
  });

  it("a renamed CI workflow", () => {
    const ci = { ...workflows["ci.yml"], name: "Verify" } as Doc;
    expect(triggerProblems({ ...workflows, "ci.yml": ci })).toEqual([
      "ci.yml must keep the name CI",
    ]);
  });

  it("a pull_request trigger outside ci.yml", () => {
    const early = {
      ...gate,
      on: { workflow_run: {}, pull_request: {} },
    } as Doc;
    expect(triggerProblems({ ...workflows, "gate.yml": early })).toEqual([
      "gate.yml is triggered by pull_request",
    ]);
  });

  it("a merge_group trigger outside ci.yml", () => {
    const early = {
      ...gate,
      on: { workflow_run: {}, merge_group: {} },
    } as Doc;
    expect(triggerProblems({ ...workflows, "gate.yml": early })).toEqual([
      "gate.yml is triggered by merge_group",
    ]);
  });

  it("a pull_request_review trigger outside review-signal.yml", () => {
    const early = {
      ...gate,
      on: { workflow_run: {}, pull_request_review: {} },
    } as Doc;
    expect(triggerProblems({ ...workflows, "gate.yml": early })).toEqual([
      "gate.yml is triggered by pull_request_review",
    ]);
  });

  it("a gate.yml that no longer listens to workflow_run", () => {
    const renamed = { ...gate, on: { workflow_dispatch: {} } } as Doc;
    expect(triggerProblems({ ...workflows, "gate.yml": renamed })).toEqual([
      "gate.yml is not triggered by workflow_run",
    ]);
  });
});

describe("the common policy rejects", () => {
  it("a pull_request_target trigger", () => {
    expect(
      commonProblems({ on: { pull_request_target: {} }, jobs: {} }),
    ).toEqual(["the workflow is triggered by pull_request_target"]);
  });

  it("an action pinned to a tag or a short SHA", () => {
    const problems = mutated((d) => {
      step(d, "gate", "actions/upload-artifact").uses =
        "actions/upload-artifact@v7";
      step(d, "gate", "actions/setup-node").uses = "actions/setup-node@949feb2";
    });
    expect(problems).toEqual([
      expect.stringContaining("without a 40 character commit SHA"),
      expect.stringContaining("without a 40 character commit SHA"),
    ]);
  });

  it("an expression inside a run script", () => {
    const problems = mutated((d) => {
      job(d, "report").steps.push({
        run: `echo ${expression("needs.select.outputs.reason")}`,
      });
    });
    expect(problems).toEqual([
      expect.stringContaining("interpolates an expression into a run script"),
    ]);
  });

  it("a function that GitHub expressions do not provide", () => {
    const problems = mutated((d) => {
      job(d, "report").steps.push({
        env: {
          NODE_ID: expression("replace(needs.select.outputs.node, '/', '__')"),
        },
      });
    });
    expect(problems).toEqual([
      "an expression calls replace, which Actions does not provide",
    ]);
  });

  it.each([
    "UiPath/example-wf/.github/actions/build-compat",
    "UiPath/example-sdk/.github/actions/x",
    "uipath/example-wf/.github/actions/build-compat",
    "UIPATH/Example-Wf/.github/actions/build-compat",
  ])("an action from the internal repository %s", (name) => {
    const problems = mutated((d) => {
      step(d, "gate", "actions/upload-artifact").uses =
        `${name}@${"a".repeat(40)}`;
    });
    expect(problems).toEqual([
      expect.stringContaining(
        "cannot use an action or a workflow from an internal UiPath repository",
      ),
    ]);
  });

  it.each(["UiPath/example-wf", "uipath/example-wf", "uiPATH/example-wf"])(
    "a reusable workflow from the internal repository %s",
    (repo) => {
      expect(
        commonProblems({
          on: { pull_request: {} },
          jobs: {
            x: {
              uses: `${repo}/.github/workflows/ci.yml@${"a".repeat(40)}`,
            },
          },
        }),
      ).toEqual([
        expect.stringContaining(
          "cannot use an action or a workflow from an internal UiPath repository",
        ),
      ]);
    },
  );

  it("a checkout that keeps credentials", () => {
    const problems = mutated((d) => {
      const checkout = step(d, "select", "actions/checkout@");
      if (checkout.with) checkout.with["persist-credentials"] = true;
    });
    expect(problems).toEqual([
      expect.stringContaining("checks out without persist-credentials: false"),
    ]);
  });
});

describe("the gate policy rejects", () => {
  it.each([
    ["a pull_request trigger", (d: Mutable) => (d.on.pull_request = {})],
    [
      "another workflow name",
      (d: Mutable) =>
        (d.on.workflow_run = { workflows: ["Build"], types: ["completed"] }),
    ],
    [
      "a requested type",
      (d: Mutable) =>
        (d.on.workflow_run = { workflows: ["CI"], types: ["requested"] }),
    ],
  ])("%s", (_name, change) => {
    expect(mutated(change)).toContain(
      "gate.yml must run only on workflow_run of CI, completed",
    );
  });

  it.each([
    [
      "an extra job",
      (d: Mutable) => {
        d.jobs.deploy = structuredClone(job(d, "select"));
      },
    ],
    [
      "a fetch job",
      (d: Mutable) => {
        d.jobs.fetch = structuredClone(job(d, "select"));
      },
    ],
    [
      "a bump job",
      (d: Mutable) => {
        d.jobs.bump = structuredClone(job(d, "select"));
      },
    ],
    [
      "a missing report job",
      (d: Mutable) => {
        delete d.jobs.report;
      },
    ],
  ])("%s", (_name, change) => {
    expect(mutated(change)).toContain(
      "gate.yml must have the jobs select, membership, gate, report",
    );
  });

  it("a write permission outside report", () => {
    const problems = mutated((d) => {
      job(d, "gate").permissions = {
        contents: "read",
        packages: "read",
        actions: "read",
        statuses: "write",
      };
    });
    expect(problems).toContain("job gate has a write permission");
  });

  it("a wider report permission set", () => {
    const problems = mutated((d) => {
      job(d, "report").permissions = {
        contents: "write",
        "pull-requests": "write",
        statuses: "write",
        actions: "read",
      };
    });
    expect(problems).toEqual([
      "the report job permissions must be exactly contents read, pull-requests write, statuses write and actions read",
    ]);
  });

  it("a job without permissions or a timeout", () => {
    const problems = mutated((d) => {
      delete job(d, "select").permissions;
      delete job(d, "gate")["timeout-minutes"];
    });
    expect(problems).toContain("job select must list its permissions");
    expect(problems).toContain("job gate needs timeout-minutes");
  });

  it("workflow level permissions", () => {
    const problems = mutated((d) => {
      d.permissions = { contents: "read" };
    });
    expect(problems).toEqual(["the workflow level permissions must be empty"]);
  });

  it.each([
    ["a PR head ref", expression("github.event.workflow_run.head_sha")],
    ["a head branch", expression("github.event.workflow_run.head_branch")],
    ["the PR head sha", expression("github.event.pull_request.head.sha")],
    ["the PR merge ref", "refs/pull/7/merge"],
    ["no ref at all", undefined],
  ])("a checkout of %s", (_name, ref) => {
    const problems = mutated((d) => {
      const checkout = step(d, "gate", "actions/checkout@");
      if (checkout.with) {
        if (ref === undefined) delete checkout.with.ref;
        else checkout.with.ref = ref;
      }
    });
    expect(problems).toEqual([
      "job gate checks out something other than the default branch",
    ]);
  });

  it("a checkout of a fork repository", () => {
    const problems = mutated((d) => {
      const checkout = step(d, "gate", "actions/checkout@");
      if (checkout.with) {
        checkout.with.repository = expression(
          "github.event.workflow_run.head_repository.full_name",
        );
      }
    });
    expect(problems).toEqual([
      "job gate checks out something other than the default branch",
    ]);
  });

  it("a checkout of another repository", () => {
    const problems = mutated((d) => {
      job(d, "gate").steps.unshift({
        uses: step(d, "gate", "actions/checkout@").uses,
        with: {
          repository: "acme/example",
          ref: expression("github.sha"),
          "persist-credentials": false,
        },
      });
    });
    expect(problems).toContain(
      "job gate checks out something other than the default branch",
    );
  });

  it.each(["select", "gate", "report"])("a secret in job %s", (id) => {
    const problems = mutated((d) => {
      job(d, id).steps.push({
        run: "true",
        with: { token: expression("secrets.OTHER_KEY") },
      });
    });
    expect(problems).toEqual([`job ${id} references secrets.OTHER_KEY`]);
  });

  it("the whole secrets context", () => {
    const problems = mutated((d) => {
      job(d, "gate").steps.push({
        run: "true",
        with: { all: expression("toJSON(secrets)") },
      });
    });
    expect(problems).toContain("job gate reads the secrets context as a whole");
  });

  it.each(["select", "gate", "report"])("an environment on job %s", (id) => {
    const problems = mutated((d) => {
      job(d, id).environment = "production";
    });
    expect(problems).toEqual([`job ${id} may not name an environment`]);
  });

  it.each(["select", "gate", "report"])("an App token step in job %s", (id) => {
    const problems = mutated((d) => {
      job(d, id).steps.push({
        uses: "actions/create-github-app-token@64ab729a6294000f5aa4a4bc0b73d1f32bc45510",
      });
    });
    expect(problems).toContain(
      `the App token step belongs only to the membership jobs (job ${id})`,
    );
  });

  it.each(["npm ci --prefix source", "npm install --prefix source"])(
    "an install that runs package scripts (%s)",
    (run) => {
      const problems = mutated((d) => {
        job(d, "gate").steps.push({ run });
      });
      expect(problems).toEqual(["job gate installs without --ignore-scripts"]);
    },
  );

  it("a package script in the gate and report jobs", () => {
    const problems = mutated((d) => {
      job(d, "gate").steps.push({ run: "npm test" });
      job(d, "report").steps.push({ run: "npx tsx scripts/report.ts" });
    });
    expect(problems).toEqual([
      "job gate runs a package script",
      "job report runs a package script",
    ]);
  });

  it("a build script in the gate job", () => {
    const problems = mutated((d) => {
      job(d, "gate").steps.push({ run: "npm run build" });
    });
    expect(problems).toEqual(["job gate runs a package script"]);
  });

  it("a gate job that can be cancelled by nobody or runs unbounded", () => {
    const problems = mutated((d) => {
      job(d, "gate").concurrency = {
        group: "gate",
        "cancel-in-progress": false,
      };
    });
    expect(problems).toEqual([
      "the gate job needs concurrency gate-<pr>-pull_request for a pull request run and gate-<pr>-<queue commit> for a merge queue run, with cancel-in-progress and timeout-minutes 15",
    ]);
    const shared = mutated((d) => {
      job(d, "gate").concurrency = {
        group: `gate-${expression("needs.select.outputs.pr")}`,
        "cancel-in-progress": true,
      };
    });
    expect(shared).toEqual([
      "the gate job needs concurrency gate-<pr>-pull_request for a pull request run and gate-<pr>-<queue commit> for a merge queue run, with cancel-in-progress and timeout-minutes 15",
    ]);
    const slow = mutated((d) => {
      job(d, "gate")["timeout-minutes"] = 60;
    });
    expect(slow).toEqual([
      "the gate job needs concurrency gate-<pr>-pull_request for a pull request run and gate-<pr>-<queue commit> for a merge queue run, with cancel-in-progress and timeout-minutes 15",
    ]);
  });

  it("a gate job that does not wait for select", () => {
    const problems = mutated((d) => {
      job(d, "gate").needs = ["membership"];
    });
    expect(problems).toEqual(["the gate job must need select"]);
  });

  it.each([["select"], ["gate"], ["select", "gate"]])(
    "a report job that waits only for %s",
    (...needs) => {
      const problems = mutated((d) => {
        job(d, "report").needs = needs;
      });
      expect(problems).toEqual([
        "the report job must need select, membership and gate",
      ]);
    },
  );

  const GATE_RUN_IF =
    "(github.event.workflow_run.event == 'pull_request' || github.event.workflow_run.event == 'merge_group') && github.event.workflow_run.conclusion == 'success'";
  const SELECT_IF_MESSAGE = `the select job must run only after a successful pull_request or merge_group CI run (if: ${GATE_RUN_IF})`;
  const REPORT_IF_MESSAGE = `the report job must run only after a successful pull_request or merge_group CI run (if: always() && ${GATE_RUN_IF})`;

  it.each([
    [
      "also runs for failed CI runs",
      "github.event.workflow_run.event == 'pull_request' || github.event.workflow_run.event == 'merge_group'",
    ],
    [
      "also runs for other events",
      "github.event.workflow_run.conclusion == 'success'",
    ],
    [
      "lets a failed merge_group run through an unbracketed or",
      "github.event.workflow_run.event == 'merge_group' || github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success'",
    ],
  ])("a select job that %s", (_name, condition) => {
    const problems = mutated((d) => {
      job(d, "select").if = condition;
    });
    expect(problems).toEqual([SELECT_IF_MESSAGE]);
  });

  it("a report job that is skipped when an earlier job fails", () => {
    const problems = mutated((d) => {
      job(d, "report").if = GATE_RUN_IF;
    });
    expect(problems).toEqual([
      "the report job must run even when an earlier job fails",
    ]);
  });

  it("a report job that also runs for other events or failed CI runs", () => {
    const problems = mutated((d) => {
      job(d, "report").if = "always()";
    });
    expect(problems).toEqual([REPORT_IF_MESSAGE]);
  });

  const SELECT_ENV_MESSAGE =
    "the select step must receive github.event.workflow_run.event as EVENT, github.event.workflow_run.head_sha as HEAD_SHA, github.event.workflow_run.head_repository.full_name as HEAD_REPO and github.event.workflow_run.head_branch as HEAD_BRANCH";
  const REPORT_ENV_MESSAGE =
    "the report step must post on github.event.workflow_run.head_sha as HEAD_SHA and compare the gate report with needs.select.outputs.head_sha as PR_HEAD_SHA";

  it.each([
    [
      "reads no event",
      (d: Mutable) => {
        delete idStep(d, "select").env?.EVENT;
      },
    ],
    [
      "reads no head repository",
      (d: Mutable) => {
        delete idStep(d, "select").env?.HEAD_REPO;
      },
    ],
    [
      "reads the head branch from the pull request title",
      (d: Mutable) => {
        idStep(d, "select").env = {
          ...idStep(d, "select").env,
          HEAD_BRANCH: expression("github.event.workflow_run.display_title"),
        };
      },
    ],
    [
      "is told that every run is a pull request",
      (d: Mutable) => {
        idStep(d, "select").env = {
          ...idStep(d, "select").env,
          EVENT: "pull_request",
        };
      },
    ],
  ])("a select step that %s", (_name, change) => {
    expect(mutated(change)).toEqual([SELECT_ENV_MESSAGE]);
  });

  it.each([
    [
      "compares the gate report with the commit of the CI run",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          PR_HEAD_SHA: expression("github.event.workflow_run.head_sha"),
        };
      },
    ],
    [
      "posts the status on the head commit of the pull request",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          HEAD_SHA: expression("needs.select.outputs.head_sha"),
        };
      },
    ],
  ])("a report step that %s", (_name, change) => {
    expect(mutated(change)).toEqual([REPORT_ENV_MESSAGE]);
  });

  it.each([
    [
      "reads no event",
      (d: Mutable) => {
        delete idStep(d, "report").env?.EVENT;
      },
    ],
    [
      "is told that every run is a pull request",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          EVENT: "pull_request",
        };
      },
    ],
  ])("a report step that %s", (_name, change) => {
    expect(mutated(change)).toEqual([
      "the report step must receive github.event.workflow_run.event as EVENT",
    ]);
  });

  it.each([
    [
      "reads no head repository",
      (d: Mutable) => {
        delete idStep(d, "report").env?.HEAD_REPO;
      },
    ],
    [
      "reads the head repository from the base repository",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          HEAD_REPO: expression("github.repository"),
        };
      },
    ],
    [
      "reads no head branch",
      (d: Mutable) => {
        delete idStep(d, "report").env?.HEAD_BRANCH;
      },
    ],
    [
      "reads the head branch from the pull request title",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          HEAD_BRANCH: expression("github.event.workflow_run.display_title"),
        };
      },
    ],
  ])("a report step that %s", (_name, change) => {
    expect(mutated(change)).toEqual([
      "the report step must receive github.event.workflow_run.head_repository.full_name as HEAD_REPO and github.event.workflow_run.head_branch as HEAD_BRANCH",
    ]);
  });

  it.each(["kind", "pr", "head_sha", "node", "version", "reason"])(
    "a select job that stops exporting %s",
    (name) => {
      const problems = mutated((d) => {
        delete job(d, "select").outputs?.[name];
      });
      expect(problems).toEqual([
        `the select job must export the output ${name}`,
      ]);
    },
  );

  it("a select output wired to another step output", () => {
    const problems = mutated((d) => {
      const outputs = job(d, "select").outputs;
      if (outputs) outputs.kind = expression("steps.other.outputs.x");
    });
    expect(problems).toEqual(["the select job must export the output kind"]);
  });
});

describe("the gate job policy rejects", () => {
  const PERMISSIONS =
    "the gate job permissions must be exactly contents read and actions read";
  const DOWNLOAD =
    "the gate job must download node-pack once, from the triggering CI run (run-id github.event.workflow_run.id, github.token), and nothing else";
  const TOKEN =
    "the gate job may hand the workflow token only to the prepare step and to the node-pack download";
  const PHASES =
    "the gate job must run run-gates.ts prepare once, then run-gates.ts source once";
  const phase = (d: Mutable, name: string): Step => {
    const found = job(d, "gate").steps.find((s) =>
      s.run?.endsWith(`run-gates.ts ${name}`),
    );
    if (!found) throw new Error(`no ${name} step`);
    return found;
  };
  const download = (d: Mutable): Step => {
    const found = job(d, "gate").steps.find(
      (s) =>
        s.uses?.startsWith("actions/download-artifact@") &&
        s.with?.name === "node-pack",
    );
    if (!found) throw new Error("no node-pack download");
    return found;
  };

  it("the committed gate job holds exactly two read permissions and a token only on prepare", () => {
    const d = structuredClone(gate) as unknown as Mutable;
    expect(job(d, "gate").permissions).toEqual({
      contents: "read",
      actions: "read",
    });
    expect(phase(d, "prepare").env?.GITHUB_TOKEN).toBe(
      expression("github.token"),
    );
    expect(phase(d, "source").env).not.toHaveProperty("GITHUB_TOKEN");
    expect(download(d).with).toMatchObject({
      "run-id": expression("github.event.workflow_run.id"),
      "github-token": expression("github.token"),
    });
  });

  it.each([
    ["packages read", { contents: "read", packages: "read", actions: "read" }],
    ["no actions read", { contents: "read" }],
    ["no contents read", { actions: "read" }],
    [
      "pull-requests read",
      {
        contents: "read",
        actions: "read",
        "pull-requests": "read",
      },
    ],
    [
      "attestations read",
      {
        contents: "read",
        actions: "read",
        attestations: "read",
      },
    ],
    ["actions write", { contents: "read", actions: "write" }],
    [
      "id-token write",
      {
        contents: "read",
        actions: "read",
        "id-token": "write",
      },
    ],
    ["contents write", { contents: "write", actions: "read" }],
  ])("%s", (_name, permissions) => {
    const problems = mutated((d) => {
      job(d, "gate").permissions = permissions;
    });
    expect(problems).toContain(PERMISSIONS);
  });

  it.each(["select", "report"])("the packages permission in job %s", (id) => {
    const problems = mutated((d) => {
      const permissions = job(d, id).permissions ?? {};
      job(d, id).permissions = { ...permissions, packages: "read" };
    });
    expect(problems).toContain(
      `job ${id} may not ask for the packages permission`,
    );
  });

  it.each([
    ["no run-id, which reads this run", undefined],
    ["a literal run id", "123456"],
    ["this run", expression("github.run_id")],
    ["a run chosen by the pull request", expression("needs.select.outputs.pr")],
    [
      "the head repository run",
      expression("github.event.workflow_run.head_commit.id"),
    ],
  ])("a node-pack download from %s", (_name, runId) => {
    const problems = mutated((d) => {
      const inputs = download(d).with ?? {};
      if (runId === undefined) delete inputs["run-id"];
      else inputs["run-id"] = runId;
    });
    expect(problems).toEqual([DOWNLOAD]);
  });

  it("a node-pack download from another repository", () => {
    const problems = mutated((d) => {
      const inputs = download(d).with ?? {};
      inputs.repository = "evil/uipath-extensions";
    });
    expect(problems).toEqual([DOWNLOAD]);
  });

  it.each([
    ["no token", undefined],
    ["a secret", expression("secrets.OTHER_KEY")],
    ["a literal token", "ghp_x"],
  ])("a node-pack download with %s", (_name, token) => {
    const problems = mutated((d) => {
      const inputs = download(d).with ?? {};
      if (token === undefined) delete inputs["github-token"];
      else inputs["github-token"] = token;
    });
    expect(problems).toContain(DOWNLOAD);
  });

  it("a second node-pack download", () => {
    const problems = mutated((d) => {
      job(d, "gate").steps.push(structuredClone(download(d)));
    });
    expect(problems).toContain(DOWNLOAD);
  });

  it("no node-pack download", () => {
    const problems = mutated((d) => {
      const steps = job(d, "gate").steps;
      steps.splice(steps.indexOf(download(d)), 1);
    });
    expect(problems).toContain(DOWNLOAD);
  });

  it.each(["gate-library", "fetched", "source-diff", "gate-report"])(
    "a download of the %s artifact",
    (name) => {
      const problems = mutated((d) => {
        const extra = structuredClone(download(d));
        if (extra.with) {
          extra.with.name = name;
          delete extra.with["github-token"];
        }
        job(d, "gate").steps.push(extra);
      });
      expect(problems).toEqual([DOWNLOAD]);
    },
  );

  it.each([
    ["the gates step", "source"],
    ["a later step", "other"],
  ])("the workflow token in %s", (_name, target) => {
    const problems = mutated((d) => {
      const step =
        target === "source"
          ? phase(d, "source")
          : (job(d, "gate").steps.at(-1) as Step);
      step.env = { ...step.env, GITHUB_TOKEN: expression("github.token") };
    });
    expect(problems).toEqual([TOKEN]);
  });

  it("the workflow token as GH_TOKEN in the gates step", () => {
    const problems = mutated((d) => {
      const step = phase(d, "source");
      step.env = { ...step.env, GH_TOKEN: expression("github.token") };
    });
    expect(problems).toEqual([TOKEN]);
  });

  it.each([
    ["bracket notation with single quotes", "github['token']"],
    ["bracket notation with double quotes", 'github["token"]'],
    ["bracket notation with spaces", "github[ 'token' ]"],
    ["an upper case property", "github.TOKEN"],
    ["a dump of the whole github context", "toJSON(github)"],
    ["a dump with spaces", "toJSON( github )"],
  ])("the workflow token spelled as %s in the gates step", (_name, body) => {
    const problems = mutated((d) => {
      const step = phase(d, "source");
      step.env = { ...step.env, GH_TOKEN: expression(body) };
    });
    expect(problems).toEqual([TOKEN]);
  });

  it("the workflow token in the job env", () => {
    const problems = mutated((d) => {
      job(d, "gate").env = { GITHUB_TOKEN: expression("github.token") };
    });
    expect(problems).toEqual([TOKEN]);
  });

  it("the workflow token in the workflow env", () => {
    const problems = mutated((d) => {
      d.env = { GITHUB_TOKEN: expression("github.token") };
    });
    expect(problems).toEqual([TOKEN]);
  });

  it("the workflow token handed to the checkout", () => {
    const problems = mutated((d) => {
      const checkout = step(d, "gate", "actions/checkout@");
      if (checkout.with) checkout.with.token = expression("github.token");
    });
    expect(problems).toEqual([TOKEN]);
  });

  it("a prepare step without the token", () => {
    const problems = mutated((d) => {
      delete phase(d, "prepare").env?.GITHUB_TOKEN;
    });
    expect(problems).toEqual([
      "the gate prepare step must receive github.token as GITHUB_TOKEN",
    ]);
  });

  it("a prepare step that gets a secret", () => {
    const problems = mutated((d) => {
      const env = phase(d, "prepare").env;
      if (env) env.GITHUB_TOKEN = expression("secrets.OTHER_KEY");
    });
    expect(problems).toContain(
      "the gate prepare step must receive github.token as GITHUB_TOKEN",
    );
    expect(problems).toContain("job gate references secrets.OTHER_KEY");
  });

  it.each([
    [
      "the gates before prepare",
      (d: Mutable) => {
        const steps = job(d, "gate").steps;
        const [moved] = steps.splice(steps.indexOf(phase(d, "prepare")), 1);
        steps.push(moved as Step);
      },
    ],
    [
      "no prepare step",
      (d: Mutable) => {
        const steps = job(d, "gate").steps;
        steps.splice(steps.indexOf(phase(d, "prepare")), 1);
      },
    ],
    [
      "no gates step",
      (d: Mutable) => {
        const steps = job(d, "gate").steps;
        steps.splice(steps.indexOf(phase(d, "source")), 1);
      },
    ],
    [
      "a repeated gates step",
      (d: Mutable) => {
        job(d, "gate").steps.push(structuredClone(phase(d, "source")));
      },
    ],
    [
      "a repeated prepare step",
      (d: Mutable) => {
        job(d, "gate").steps.push(structuredClone(phase(d, "prepare")));
      },
    ],
  ])("%s", (_name, change) => {
    expect(mutated(change)).toContain(PHASES);
  });

  it.each([
    [
      "setup-node caching",
      (d: Mutable) => {
        const node = step(d, "gate", "actions/setup-node@");
        if (node.with) node.with.cache = "npm";
      },
    ],
    [
      "an actions/cache step",
      (d: Mutable) => {
        job(d, "gate").steps.push({
          uses: `actions/cache@${"a".repeat(40)}`,
        });
      },
    ],
  ])("%s in the gate job, which holds a registry token", (_name, change) => {
    expect(mutated(change)).toContain("the gate job may not use a cache");
  });

  const LINK =
    "the gate job must link the installed gate library with one step, after the npm install and before run-gates.ts source, and source must read that link as LIBRARY_DIR";
  const linkStep = (d: Mutable): Step => {
    const found = job(d, "gate").steps.find((s) => s.run?.includes("ln -s"));
    if (!found) throw new Error("no link step");
    return found;
  };
  const moveLink = (d: Mutable, to: (steps: Step[]) => number) => {
    const steps = job(d, "gate").steps;
    const [moved] = steps.splice(steps.indexOf(linkStep(d)), 1);
    steps.splice(to(steps), 0, moved as Step);
  };

  it.each([
    [
      "no link step",
      (d: Mutable) => {
        const steps = job(d, "gate").steps;
        steps.splice(steps.indexOf(linkStep(d)), 1);
      },
    ],
    [
      "a link to another folder",
      (d: Mutable) => {
        linkStep(d).run = linkStep(d).run?.replace(
          "node_modules/@uipath/uipath-extensions-gates",
          "nodes",
        );
      },
    ],
    [
      "a second step that writes into the library folder",
      (d: Mutable) => {
        job(d, "gate").steps.push({
          run: 'cp -R nodes "$RUNNER_TEMP/library"',
        });
      },
    ],
    [
      "a condition on the link step",
      (d: Mutable) => {
        linkStep(d).if = "false";
      },
    ],
    ["a link before the install", (d: Mutable) => moveLink(d, () => 0)],
    [
      "a link after the gates",
      (d: Mutable) => moveLink(d, (steps) => steps.length),
    ],
    [
      "another LIBRARY_DIR",
      (d: Mutable) => {
        const env = phase(d, "source").env;
        if (env) env.LIBRARY_DIR = expression("github.workspace");
      },
    ],
  ])("%s", (_name, change) => {
    expect(mutated(change)).toEqual([LINK]);
  });
});

describe("the membership job policy rejects", () => {
  const membership = (d: Mutable) => job(d, "membership");
  const app = (d: Mutable) =>
    step(d, "membership", "actions/create-github-app-token@");
  const appInputs = (d: Mutable): Record<string, unknown> => {
    const inputs = app(d).with;
    if (!inputs) throw new Error("no App token inputs");
    return inputs;
  };
  const mint =
    "the membership job must mint one App token, in the step app, with members read and no other permission";
  const tokens =
    "the membership job may hand its tokens only to the step that runs node --experimental-strip-types scripts/membership.ts";
  const script =
    "the membership job must run node --experimental-strip-types scripts/membership.ts once, in the step member, with exactly GH_TOKEN, MEMBERS_TOKEN, REPO and PR in its env";

  it.each([
    [
      "a second permission on the App token",
      (d: Mutable) => (appInputs(d)["permission-contents"] = "read"),
      mint,
    ],
    [
      "an App token without the members permission",
      (d: Mutable) => delete appInputs(d)["permission-members"],
      mint,
    ],
    [
      "an App token for another owner",
      (d: Mutable) => (appInputs(d).owner = "someone-else"),
      mint,
    ],
    [
      "the App token in the env of another step",
      (d: Mutable) => {
        step(d, "membership", "actions/setup-node@").env = {
          TOKEN: expression("steps.app.outputs.token"),
        };
      },
      tokens,
    ],
    [
      "the workflow token in another step",
      (d: Mutable) => {
        step(d, "membership", "actions/checkout@").env = {
          GH_TOKEN: expression("github.token"),
        };
      },
      tokens,
    ],
    [
      "another value in the env of the script step",
      (d: Mutable) => {
        idStep(d, "membership").env = {
          ...idStep(d, "membership").env,
          TITLE: expression("github.event.workflow_run.display_title"),
        };
      },
      script,
    ],
    [
      "a second command",
      (d: Mutable) => {
        membership(d).steps.push({ run: "curl https://example.com" });
      },
      'the membership job runs "curl https://example.com", which it may not',
    ],
    [
      "another action",
      (d: Mutable) => {
        membership(d).steps.push({
          uses: `actions/github-script@${"a".repeat(40)}`,
        });
      },
      `the membership job uses actions/github-script@${"a".repeat(40)}, which it may not`,
    ],
    [
      "a write permission",
      (d: Mutable) => {
        membership(d).permissions = {
          contents: "read",
          "pull-requests": "write",
        };
      },
      "the membership job permissions must be exactly contents read and pull-requests read",
    ],
    [
      "a run for a pull request that changes no node",
      (d: Mutable) => delete membership(d).if,
      "the membership job must need select and run only for a node pull request (if: needs.select.outputs.kind == 'source' || needs.select.outputs.kind == 'invalid')",
    ],
    [
      "a fixed output",
      (d: Mutable) => (membership(d).outputs = { member: "true" }),
      "the membership job must export member from the step member and nothing else",
    ],
    [
      "a job level env",
      (d: Mutable) => (membership(d).env = { NODE_ENV: "production" }),
      "the membership job may not set a job level env",
    ],
    [
      "another secret",
      (d: Mutable) =>
        (appInputs(d)["private-key"] = expression("secrets.OTHER_KEY")),
      "job membership references secrets.OTHER_KEY",
    ],
    [
      "no environment",
      (d: Mutable) => delete membership(d).environment,
      "job membership must name the environment members",
    ],
    [
      "a report step that decides the membership itself",
      (d: Mutable) => {
        idStep(d, "report").env = {
          ...idStep(d, "report").env,
          MEMBER: "true",
        };
      },
      "the report step must read needs.membership.outputs.member as MEMBER and nothing else",
    ],
  ])("%s", (_name, change, message) => {
    expect(mutated(change)).toContain(message);
  });
});

describe("the cache policy rejects", () => {
  const withCache = (
    doc: Doc,
    id: string,
    permissions: Record<string, string>,
    extra: Record<string, unknown> = {},
  ): Doc => {
    const copy = structuredClone(doc) as unknown as Mutable;
    const target = job(copy, id);
    target.permissions = permissions;
    Object.assign(target, extra);
    target.steps.push({
      uses: `actions/setup-node@${"a".repeat(40)}`,
      with: { cache: "npm" },
    });
    return copy as unknown as Doc;
  };

  it("setup-node caching in a job with id-token", () => {
    expect(
      cacheProblems(withCache(ci, "verify", { "id-token": "write" })),
    ).toEqual([
      "job verify holds id-token, a secret or contents write and may not use a cache",
    ]);
  });

  it("actions/cache in a job with contents write", () => {
    const doc = structuredClone(ci) as unknown as Mutable;
    const target = job(doc, "verify");
    target.permissions = { contents: "write" };
    target.steps.push({ uses: `actions/cache/restore@${"a".repeat(40)}` });
    expect(cacheProblems(doc as unknown as Doc)).toEqual([
      "job verify holds id-token, a secret or contents write and may not use a cache",
    ]);
  });

  it("a setup-uv step with enable-cache absent in a privileged job", () => {
    const doc = structuredClone(gate) as unknown as Mutable;
    job(doc, "membership").steps.push({
      uses: `astral-sh/setup-uv@${"a".repeat(40)}`,
    });
    expect(cacheProblems(doc as unknown as Doc)).toEqual([
      "job membership holds id-token, a secret or contents write and may not use a cache",
    ]);
  });

  it("a cache in a job that reads a secret", () => {
    const doc = withCache(gate, "membership", { contents: "read" });
    expect(cacheProblems(doc)).toEqual([
      "job membership holds id-token, a secret or contents write and may not use a cache",
    ]);
  });

  it("a cache in a job that names an environment", () => {
    const doc = withCache(
      gate,
      "gate",
      { contents: "read" },
      { environment: "gate" },
    );
    expect(cacheProblems(doc)).toContain(
      "job gate holds id-token, a secret or contents write and may not use a cache",
    );
  });

  it("a cache in a job that inherits write-all", () => {
    const doc = {
      permissions: "write-all",
      jobs: { build: { steps: [{ uses: `actions/cache@${"a".repeat(40)}` }] } },
    } as Doc;
    expect(cacheProblems(doc)).toHaveLength(1);
  });
});

describe("the ci policy rejects", () => {
  it.each([true, "false", undefined])("rejects uv enable-cache %s", (value) => {
    expect(
      mutatedCi((d) => {
        const uv = step(d, "node-tests", "astral-sh/setup-uv@");
        uv.with = { ...uv.with };
        if (value === undefined) delete uv.with["enable-cache"];
        else uv.with["enable-cache"] = value;
      }),
    ).toContain("the node-tests job must disable the uv cache");
  });

  const pack = (d: Mutable) => job(d, "pack");
  const phase = (d: Mutable, name: string): Step => {
    const found = pack(d).steps.find((s) =>
      s.run?.endsWith(`pack-node.ts ${name}`),
    );
    if (!found) throw new Error(`no ${name} step`);
    return found;
  };
  const nodeTests = (d: Mutable) => job(d, "node-tests");
  const testPhase = (d: Mutable, name: string): Step => {
    const found = nodeTests(d).steps.find((s) =>
      s.run?.endsWith(`pack-node.ts ${name}`),
    );
    if (!found) throw new Error(`no node-tests ${name} step`);
    return found;
  };

  it.each([
    [
      "a fifth job",
      (d: Mutable) => (d.jobs.extra = structuredClone(pack(d))),
      "ci.yml must have the jobs verify, pack, node-tests, starter and no other",
    ],
    [
      "the token in a workflow env",
      (d: Mutable) => (d.env = { GITHUB_TOKEN: expression("github.token") }),
      "ci.yml hands the workflow token to every step through a workflow or job env",
    ],
    [
      "the token in the pack job env",
      (d: Mutable) =>
        (pack(d).env = { GITHUB_TOKEN: expression("github.token") }),
      "ci.yml hands the workflow token to every step through a workflow or job env",
    ],
    [
      "a write permission in pack",
      (d: Mutable) =>
        (pack(d).permissions = { contents: "write", packages: "read" }),
      "job pack has a write permission",
    ],
    [
      "packages read in pack",
      (d: Mutable) =>
        (pack(d).permissions = { contents: "read", packages: "read" }),
      "job pack may not ask for the packages permission",
    ],
    [
      "packages read in pack, which also differs from the pack shape",
      (d: Mutable) =>
        (pack(d).permissions = { contents: "read", packages: "read" }),
      "the pack job permissions must be exactly contents read",
    ],
    [
      "no permissions in pack",
      (d: Mutable) => delete pack(d).permissions,
      "the pack job permissions must be exactly contents read",
    ],
    [
      "read-all in verify, which grants packages read",
      (d: Mutable) => (job(d, "verify").permissions = "read-all" as never),
      "job verify permissions must be a mapping, not a string",
    ],
    [
      "write-all in pack",
      (d: Mutable) => (pack(d).permissions = "write-all" as never),
      "job pack permissions must be a mapping, not a string",
    ],
    [
      "packages read in verify",
      (d: Mutable) =>
        (job(d, "verify").permissions = { contents: "read", packages: "read" }),
      "job verify may not ask for the packages permission",
    ],
    [
      "an environment in pack",
      (d: Mutable) => (pack(d).environment = "pack"),
      "job pack may not name an environment",
    ],
    [
      "a secret in pack",
      (d: Mutable) =>
        (phase(d, "pack").env = { X: expression("secrets.OTHER_KEY") }),
      "job pack references secrets.OTHER_KEY",
    ],
    [
      "a cache in pack",
      (d: Mutable) => {
        const node = step(d, "pack", "actions/setup-node");
        if (node.with) node.with.cache = "npm";
      },
      "the pack job may not cache",
    ],
    [
      "uv caching in pack",
      (d: Mutable) => {
        const uv = step(d, "pack", "astral-sh/setup-uv@");
        if (uv.with) uv.with["enable-cache"] = true;
      },
      "the pack job may not cache",
    ],
    [
      "an unpinned uv version in pack",
      (d: Mutable) => {
        const uv = step(d, "pack", "astral-sh/setup-uv@");
        if (uv.with) delete uv.with.version;
      },
      "the pack job must pin uv to 0.13.4",
    ],
    [
      "no uv setup in pack",
      (d: Mutable) => {
        pack(d).steps = pack(d).steps.filter(
          (s) => !s.uses?.startsWith("astral-sh/setup-uv@"),
        );
      },
      "the pack job must set up uv once before pack-node.ts pack, with no if or continue-on-error",
    ],
    [
      "a conditional uv setup in pack",
      (d: Mutable) => {
        step(d, "pack", "astral-sh/setup-uv@").if = "false";
      },
      "the pack job must set up uv once before pack-node.ts pack, with no if or continue-on-error",
    ],
    [
      "a uv setup after the pack step",
      (d: Mutable) => {
        const uv = step(d, "pack", "astral-sh/setup-uv@");
        pack(d).steps = [...pack(d).steps.filter((s) => s !== uv), uv];
      },
      "the pack job must set up uv once before pack-node.ts pack, with no if or continue-on-error",
    ],
    [
      "a string enable-cache in pack",
      (d: Mutable) => {
        const uv = step(d, "pack", "astral-sh/setup-uv@");
        if (uv.with) uv.with["enable-cache"] = "false";
      },
      "the pack job may not cache",
    ],
    [
      "a third-party action in pack",
      (d: Mutable) =>
        pack(d).steps.push({ uses: `actions/cache@${"a".repeat(40)}` }),
      `job pack uses actions/cache@${"a".repeat(40)}, which it may not`,
    ],
    [
      "another command in pack",
      (d: Mutable) => pack(d).steps.push({ run: "npm test" }),
      'job pack runs "npm test", which it may not',
    ],
    [
      "a root install that runs scripts",
      (d: Mutable) => pack(d).steps.push({ run: "npm ci" }),
      'job pack runs "npm ci", which it may not',
    ],
    [
      "a command built at run time",
      (d: Mutable) =>
        pack(d).steps.push({
          run: "node --experimental-strip-types scripts/pack-node.ts pack $(id)",
        }),
      "job pack builds a command from text at run time",
    ],
    [
      "a step in another directory",
      (d: Mutable) => (phase(d, "pack")["working-directory"] = "nodes"),
      "job pack may not run a step in another directory",
    ],
    [
      "the token given to the pack step",
      (d: Mutable) =>
        (phase(d, "pack").env = { GITHUB_TOKEN: expression("github.token") }),
      "job pack hands the workflow token to a step other than fetch-history",
    ],
    [
      "the token given to plan",
      (d: Mutable) =>
        (phase(d, "plan").env = { GITHUB_TOKEN: expression("github.token") }),
      "job pack hands the workflow token to a step other than fetch-history",
    ],
    [
      "the token given to the install step",
      (d: Mutable) =>
        (phase(d, "install").env = {
          GITHUB_TOKEN: expression("github.token"),
        }),
      "job pack hands the workflow token to a step other than fetch-history",
    ],
    [
      "an env on the install step",
      (d: Mutable) => (phase(d, "install").env = { X: "1" }),
      "the pack install step may not have an env",
    ],
    [
      "a token that reaches GitHub Packages through NODE_AUTH_TOKEN",
      (d: Mutable) =>
        (phase(d, "install").env = {
          NODE_AUTH_TOKEN: expression("secrets.GITHUB_TOKEN"),
        }),
      "the pack install step may not have an env",
    ],
    [
      "pack before install",
      (d: Mutable) => {
        const steps = pack(d).steps;
        const at = steps.indexOf(phase(d, "install"));
        const [moved] = steps.splice(at, 1);
        steps.push(moved as Step);
      },
      "the pack job must run pack-node.ts plan, install and pack once each, in that order",
    ],
    [
      "a repeated pack phase",
      (d: Mutable) => pack(d).steps.push(structuredClone(phase(d, "pack"))),
      "the pack job must run pack-node.ts plan, install and pack once each, in that order",
    ],
    [
      "a repeated install phase",
      (d: Mutable) => {
        const steps = pack(d).steps;
        steps.splice(
          steps.indexOf(phase(d, "install")),
          0,
          structuredClone(phase(d, "install")),
        );
      },
      "the pack job must run pack-node.ts plan, install and pack once each, in that order",
    ],
    [
      "a checkout of another ref",
      (d: Mutable) => {
        const checkout = step(d, "pack", "actions/checkout@");
        if (checkout.with) delete checkout.with.ref;
      },
      "the pack job must check out the pull request head sha",
    ],
    [
      "a renamed artifact",
      (d: Mutable) => {
        const upload = step(d, "pack", "actions/upload-artifact@");
        if (upload.with) upload.with.name = "nupkg";
      },
      "the pack artifact must be node-pack, read from runner.temp/node-pack, and fail when empty",
    ],
    [
      "an artifact that ignores a missing file",
      (d: Mutable) => {
        const upload = step(d, "pack", "actions/upload-artifact@");
        if (upload.with) upload.with["if-no-files-found"] = "warn";
      },
      "the pack artifact must be node-pack, read from runner.temp/node-pack, and fail when empty",
    ],
    [
      "a pack job with no timeout",
      (d: Mutable) => delete pack(d)["timeout-minutes"],
      "job pack needs timeout-minutes",
    ],
    ...(["verify", "pack", "node-tests", "starter"] as const).flatMap(
      (id): [string, (d: Mutable) => void, string][] => {
        const message = `the ${id} job must run scripts/check-root-lockfile.ts before npm ci, with no if or continue-on-error`;
        const check = (d: Mutable) => {
          const found = job(d, id).steps.find((s) =>
            s.run?.includes("check-root-lockfile.ts"),
          );
          if (!found) throw new Error(`no root lockfile check in ${id}`);
          return found;
        };
        return [
          [
            `a ${id} job with no root lockfile check`,
            (d) => {
              const target = job(d, id);
              target.steps = target.steps.filter((s) => s !== check(d));
            },
            message,
          ],
          [
            `a ${id} job that installs before the root lockfile check`,
            (d) => {
              job(d, id).steps.unshift({ run: "npm ci" });
            },
            message,
          ],
          [
            `a ${id} job whose root lockfile check has an if`,
            (d) => {
              check(d).if = "github.actor != 'x'";
            },
            message,
          ],
          [
            `a ${id} job whose root lockfile check may fail`,
            (d) => {
              check(d)["continue-on-error"] = true;
            },
            message,
          ],
          [
            `a ${id} job whose npm ci runs after a failed root lockfile check`,
            (d) => {
              const install = job(d, id).steps.find((s) =>
                s.run?.includes("npm ci"),
              );
              if (!install) throw new Error(`no npm ci in ${id}`);
              install.if = "always()";
            },
            message,
          ],
        ];
      },
    ),
    [
      "no node-tests job",
      (d: Mutable) => delete d.jobs["node-tests"],
      "ci.yml must have the jobs verify, pack, node-tests, starter and no other",
    ],
    [
      "packages read in node-tests",
      (d: Mutable) =>
        (nodeTests(d).permissions = { contents: "read", packages: "read" }),
      "the node-tests job permissions must be exactly contents read",
    ],
    [
      "a write permission in node-tests",
      (d: Mutable) => (nodeTests(d).permissions = { contents: "write" }),
      "job node-tests has a write permission",
    ],
    [
      "a node-tests job with no timeout",
      (d: Mutable) => delete nodeTests(d)["timeout-minutes"],
      "job node-tests needs timeout-minutes",
    ],
    [
      "the token in the node-tests job env",
      (d: Mutable) =>
        (nodeTests(d).env = { GITHUB_TOKEN: expression("github.token") }),
      "ci.yml hands the workflow token to every step through a workflow or job env",
    ],
    [
      "the token given to the test step",
      (d: Mutable) =>
        (testPhase(d, "test").env = {
          GITHUB_TOKEN: expression("github.token"),
        }),
      "job node-tests hands the workflow token to a step",
    ],
    [
      "the token given to the plan step",
      (d: Mutable) =>
        (testPhase(d, "plan").env = {
          GITHUB_TOKEN: expression("github.token"),
        }),
      "job node-tests hands the workflow token to a step",
    ],
    [
      "a secret in node-tests",
      (d: Mutable) =>
        (testPhase(d, "test").env = {
          X: expression("secrets.OTHER_KEY"),
        }),
      "job node-tests references secrets.OTHER_KEY",
    ],
    [
      "an environment in node-tests",
      (d: Mutable) => (nodeTests(d).environment = "library"),
      "job node-tests may not name an environment",
    ],
    [
      "a cache in node-tests",
      (d: Mutable) => {
        const node = step(d, "node-tests", "actions/setup-node");
        if (node.with) node.with.cache = "npm";
      },
      "the node-tests job may not cache",
    ],
    [
      "setup-node in node-tests with no package-manager-cache input",
      (d: Mutable) => {
        const node = step(d, "node-tests", "actions/setup-node");
        if (node.with) delete node.with["package-manager-cache"];
      },
      "the node-tests job must set package-manager-cache to false on setup-node",
    ],
    [
      "setup-node in node-tests with package-manager-cache true",
      (d: Mutable) => {
        const node = step(d, "node-tests", "actions/setup-node");
        if (node.with) node.with["package-manager-cache"] = true;
      },
      "the node-tests job must set package-manager-cache to false on setup-node",
    ],
    [
      "setup-node in node-tests with package-manager-cache as the string false",
      (d: Mutable) => {
        const node = step(d, "node-tests", "actions/setup-node");
        if (node.with) node.with["package-manager-cache"] = "false";
      },
      "the node-tests job must set package-manager-cache to false on setup-node",
    ],
    [
      "a node-tests plan step that maps the base sha to the head sha",
      (d: Mutable) => {
        testPhase(d, "plan").env = {
          BASE_SHA: expression("github.event.pull_request.head.sha"),
          HEAD_SHA: expression("github.event.pull_request.head.sha"),
        };
      },
      "the node-tests plan step must receive the pull request base sha as BASE_SHA and the head sha as HEAD_SHA, and nothing else",
    ],
    [
      "a node-tests plan step that reads no merge queue commit",
      (d: Mutable) => {
        testPhase(d, "plan").env = {
          BASE_SHA: expression("github.event.pull_request.base.sha"),
          HEAD_SHA: expression("github.event.pull_request.head.sha"),
        };
      },
      "the node-tests plan step must receive the pull request base sha as BASE_SHA and the head sha as HEAD_SHA, and nothing else",
    ],
    [
      "a node-tests plan step with no env",
      (d: Mutable) => {
        delete testPhase(d, "plan").env;
      },
      "the node-tests plan step must receive the pull request base sha as BASE_SHA and the head sha as HEAD_SHA, and nothing else",
    ],
    [
      "a node-tests plan step with an extra env entry",
      (d: Mutable) => {
        const plan = testPhase(d, "plan");
        plan.env = { ...plan.env, EXTRA: "1" };
      },
      "the node-tests plan step must receive the pull request base sha as BASE_SHA and the head sha as HEAD_SHA, and nothing else",
    ],
    [
      "NODE_ID in the workflow env",
      (d: Mutable) => {
        d.env = { ...d.env, NODE_ID: "nodes/acme/other" };
      },
      "the node-tests job may not set NODE_ID in any env, because it makes plan pick a node without reading the pull request diff",
    ],
    [
      "NODE_ID in the node-tests job env",
      (d: Mutable) => {
        nodeTests(d).env = { NODE_ID: "nodes/acme/other" };
      },
      "the node-tests job may not set NODE_ID in any env, because it makes plan pick a node without reading the pull request diff",
    ],
    [
      "NODE_ID in the node-tests plan step env",
      (d: Mutable) => {
        const plan = testPhase(d, "plan");
        plan.env = { ...plan.env, NODE_ID: "nodes/acme/other" };
      },
      "the node-tests job may not set NODE_ID in any env, because it makes plan pick a node without reading the pull request diff",
    ],
    [
      "NODE_ID in the node-tests test step env",
      (d: Mutable) => {
        testPhase(d, "test").env = { NODE_ID: "nodes/acme/other" };
      },
      "the node-tests job may not set NODE_ID in any env, because it makes plan pick a node without reading the pull request diff",
    ],
    [
      "a checkout of another ref in node-tests",
      (d: Mutable) => {
        const checkout = step(d, "node-tests", "actions/checkout@");
        if (checkout.with) delete checkout.with.ref;
      },
      "the node-tests job must check out the pull request head sha",
    ],
    [
      "a node-tests checkout that keeps the credentials",
      (d: Mutable) => {
        const checkout = step(d, "node-tests", "actions/checkout@");
        if (checkout.with) checkout.with["persist-credentials"] = true;
      },
      "job node-tests step 0 checks out without persist-credentials: false",
    ],
    [
      "another action in node-tests",
      (d: Mutable) =>
        nodeTests(d).steps.push({ uses: `actions/cache@${"a".repeat(40)}` }),
      `job node-tests uses actions/cache@${"a".repeat(40)}, which it may not`,
    ],
    [
      "another command in node-tests",
      (d: Mutable) => nodeTests(d).steps.push({ run: "npm test" }),
      'job node-tests runs "npm test", which it may not',
    ],
    [
      "a root install that runs scripts in node-tests",
      (d: Mutable) => nodeTests(d).steps.push({ run: "npm ci" }),
      'job node-tests runs "npm ci", which it may not',
    ],
    [
      "the install or pack phase in node-tests",
      (d: Mutable) =>
        nodeTests(d).steps.push({
          run: "node --experimental-strip-types scripts/pack-node.ts install",
        }),
      'job node-tests runs "node --experimental-strip-types scripts/pack-node.ts install", which it may not',
    ],
    [
      "a command built at run time in node-tests",
      (d: Mutable) =>
        nodeTests(d).steps.push({
          run: "node --experimental-strip-types scripts/pack-node.ts test $(id)",
        }),
      "job node-tests builds a command from text at run time",
    ],
    [
      "a step in another directory in node-tests",
      (d: Mutable) => (testPhase(d, "test")["working-directory"] = "nodes"),
      "job node-tests may not run a step in another directory",
    ],
    [
      "no test phase in node-tests",
      (d: Mutable) => {
        nodeTests(d).steps = nodeTests(d).steps.filter(
          (s) => !s.run?.endsWith("pack-node.ts test"),
        );
      },
      "the node-tests job must run pack-node.ts plan and test once each, in that order",
    ],
    [
      "a repeated test phase in node-tests",
      (d: Mutable) =>
        nodeTests(d).steps.push(structuredClone(testPhase(d, "test"))),
      "the node-tests job must run pack-node.ts plan and test once each, in that order",
    ],
    [
      "test before plan in node-tests",
      (d: Mutable) => {
        const steps = nodeTests(d).steps;
        const [moved] = steps.splice(steps.indexOf(testPhase(d, "plan")), 1);
        steps.push(moved as Step);
      },
      "the node-tests job must run pack-node.ts plan and test once each, in that order",
    ],
    [
      "a condition on the node-tests job",
      (d: Mutable) => {
        nodeTests(d).if = "github.actor != 'octocat'";
      },
      "the node-tests job and its steps may not set if or continue-on-error",
    ],
    [
      "continue-on-error on the node-tests job",
      (d: Mutable) => {
        nodeTests(d)["continue-on-error"] = true;
      },
      "the node-tests job and its steps may not set if or continue-on-error",
    ],
    [
      "a condition on the test step",
      (d: Mutable) => {
        testPhase(d, "test").if = "false";
      },
      "the node-tests job and its steps may not set if or continue-on-error",
    ],
    [
      "continue-on-error on the test step",
      (d: Mutable) => {
        testPhase(d, "test")["continue-on-error"] = true;
      },
      "the node-tests job and its steps may not set if or continue-on-error",
    ],
  ])("%s", (_name, change, message) => {
    expect(mutatedCi(change)).toContain(message);
  });
});

describe("the ci trigger policy rejects", () => {
  it.each([
    [
      "a ci.yml that does not run in the merge queue",
      (d: Mutable) => {
        delete d.on.merge_group;
      },
    ],
    [
      "a ci.yml that runs only in the merge queue",
      (d: Mutable) => {
        delete d.on.pull_request;
      },
    ],
    [
      "a ci.yml that also runs on push",
      (d: Mutable) => {
        d.on.push = {};
      },
    ],
  ])("%s", (_name, change) => {
    expect(mutatedCi(change)).toEqual([
      "ci.yml must run only on pull_request and merge_group",
    ]);
  });
});

describe("the ci shallow checkout policy rejects", () => {
  const FETCH = "node --experimental-strip-types scripts/fetch-history.ts";
  const fetchStep = (d: Mutable, id: string): Step => {
    const found = job(d, id).steps.find((s) => s.run?.startsWith(FETCH));
    if (!found) throw new Error(`no fetch-history step in ${id}`);
    return found;
  };
  const message = (id: string) =>
    `the ${id} job must run "${id === "verify" ? `${FETCH} --doc-markers` : FETCH}" once, before the step that reads the history, with no if or continue-on-error`;
  const depth = (id: string) =>
    `the ${id} job must check out with fetch-depth 1, because fetch-history reads the commits it needs`;

  it.each(["verify", "pack", "node-tests"])(
    "a full history checkout in %s",
    (id) => {
      expect(
        mutatedCi((d) => {
          const checkout = step(d, id, "actions/checkout@");
          if (checkout.with) checkout.with["fetch-depth"] = 0;
        }),
      ).toContain(depth(id));
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "a checkout in %s that leaves fetch-depth out",
    (id) => {
      expect(
        mutatedCi((d) => {
          const checkout = step(d, id, "actions/checkout@");
          if (checkout.with) delete checkout.with["fetch-depth"];
        }),
      ).toContain(depth(id));
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "no fetch-history step in %s",
    (id) => {
      expect(
        mutatedCi((d) => {
          const steps = job(d, id).steps;
          steps.splice(steps.indexOf(fetchStep(d, id)), 1);
        }),
      ).toContain(message(id));
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "a fetch-history step in %s that is skipped",
    (id) => {
      expect(
        mutatedCi((d) => {
          fetchStep(d, id)["continue-on-error"] = true;
        }),
      ).toContain(message(id));
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "a fetch-history step in %s that runs last",
    (id) => {
      expect(
        mutatedCi((d) => {
          const steps = job(d, id).steps;
          const [moved] = steps.splice(steps.indexOf(fetchStep(d, id)), 1);
          steps.push(moved as Step);
        }),
      ).toContain(message(id));
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "a fetch-history step in %s with extra env",
    (id) => {
      expect(
        mutatedCi((d) => {
          const fetch = fetchStep(d, id);
          fetch.env = { ...fetch.env, X: "1" };
        }),
      ).toContain(
        `the ${id} fetch-history step must receive the pull request base sha as BASE_SHA, the head sha as HEAD_SHA and github.token as GH_TOKEN, and nothing else`,
      );
    },
  );

  it.each(["verify", "pack", "node-tests"])(
    "a fetch-history step in %s without the token",
    (id) => {
      expect(
        mutatedCi((d) => {
          delete fetchStep(d, id).env?.GH_TOKEN;
        }),
      ).toContain(
        `the ${id} fetch-history step must receive the pull request base sha as BASE_SHA, the head sha as HEAD_SHA and github.token as GH_TOKEN, and nothing else`,
      );
    },
  );

  it.each(["pack", "node-tests"])("the token in the plan step of %s", (id) => {
    expect(
      mutatedCi((d) => {
        const plan = job(d, id).steps.find((s) =>
          s.run?.endsWith("pack-node.ts plan"),
        );
        if (plan) {
          plan.env = { ...plan.env, GH_TOKEN: expression("github.token") };
        }
      }).length,
    ).toBeGreaterThan(0);
  });

  it.each([
    [
      "pack",
      "pack",
      "job pack hands the workflow token to a step other than fetch-history",
    ],
    ["node-tests", "test", "job node-tests hands the workflow token to a step"],
  ])("a step in %s that fetches and also runs %s", (id, phase, message) => {
    expect(
      mutatedCi((d) => {
        fetchStep(d, id).run =
          `${FETCH}\nnode --experimental-strip-types scripts/pack-node.ts ${phase}`;
      }),
    ).toContain(message);
  });
});

describe("the starter job policy rejects", () => {
  const starter = (d: Mutable) => job(d, "starter");
  const command = (d: Mutable, run: string): Step => {
    const found = starter(d).steps.find((s) => s.run === run);
    if (!found) throw new Error(`no starter step that runs ${run}`);
    return found;
  };
  const ORDER =
    "the starter job must run the root lockfile check, install, lint, typecheck and test once each, in that order";
  const DIRECTORY =
    "the starter job must run each npm step in working-directory starter";
  const CHECKOUT =
    "the starter job must check out the pull request head sha with persist-credentials false";
  const SETUP_CACHE =
    "the starter job may not set cache or registry-url on setup-node";
  const SETUP_MANAGER =
    "the starter job must set package-manager-cache to false on setup-node";
  const UNSET =
    "the starter job and its steps may not set env, if or continue-on-error";
  const WORKFLOW_ENV =
    "the workflow env must be unset while the starter job runs, because every step inherits it and an npm setting such as NPM_CONFIG_SCRIPT_SHELL changes what the npm commands run";
  const SHELL = "the starter job and its steps may not set shell or defaults";
  const HIDING_SHELL = "bash -c 'bash \"$1\" || true' _ {0}";

  it.each([
    [
      "no starter job",
      (d: Mutable) => delete d.jobs.starter,
      "ci.yml must have the jobs verify, pack, node-tests, starter and no other",
    ],
    [
      "packages read in starter",
      (d: Mutable) =>
        (starter(d).permissions = { contents: "read", packages: "read" }),
      "the starter job permissions must be exactly contents read",
    ],
    [
      "a write permission in starter",
      (d: Mutable) => (starter(d).permissions = { contents: "write" }),
      "job starter has a write permission",
    ],
    [
      "a starter job with no timeout",
      (d: Mutable) => delete starter(d)["timeout-minutes"],
      "job starter needs timeout-minutes",
    ],
    [
      "an environment in starter",
      (d: Mutable) => (starter(d).environment = "library"),
      "job starter may not name an environment",
    ],
    [
      "the token given to the lint step through an env",
      (d: Mutable) =>
        (command(d, "npm run lint").env = {
          GITHUB_TOKEN: expression("github.token"),
        }),
      UNSET,
    ],
    [
      "another action in starter",
      (d: Mutable) =>
        starter(d).steps.push({ uses: `actions/cache@${"a".repeat(40)}` }),
      `job starter uses actions/cache@${"a".repeat(40)}, which it may not`,
    ],
    [
      "a checkout of another ref in starter",
      (d: Mutable) => {
        const checkout = step(d, "starter", "actions/checkout@");
        if (checkout.with) checkout.with.ref = "main";
      },
      CHECKOUT,
    ],
    [
      "a checkout in starter that keeps the credentials",
      (d: Mutable) => {
        const checkout = step(d, "starter", "actions/checkout@");
        if (checkout.with) delete checkout.with["persist-credentials"];
      },
      CHECKOUT,
    ],
    [
      "a cache in starter",
      (d: Mutable) => {
        const node = step(d, "starter", "actions/setup-node@");
        if (node.with) node.with.cache = "npm";
      },
      SETUP_CACHE,
    ],
    [
      "a registry url in starter",
      (d: Mutable) => {
        const node = step(d, "starter", "actions/setup-node@");
        if (node.with) node.with["registry-url"] = "https://npm.pkg.github.com";
      },
      SETUP_CACHE,
    ],
    [
      "setup-node in starter with no package-manager-cache input",
      (d: Mutable) => {
        const node = step(d, "starter", "actions/setup-node@");
        if (node.with) delete node.with["package-manager-cache"];
      },
      SETUP_MANAGER,
    ],
    [
      "setup-node in starter with package-manager-cache true",
      (d: Mutable) => {
        const node = step(d, "starter", "actions/setup-node@");
        if (node.with) node.with["package-manager-cache"] = true;
      },
      SETUP_MANAGER,
    ],
    [
      "an env on the starter job",
      (d: Mutable) => {
        starter(d).env = { CI: "true" };
      },
      UNSET,
    ],
    [
      "an env on the test step",
      (d: Mutable) => {
        command(d, "npm test").env = { CI: "true" };
      },
      UNSET,
    ],
    [
      "an npm shell override in the workflow env",
      (d: Mutable) => {
        d.env = { NPM_CONFIG_SCRIPT_SHELL: "/bin/true" };
      },
      WORKFLOW_ENV,
    ],
    [
      "an empty workflow env",
      (d: Mutable) => {
        d.env = {};
      },
      WORKFLOW_ENV,
    ],
    [
      "a condition on the starter job",
      (d: Mutable) => {
        starter(d).if = "github.actor != 'octocat'";
      },
      UNSET,
    ],
    [
      "a condition on the lint step",
      (d: Mutable) => {
        command(d, "npm run lint").if = "false";
      },
      UNSET,
    ],
    [
      "continue-on-error on the starter job",
      (d: Mutable) => {
        starter(d)["continue-on-error"] = true;
      },
      UNSET,
    ],
    [
      "continue-on-error on the typecheck step",
      (d: Mutable) => {
        command(d, "npm run typecheck")["continue-on-error"] = true;
      },
      UNSET,
    ],
    [
      "a shell on the test step that hides a failure",
      (d: Mutable) => {
        command(d, "npm test").shell = HIDING_SHELL;
      },
      SHELL,
    ],
    [
      "job defaults that set a shell for the starter job",
      (d: Mutable) => {
        starter(d).defaults = { run: { shell: HIDING_SHELL } };
      },
      SHELL,
    ],
    [
      "workflow defaults that set a shell for every job",
      (d: Mutable) => {
        d.defaults = { run: { shell: HIDING_SHELL } };
      },
      "ci.yml may not set workflow level defaults",
    ],
    [
      "another command in starter",
      (d: Mutable) =>
        starter(d).steps.push({
          run: "npm run build",
          "working-directory": "starter",
        }),
      'job starter runs "npm run build", which it may not',
    ],
    [
      "an install that runs scripts in starter",
      (d: Mutable) => {
        command(d, "npm ci --ignore-scripts").run = "npm ci";
      },
      'job starter runs "npm ci", which it may not',
    ],
    [
      "a command built at run time in starter",
      (d: Mutable) => {
        command(d, "npm test").run = "npm test $(id)";
      },
      "job starter builds a command from text at run time",
    ],
    [
      "an npm step with no working directory",
      (d: Mutable) => {
        delete command(d, "npm run lint")["working-directory"];
      },
      DIRECTORY,
    ],
    [
      "an npm step in another directory",
      (d: Mutable) => {
        command(d, "npm test")["working-directory"] = "nodes";
      },
      DIRECTORY,
    ],
    [
      "no test step in starter",
      (d: Mutable) => {
        starter(d).steps = starter(d).steps.filter((s) => s.run !== "npm test");
      },
      ORDER,
    ],
    [
      "a repeated lint step in starter",
      (d: Mutable) =>
        starter(d).steps.push(structuredClone(command(d, "npm run lint"))),
      ORDER,
    ],
    [
      "typecheck before lint in starter",
      (d: Mutable) => {
        const steps = starter(d).steps;
        const [moved] = steps.splice(
          steps.indexOf(command(d, "npm run typecheck")),
          1,
        );
        steps.splice(
          steps.indexOf(command(d, "npm run lint")),
          0,
          moved as Step,
        );
      },
      ORDER,
    ],
  ])("%s", (_name, change, message) => {
    expect(mutatedCi(change)).toContain(message);
  });
});

describe("the verify job policy", () => {
  const MESSAGE =
    "job verify must link the gate library, then run lint, typecheck, test, check-skips and docs:check once each, in order, with no if or continue-on-error";
  const CHECK_SKIPS = "node --experimental-strip-types scripts/check-skips.ts";
  const verifySteps = (d: Mutable) => job(d, "verify").steps;
  const runStep = (d: Mutable, prefix: string): Step => {
    const found = verifySteps(d).find((s) => s.run?.startsWith(prefix));
    if (!found) throw new Error(`no ${prefix} step in verify`);
    return found;
  };
  const drop = (d: Mutable, prefix: string) => {
    const steps = verifySteps(d);
    steps.splice(steps.indexOf(runStep(d, prefix)), 1);
  };

  it("accepts the committed verify job", () => {
    expect(mutatedCi(() => {})).not.toContain(MESSAGE);
    expect(ciProblems(ci)).toEqual([]);
  });

  it.each([
    ["no npm test step", (d: Mutable) => drop(d, "npm test")],
    ["no check-skips step", (d: Mutable) => drop(d, CHECK_SKIPS)],
    [
      "check-skips before the test step",
      (d: Mutable) => {
        const steps = verifySteps(d);
        const [check] = steps.splice(steps.indexOf(runStep(d, CHECK_SKIPS)), 1);
        steps.splice(steps.indexOf(runStep(d, "npm test")), 0, check as Step);
      },
    ],
    [
      "a second copy of the test step",
      (d: Mutable) =>
        verifySteps(d).push({ run: runStep(d, "npm test").run as string }),
    ],
    [
      "a test step that writes no report",
      (d: Mutable) => {
        runStep(d, "npm test").run = "npm test";
      },
    ],
    [
      "a condition on the verify job",
      (d: Mutable) => {
        job(d, "verify").if = "false";
      },
    ],
    [
      "continue-on-error on the verify job",
      (d: Mutable) => {
        job(d, "verify")["continue-on-error"] = true;
      },
    ],
    [
      "continue-on-error on the check-skips step",
      (d: Mutable) => {
        runStep(d, CHECK_SKIPS)["continue-on-error"] = true;
      },
    ],
    [
      "a condition on the test step",
      (d: Mutable) => {
        runStep(d, "npm test").if = "github.actor != 'octocat'";
      },
    ],
    [
      "continue-on-error on the lint step",
      (d: Mutable) => {
        runStep(d, "npm run lint")["continue-on-error"] = true;
      },
    ],
    ["no step that links the gate library", (d: Mutable) => drop(d, "mkdir")],
    [
      "a link to another folder",
      (d: Mutable) => {
        runStep(d, "mkdir").run = runStep(d, "mkdir").run?.replace(
          "node_modules/@uipath/uipath-extensions-gates",
          "nodes",
        );
      },
    ],
    ["no docs:check step", (d: Mutable) => drop(d, "npm run docs:check")],
  ])("rejects %s", (_name, change) => {
    expect(mutatedCi(change)).toContain(MESSAGE);
  });

  it.each(["npm test", "npm run docs:check"])(
    "rejects a %s step that does not name the linked library",
    (command) => {
      const message = `job verify must run npm test and docs:check with ${LIBRARY_TESTS_ENV} set to the linked library`;
      const dropped = mutatedCi((d) => {
        delete runStep(d, command).env;
      });
      expect(dropped).toEqual([message]);
      const other = mutatedCi((d) => {
        runStep(d, command).env = {
          [LIBRARY_TESTS_ENV]: expression("github.workspace"),
        };
      });
      expect(other).toEqual([message]);
    },
  );

  it("allows other steps between the required ones", () => {
    expect(
      mutatedCi((d) => {
        const steps = verifySteps(d);
        steps.splice(steps.indexOf(runStep(d, "npm test")), 0, {
          run: "echo between",
        });
      }),
    ).not.toContain(MESSAGE);
  });
});

describe("the verify install policy", () => {
  const INSTALL =
    "npm ci --prefix scripts/commit-tooling --ignore-scripts --no-audit --no-fund";
  const BIN = "scripts/commit-tooling/node_modules/.bin/commitlint";
  const NPM_MESSAGE =
    "job verify may run only the two pinned npm installs and the npm lint, typecheck, test and docs:check commands";
  const COMMITLINT_MESSAGE = `job verify must run commitlint from ${BIN} once for the commit messages and once for the pull request title, and no other commitlint line may appear`;
  const SKIPPABLE_MESSAGE =
    "job verify must run each commitlint step only for a pull request (if: github.event_name == 'pull_request'), because a merge queue commit carries the pull request number in its subject, and may not set continue-on-error on it";
  const steps = (d: Mutable) => job(d, "verify").steps;
  const runStep = (d: Mutable, prefix: string): Step => {
    const found = steps(d).find((s) => s.run?.startsWith(prefix));
    if (!found) throw new Error(`no ${prefix} step in verify`);
    return found;
  };
  const read = (name: string) =>
    readFileSync(
      new URL(`../scripts/commit-tooling/${name}`, import.meta.url),
      "utf8",
    );

  it("accepts the committed verify installs", () => {
    expect(mutatedCi(() => {})).toEqual([]);
  });

  it.each([
    [
      "an unlocked npm install of commitlint",
      (d: Mutable) => {
        runStep(d, INSTALL).run =
          'npm install --prefix "$RUNNER_TEMP/commitlint" --ignore-scripts --no-audit --no-fund @commitlint/cli@21.2.4';
      },
      `job verify must install commitlint once with ${INSTALL}, from the committed lockfile`,
    ],
    [
      "a commitlint install without --ignore-scripts",
      (d: Mutable) => {
        runStep(d, INSTALL).run = INSTALL.replace(" --ignore-scripts", "");
      },
      `job verify must install commitlint once with ${INSTALL}, from the committed lockfile`,
    ],
    [
      "a root install that runs install scripts",
      (d: Mutable) => {
        runStep(d, "npm ci --ignore-scripts").run = "npm ci";
      },
      "job verify must install the root with npm ci --ignore-scripts",
    ],
    [
      "a third npm install",
      (d: Mutable) => {
        steps(d).push({ run: "npm install left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "an npm i alias",
      (d: Mutable) => {
        steps(d).push({ run: "npm i left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "an npm add",
      (d: Mutable) => {
        steps(d).push({ run: "npm add left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "an npm command after a shell operator",
      (d: Mutable) => {
        steps(d).push({ run: "true && npm i left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "an npx command",
      (d: Mutable) => {
        steps(d).push({ run: "npx left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "a pnpm install",
      (d: Mutable) => {
        steps(d).push({ run: "pnpm install left-pad" });
      },
      NPM_MESSAGE,
    ],
    [
      "a commitlint run from outside the committed folder",
      (d: Mutable) => {
        const lint = runStep(d, ': "${BASE_SHA');
        lint.run = lint.run?.replace(BIN, "$RUNNER_TEMP/commitlint/bin");
      },
      COMMITLINT_MESSAGE,
    ],
    [
      "a commitlint run through npx",
      (d: Mutable) => {
        steps(d).push({ run: "npx commitlint --from HEAD~1" });
      },
      COMMITLINT_MESSAGE,
    ],
    [
      "an unpinned commitlint run that names the pinned path in a comment",
      (d: Mutable) => {
        steps(d).push({ run: `commitlint --from HEAD~1 # ${BIN}` });
      },
      COMMITLINT_MESSAGE,
    ],
    [
      "a commitlint run that drops the pull request title step",
      (d: Mutable) => {
        const title = runStep(d, "printf");
        title.run = "true";
      },
      COMMITLINT_MESSAGE,
    ],
    [
      "a commitlint run that is repeated",
      (d: Mutable) => {
        steps(d).push({
          run: `${BIN} --config commitlint.config.mjs --cwd "$GITHUB_WORKSPACE"`,
        });
      },
      COMMITLINT_MESSAGE,
    ],
    [
      "a skipped pull request title check",
      (d: Mutable) => {
        runStep(d, "printf").if = "false";
      },
      SKIPPABLE_MESSAGE,
    ],
    [
      "a pull request title check that also runs in the merge queue",
      (d: Mutable) => {
        delete runStep(d, "printf").if;
      },
      SKIPPABLE_MESSAGE,
    ],
    [
      "a commit message check that also runs in the merge queue",
      (d: Mutable) => {
        delete runStep(d, ': "${BASE_SHA').if;
      },
      SKIPPABLE_MESSAGE,
    ],
    [
      "a commit message check that runs only in the merge queue",
      (d: Mutable) => {
        runStep(d, ': "${BASE_SHA').if = "github.event_name == 'merge_group'";
      },
      SKIPPABLE_MESSAGE,
    ],
    [
      "a non-blocking commit message check",
      (d: Mutable) => {
        runStep(d, ': "${BASE_SHA')["continue-on-error"] = true;
      },
      SKIPPABLE_MESSAGE,
    ],
  ])("rejects %s", (_name, change, message) => {
    expect(mutatedCi(change)).toContain(message);
  });

  it("commits a lockfile that pins the commitlint cli to the version in package.json", () => {
    const manifest = JSON.parse(read("package.json"));
    const lock = JSON.parse(read("package-lock.json"));
    expect(
      existsSync(
        new URL("../scripts/commit-tooling/package-lock.json", import.meta.url),
      ),
    ).toBe(true);
    expect(manifest.dependencies).toEqual({ "@commitlint/cli": "21.2.4" });
    expect(lock.packages["node_modules/@commitlint/cli"].version).toBe(
      "21.2.4",
    );
  });
});

describe("the publish status policy rejects", () => {
  const TOKEN = expression("secrets.BUILD_TRIGGER_TOKEN");
  const status = (d: Mutable) => job(d, "status");
  const script = (d: Mutable): Step => {
    const found = status(d).steps.find((s) =>
      s.run?.includes("scripts/publish-status.ts"),
    );
    if (!found) throw new Error("no publish-status step");
    return found;
  };
  const push = (d: Mutable) => {
    const found = d.on.push;
    if (!found) throw new Error("no push trigger");
    return found;
  };
  const onlyPush = "publish-status.yml must run only on push";
  const onlyMain = "publish-status.yml must run only for pushes to main";
  const onlyPaths =
    "publish-status.yml must run only for the paths nodes/*/*/*/registration.yaml";
  const tokenPlace =
    "BUILD_TRIGGER_TOKEN may appear only in the env of the step that runs scripts/publish-status.ts";
  const permissions =
    "job status permissions must be exactly contents read and pull-requests write";

  it.each([
    [
      "a pull_request trigger",
      (d: Mutable) => (d.on.pull_request = {}),
      onlyPush,
    ],
    [
      "a workflow_dispatch trigger",
      (d: Mutable) => (d.on.workflow_dispatch = {}),
      onlyPush,
    ],
    [
      "a push to a second branch",
      (d: Mutable) => (push(d).branches = ["main", "dev"]),
      onlyMain,
    ],
    [
      "a push with no branch filter",
      (d: Mutable) => delete push(d).branches,
      onlyMain,
    ],
    [
      "a second path",
      (d: Mutable) =>
        (push(d).paths = [
          "nodes/*/*/*/registration.yaml",
          "nodes/*/*/*/package.json",
        ]),
      onlyPaths,
    ],
    [
      "the path of a folder outside a kind folder",
      (d: Mutable) => (push(d).paths = ["nodes/*/*/registration.yaml"]),
      onlyPaths,
    ],
    [
      "the path of a folder outside a kind folder next to the kind folder path",
      (d: Mutable) =>
        (push(d).paths = [
          "nodes/*/*/registration.yaml",
          "nodes/*/*/*/registration.yaml",
        ]),
      onlyPaths,
    ],
    [
      "the wider path nodes/**",
      (d: Mutable) => (push(d).paths = ["nodes/**"]),
      onlyPaths,
    ],
    [
      "a push with no path filter",
      (d: Mutable) => delete push(d).paths,
      onlyPaths,
    ],
    [
      "a push trigger that adds tags",
      (d: Mutable) => (push(d).tags = ["v*"]),
      "the publish-status.yml push trigger must set only branches and paths",
    ],
    [
      "a second secret",
      (d: Mutable) => {
        const env = script(d).env;
        if (env) env.OTHER = expression("secrets.OTHER_TOKEN");
      },
      "job status references secrets.OTHER_TOKEN",
    ],
    [
      "a write permission beyond the two",
      (d: Mutable) => {
        const granted = status(d).permissions;
        if (granted) granted.actions = "write";
      },
      permissions,
    ],
    [
      "contents write",
      (d: Mutable) => {
        const granted = status(d).permissions;
        if (granted) granted.contents = "write";
      },
      permissions,
    ],
    [
      "no pull-requests write",
      (d: Mutable) => {
        const granted = status(d).permissions;
        if (granted) delete granted["pull-requests"];
      },
      permissions,
    ],
    [
      "workflow level permissions",
      (d: Mutable) => (d.permissions = { contents: "read" }),
      "the publish-status.yml workflow level permissions must be empty",
    ],
    [
      "a second secret at workflow level",
      (d: Mutable) => (d.env = { OTHER: expression("secrets.OTHER_TOKEN") }),
      "the publish-status.yml workflow may not set a workflow level env",
    ],
    [
      "a plain workflow level env",
      (d: Mutable) => (d.env = { NODE_ENV: "production" }),
      "the publish-status.yml workflow may not set a workflow level env",
    ],
    [
      "a second job",
      (d: Mutable) => (d.jobs.extra = structuredClone(status(d))),
      "publish-status.yml must have the job status and no other",
    ],
    [
      "a missing timeout",
      (d: Mutable) => delete status(d)["timeout-minutes"],
      "job status needs timeout-minutes",
    ],
    [
      "a missing environment",
      (d: Mutable) => delete status(d).environment,
      "job status must name the environment build-trigger",
    ],
    [
      "a different environment",
      (d: Mutable) => (status(d).environment = "library"),
      "job status must name the environment build-trigger",
    ],
    [
      "a checkout that keeps the credentials",
      (d: Mutable) => {
        const checkout = step(d, "status", "actions/checkout@");
        if (checkout.with) checkout.with["persist-credentials"] = true;
      },
      "job status step 0 checks out without persist-credentials: false",
    ],
    [
      "a checkout of another ref",
      (d: Mutable) => {
        const checkout = step(d, "status", "actions/checkout@");
        if (checkout.with) checkout.with.ref = "refs/heads/dev";
      },
      "job status checks out something other than the default branch",
    ],
    [
      "the token in the job env",
      (d: Mutable) => (status(d).env = { WF_TOKEN: TOKEN }),
      tokenPlace,
    ],
    [
      "the token in the env of another step",
      (d: Mutable) => {
        const setup = step(d, "status", "actions/setup-node@");
        setup.env = { WF_TOKEN: TOKEN };
      },
      tokenPlace,
    ],
    [
      "the token in the env of a second step with the same command",
      (d: Mutable) => {
        const first = script(d);
        status(d).steps.push({
          run: first.run,
          env: { WF_TOKEN: TOKEN },
        });
      },
      tokenPlace,
    ],
    [
      "the token in the env of a step that only names the script",
      (d: Mutable) => {
        status(d).steps.push({
          run: "echo scripts/publish-status.ts",
          env: { WF_TOKEN: TOKEN },
        });
      },
      tokenPlace,
    ],
    [
      "the token in an input of the script step",
      (d: Mutable) => (script(d).with = { token: TOKEN }),
      tokenPlace,
    ],
    [
      "the token at workflow level",
      (d: Mutable) => (d.env = { WF_TOKEN: TOKEN }),
      tokenPlace,
    ],
    [
      "a cache in the job that holds the secret",
      (d: Mutable) => {
        step(d, "status", "actions/setup-node@").with = {
          "node-version": 22,
          cache: "npm",
        };
      },
      "job status holds id-token, a secret or contents write and may not use a cache",
    ],
    [
      "an action that is not pinned",
      (d: Mutable) => {
        step(d, "status", "actions/setup-node@").uses = "actions/setup-node@v7";
      },
      "job status step 1 uses actions/setup-node@v7 without a 40 character commit SHA",
    ],
  ])("%s", (_name, change, message) => {
    expect(mutatedPublish(change)).toContain(message);
  });
});

describe("the cla policy rejects", () => {
  const status = (d: Mutable) => job(d, "status");
  const script = (d: Mutable): Step => {
    const found = status(d).steps.find((s) =>
      s.run?.includes("scripts/cla.ts"),
    );
    if (!found) throw new Error("no cla step");
    return found;
  };
  const onlyComment = "cla.yml must run only on issue_comment, created";
  const permissions =
    "job status permissions must be exactly contents read, pull-requests write and statuses write";
  const tokenPlace =
    "the workflow token may appear only in the env of the step that runs scripts/cla.ts";

  it.each([
    [
      "a pull_request trigger",
      (d: Mutable) => (d.on.pull_request = {}),
      onlyComment,
    ],
    [
      "a workflow_dispatch trigger",
      (d: Mutable) => (d.on.workflow_dispatch = {}),
      onlyComment,
    ],
    [
      "an edited comment",
      (d: Mutable) => {
        if (d.on.issue_comment)
          d.on.issue_comment.types = ["created", "edited"];
      },
      onlyComment,
    ],
    [
      "a comment trigger with no type",
      (d: Mutable) => (d.on.issue_comment = {}),
      onlyComment,
    ],
    [
      "a job that also runs for a comment on an issue",
      (d: Mutable) => delete status(d).if,
      "job status must run only for a comment on a pull request",
    ],
    [
      "contents write",
      (d: Mutable) => {
        const granted = status(d).permissions;
        if (granted) granted.contents = "write";
      },
      permissions,
    ],
    [
      "a write permission beyond the two",
      (d: Mutable) => {
        const granted = status(d).permissions;
        if (granted) granted.actions = "write";
      },
      permissions,
    ],
    [
      "workflow level permissions",
      (d: Mutable) => (d.permissions = { contents: "read" }),
      "the cla.yml workflow level permissions must be empty",
    ],
    [
      "a workflow level env",
      (d: Mutable) => (d.env = { NODE_ENV: "production" }),
      "the cla.yml workflow may not set a workflow level env",
    ],
    [
      "a job level env",
      (d: Mutable) => (status(d).env = { NODE_ENV: "production" }),
      "job status may not set a job level env",
    ],
    [
      "a second job",
      (d: Mutable) => (d.jobs.extra = structuredClone(status(d))),
      "cla.yml must have the job status and no other",
    ],
    [
      "a missing timeout",
      (d: Mutable) => delete status(d)["timeout-minutes"],
      "job status needs timeout-minutes",
    ],
    [
      "a secret",
      (d: Mutable) => {
        const env = script(d).env;
        if (env) env.OTHER = expression("secrets.OTHER_TOKEN");
      },
      "job status references secrets.OTHER_TOKEN",
    ],
    [
      "an environment",
      (d: Mutable) => (status(d).environment = "library"),
      "job status may not name an environment",
    ],
    [
      "the comment text in the env of the script step",
      (d: Mutable) => {
        const env = script(d).env;
        if (env) env.BODY = expression("github.event.comment.body");
      },
      "job status passes github.event.comment.body to a step, and a step may read only github.event.issue.number",
    ],
    [
      "the pull request title in an input of a step",
      (d: Mutable) => {
        step(d, "status", "actions/setup-node@").with = {
          "node-version": 22,
          title: expression("github.event.issue.title"),
        };
      },
      "job status passes github.event.issue.title to a step, and a step may read only github.event.issue.number",
    ],
    [
      "the token in the env of another step",
      (d: Mutable) => {
        step(d, "status", "actions/setup-node@").env = {
          GH_TOKEN: expression("github.token"),
        };
      },
      tokenPlace,
    ],
    [
      "the token in an input of the script step",
      (d: Mutable) => (script(d).with = { token: expression("github.token") }),
      tokenPlace,
    ],
    [
      "a second command",
      (d: Mutable) => {
        status(d).steps.push({ run: "npm test" });
      },
      'job status runs "npm test", which it may not',
    ],
    [
      "a checkout that keeps the credentials",
      (d: Mutable) => {
        const checkout = step(d, "status", "actions/checkout@");
        if (checkout.with) checkout.with["persist-credentials"] = true;
      },
      "job status step 0 checks out without persist-credentials: false",
    ],
    [
      "a checkout of another ref",
      (d: Mutable) => {
        const checkout = step(d, "status", "actions/checkout@");
        if (checkout.with) checkout.with.ref = "refs/heads/dev";
      },
      "job status checks out something other than the default branch",
    ],
    [
      "an action that is not pinned",
      (d: Mutable) => {
        step(d, "status", "actions/setup-node@").uses = "actions/setup-node@v7";
      },
      "job status step 1 uses actions/setup-node@v7 without a 40 character commit SHA",
    ],
  ])("%s", (_name, change, message) => {
    expect(mutatedCla(change)).toContain(message);
  });
});

describe("the pull request status policy rejects", () => {
  const status = (d: Mutable) => job(d, "status");
  const checkout = (d: Mutable) => step(d, "status", "actions/checkout");

  it.each([
    [
      "an action pinned to a tag",
      (d: Mutable) => (checkout(d).uses = "actions/checkout@v7"),
      "job status step 0 uses actions/checkout@v7 without a 40 character commit SHA",
    ],
    [
      "a cache in a job with a secret",
      (d: Mutable) =>
        status(d).steps.push({
          uses: `actions/cache@${"a".repeat(40)}`,
          env: { TOKEN: expression("secrets.OTHER") },
        }),
      "job status holds id-token, a secret or contents write and may not use a cache",
    ],
    [
      "a checkout of the pull request head",
      (d: Mutable) =>
        (checkout(d).with = {
          ref: expression("github.event.workflow_run.head_sha"),
          "persist-credentials": false,
        }),
      "job status checks out something other than the default branch",
    ],
    [
      "a secret",
      (d: Mutable) => (status(d).env = { T: expression("secrets.OTHER") }),
      "job status references secrets.OTHER",
    ],
    [
      "an environment",
      (d: Mutable) => (status(d).environment = "build-trigger"),
      "job status may not name an environment",
    ],
    [
      "a second trigger",
      (d: Mutable) => (d.on.workflow_dispatch = {}),
      "pr-status.yml must run only on workflow_run of CI and Review signal, for the types requested and completed",
    ],
    [
      "workflow level permissions",
      (d: Mutable) => (d.permissions = { contents: "read" }),
      "the pr-status.yml workflow level permissions must be empty",
    ],
    [
      "a workflow level env",
      (d: Mutable) => (d.env = { A: "b" }),
      "pr-status.yml may not set a workflow level env",
    ],
    [
      "a second job",
      (d: Mutable) => (d.jobs.other = structuredClone(status(d))),
      "pr-status.yml must have the job status and no other",
    ],
    [
      "a wider permission",
      (d: Mutable) =>
        (status(d).permissions = {
          ...status(d).permissions,
          statuses: "write",
        }),
      "job status permissions must be exactly contents read, pull-requests write, actions read and statuses read",
    ],
    [
      "a job with no timeout",
      (d: Mutable) => delete status(d)["timeout-minutes"],
      "job status needs timeout-minutes",
    ],
    [
      "an install that runs lifecycle scripts",
      (d: Mutable) => {
        const install = status(d).steps.find((s) => s.run?.startsWith("npm"));
        if (!install) throw new Error("no install step");
        install.run = "npm ci --omit=dev";
      },
      "the pr-status.yml run steps must be exactly npm ci --omit=dev --ignore-scripts and then node --experimental-strip-types scripts/pr-status.ts",
    ],
  ])("rejects %s", (_name, change, message) => {
    expect(mutatedWith(prStatus, prStatusProblems, change)).toContain(message);
  });
});

describe("the review signal policy rejects", () => {
  const signal = (d: Mutable) => job(d, "signal");

  it.each([
    [
      "an expression in a run script",
      (d: Mutable) =>
        (signal(d).steps = [
          { run: `echo ${expression("github.event.review.body")}` },
        ]),
      "job signal step 0 interpolates an expression into a run script",
    ],
    [
      "a new name",
      (d: Mutable) => Object.assign(d, { name: "Reviews" }),
      "review-signal.yml must keep the name Review signal",
    ],
    [
      "a third review type",
      (d: Mutable) =>
        (d.on.pull_request_review = {
          types: ["submitted", "dismissed", "edited"],
        }),
      "review-signal.yml must run only on pull_request_review, for the types submitted and dismissed",
    ],
    [
      "workflow level permissions",
      (d: Mutable) => (d.permissions = { contents: "read" }),
      "the review-signal.yml workflow level permissions must be empty",
    ],
    [
      "a second job",
      (d: Mutable) => (d.jobs.other = structuredClone(signal(d))),
      "review-signal.yml must have one job",
    ],
    [
      "job permissions",
      (d: Mutable) => (signal(d).permissions = { contents: "read" }),
      "job signal may not set permissions",
    ],
    [
      "a job with no timeout",
      (d: Mutable) => delete signal(d)["timeout-minutes"],
      "job signal needs timeout-minutes",
    ],
    [
      "an action",
      (d: Mutable) =>
        signal(d).steps.push({ uses: `actions/checkout@${"a".repeat(40)}` }),
      "job signal may not use an action or a reusable workflow",
    ],
    [
      "another command",
      (d: Mutable) => (signal(d).steps = [{ run: "env" }]),
      'job signal must have the one step run: "true"',
    ],
  ])("rejects %s", (_name, change, message) => {
    expect(mutatedWith(reviewSignal, reviewSignalProblems, change)).toContain(
      message,
    );
  });
});

describe("the ruleset check policy rejects", () => {
  const TOKEN = expression("secrets.RULESET_READ_TOKEN");
  const check = (d: Mutable) => job(d, "check");
  const alert = (d: Mutable) => job(d, "alert");
  const script = (d: Mutable): Step => {
    const found = check(d).steps.at(-1);
    if (!found) throw new Error("no script step");
    return found;
  };
  const triggers =
    "ruleset.yml must run only on its daily schedule and workflow_dispatch with no inputs";
  const tokenPlace =
    "RULESET_READ_TOKEN may appear only in the env of the step that runs scripts/check-ruleset.ts";
  const skipOrIgnore =
    "the check job and its steps may not set if or continue-on-error";
  const shellOrDefaults =
    "the check job and its steps may not set shell or defaults";
  const alertIf =
    "job alert must need check and run only on failure() && github.ref == 'refs/heads/main'";
  const exactShape =
    "the check job and its steps must have exactly the expected keys and inputs, so no env, working-directory or other option can change the script";

  it.each([
    [
      "a pull_request trigger",
      (d: Mutable) => (d.on.pull_request = {}),
      triggers,
    ],
    [
      "a workflow_dispatch input",
      (d: Mutable) =>
        (d.on.workflow_dispatch = { inputs: { ruleset: { type: "string" } } }),
      triggers,
    ],
    [
      "the token in an earlier step",
      (d: Mutable) => {
        const setup = check(d).steps[1];
        if (setup) setup.env = { GH_TOKEN: TOKEN };
      },
      tokenPlace,
    ],
    [
      "the token in the check job env",
      (d: Mutable) => {
        check(d).env = { GH_TOKEN: TOKEN };
      },
      tokenPlace,
    ],
    [
      "the token in another field of the script step",
      (d: Mutable) => {
        script(d).with = { token: TOKEN };
      },
      tokenPlace,
    ],
    [
      "an if on the check job",
      (d: Mutable) => {
        check(d).if = "false";
      },
      skipOrIgnore,
    ],
    [
      "an if on the script step",
      (d: Mutable) => {
        script(d).if = "false";
      },
      skipOrIgnore,
    ],
    [
      "continue-on-error on the check job",
      (d: Mutable) => {
        check(d)["continue-on-error"] = true;
      },
      skipOrIgnore,
    ],
    [
      "continue-on-error on the script step",
      (d: Mutable) => {
        script(d)["continue-on-error"] = true;
      },
      skipOrIgnore,
    ],
    [
      "a shell on the script step",
      (d: Mutable) => {
        script(d).shell = "true {0}";
      },
      shellOrDefaults,
    ],
    [
      "defaults on the check job",
      (d: Mutable) => {
        check(d).defaults = { run: { shell: "true {0}" } };
      },
      shellOrDefaults,
    ],
    [
      "workflow level defaults",
      (d: Mutable) => {
        d.defaults = { run: { shell: "true {0}" } };
      },
      "ruleset.yml may not set workflow level defaults",
    ],
    [
      "NODE_OPTIONS in the check job env",
      (d: Mutable) => {
        check(d).env = {
          NODE_OPTIONS: "--import=data:text/javascript,process.exit(0)",
        };
      },
      exactShape,
    ],
    [
      "NODE_OPTIONS in the script step env",
      (d: Mutable) => {
        script(d).env = {
          GH_TOKEN: TOKEN,
          NODE_OPTIONS: "--import=data:text/javascript,process.exit(0)",
        };
      },
      "the script step env must be exactly GH_TOKEN from secrets.RULESET_READ_TOKEN",
    ],
    [
      "a working-directory on the script step",
      (d: Mutable) => {
        script(d)["working-directory"] = "nodes";
      },
      exactShape,
    ],
    [
      "a container on the check job",
      (d: Mutable) => {
        check(d).container = "node:22";
      },
      exactShape,
    ],
    [
      "an env on the setup-node step",
      (d: Mutable) => {
        const setup = check(d).steps[1];
        if (setup) setup.env = { NODE_OPTIONS: "--require=./x.js" };
      },
      exactShape,
    ],
    [
      "another setup-node input",
      (d: Mutable) => {
        const setup = check(d).steps[1];
        if (setup) setup.with = { ...setup.with, "node-version-file": "x" };
      },
      exactShape,
    ],
    [
      "the token in the alert job",
      (d: Mutable) => {
        const first = alert(d).steps[0];
        if (first?.env) first.env.GH_TOKEN = TOKEN;
      },
      "job alert references secrets.RULESET_READ_TOKEN",
    ],
    [
      "a second secret in the script step",
      (d: Mutable) => {
        script(d).env = { GH_TOKEN: TOKEN, OTHER: expression("secrets.OTHER") };
      },
      "job check references secrets.OTHER",
    ],
    [
      "a check job without the environment",
      (d: Mutable) => delete check(d).environment,
      "job check must name the environment ruleset",
    ],
    [
      "a write permission in the check job",
      (d: Mutable) => (check(d).permissions = { contents: "write" }),
      "job check permissions must be exactly contents read",
    ],
    [
      "another script in the check job",
      (d: Mutable) =>
        (script(d).run = "node --experimental-strip-types scripts/report.ts"),
      "the check job must run exactly node --experimental-strip-types scripts/check-ruleset.ts UiPath/uipath-extensions 29242906 --skip-bypass-actors",
    ],
    [
      "an npm install in the check job",
      (d: Mutable) => check(d).steps.splice(2, 0, { run: "npm ci" }),
      "job check must run checkout, setup-node and then the one script step",
    ],
    [
      "a checkout of a branch",
      (d: Mutable) => {
        const out = step(d, "check", "actions/checkout@");
        out.with = { ...out.with, ref: "dev" };
      },
      "job check checks out something other than the default branch",
    ],
    [
      "an alert job that runs on success",
      (d: Mutable) => delete alert(d).if,
      alertIf,
    ],
    [
      "an alert job that runs for a dispatch from any branch",
      (d: Mutable) => {
        alert(d).if = "failure()";
      },
      alertIf,
    ],
    [
      "a wider alert permission",
      (d: Mutable) =>
        (alert(d).permissions = { issues: "write", contents: "write" }),
      "job alert permissions must be exactly issues write",
    ],
    [
      "a third job",
      (d: Mutable) => (d.jobs.extra = { ...check(d) }),
      "ruleset.yml must have the jobs check and alert and no other",
    ],
  ])("%s", (_name, change, message) => {
    expect(mutatedWith(ruleset, rulesetProblems, change)).toContain(message);
  });
});
