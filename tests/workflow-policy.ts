import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export type Doc = Record<string, unknown>;

const WORKFLOWS_DIR = fileURLToPath(
  new URL("../.github/workflows/", import.meta.url),
);
const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
const EXPRESSION = /\$\{\{/;
export const expression = (body: string): string => `\${{ ${body} }}`;

const DEFAULT_REF = expression("github.sha");
const KNOWN_FUNCTIONS = new Set([
  "contains",
  "startsWith",
  "endsWith",
  "format",
  "join",
  "toJSON",
  "fromJSON",
  "hashFiles",
  "always",
  "success",
  "failure",
  "cancelled",
]);
const FUNCTION_CALL = /([A-Za-z_]+)\(/g;
const EXPRESSION_BODY = /\$\{\{(.*?)}}/gs;
const SECRET_REFERENCE = /secrets\.([A-Za-z0-9_]+)/g;
const REPORT_PERMISSIONS = {
  contents: "read",
  "pull-requests": "write",
  statuses: "write",
  actions: "read",
};
const GATE_PERMISSIONS = {
  contents: "read",
  actions: "read",
};
const GATE_JOBS = ["select", "membership", "gate", "report"];
const GATE_PHASES = ["prepare", "source"];
const GATE_INSTALL = "npm ci --omit=dev --ignore-scripts";
const LINK_LIBRARY =
  'mkdir -p "$RUNNER_TEMP/library/packages" && ln -s "$GITHUB_WORKSPACE/node_modules/@uipath/uipath-extensions-gates" "$RUNNER_TEMP/library/packages/gates"';
const LIBRARY_PATH = `\${{ runner.temp }}/library`;
const TRIGGER_RUN = expression("github.event.workflow_run.id");
const TRIGGER_EVENT = expression("github.event.workflow_run.event");
const TRIGGER_HEAD = expression("github.event.workflow_run.head_sha");
const GATE_GROUP = `gate-${expression("needs.select.outputs.pr")}-${expression("github.event.workflow_run.event == 'merge_group' && github.event.workflow_run.head_sha || 'pull_request'")}`;
const GATE_RUN_IF =
  "(github.event.workflow_run.event == 'pull_request' || github.event.workflow_run.event == 'merge_group') && github.event.workflow_run.conclusion == 'success'";
const WORKFLOW_TOKEN =
  /github\.token|github\[\s*\\?['"]token\\?['"]\s*\]|toJSON\(\s*github\s*\)|GITHUB_TOKEN/i;
const SECRETS_BY_JOB: Record<string, string[]> = {
  membership: ["MEMBERS_APP_KEY"],
};
const GATE_ENVIRONMENTS: Record<string, string> = {
  membership: "members",
};
const APP_TOKEN_JOBS = ["membership"];
const MEMBERSHIP_IF =
  "needs.select.outputs.kind == 'source' || needs.select.outputs.kind == 'invalid'";
const MEMBERSHIP_PERMISSIONS = { contents: "read", "pull-requests": "read" };
const MEMBERSHIP_RUN = "node --experimental-strip-types scripts/membership.ts";
const MEMBERSHIP_ACTIONS = [
  "actions/checkout@",
  "actions/setup-node@",
  "actions/create-github-app-token@",
];
const APP_TOKEN = expression("steps.app.outputs.token");
const MEMBERSHIP_APP = {
  "client-id": expression("vars.MEMBERS_APP_CLIENT_ID"),
  "private-key": expression("secrets.MEMBERS_APP_KEY"),
  owner: expression("github.repository_owner"),
  "permission-members": "read",
};
const MEMBERSHIP_ENV = {
  GH_TOKEN: expression("github.token"),
  MEMBERS_TOKEN: APP_TOKEN,
  REPO: expression("github.repository"),
  PR: expression("needs.select.outputs.pr"),
};
const isRecord = (value: unknown): value is Doc =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function loadWorkflows(): Record<string, Doc> {
  const docs: Record<string, Doc> = {};
  for (const name of readdirSync(WORKFLOWS_DIR).sort()) {
    if (!/\.ya?ml$/.test(name)) continue;
    const parsed = parse(readFileSync(join(WORKFLOWS_DIR, name), "utf8"));
    if (!isRecord(parsed)) throw new Error(`${name} is not a YAML mapping`);
    docs[name] = parsed;
  }
  return docs;
}

export function triggers(doc: Doc): string[] {
  const on = doc.on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.map(String);
  return isRecord(on) ? Object.keys(on) : [];
}

function jobsOf(doc: Doc): [string, Doc][] {
  return isRecord(doc.jobs)
    ? Object.entries(doc.jobs).filter((e): e is [string, Doc] => isRecord(e[1]))
    : [];
}

function stepsOf(job: Doc): Doc[] {
  return Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
}

const usesOf = (step: Doc): string | undefined =>
  typeof step.uses === "string" ? step.uses : undefined;

const runOf = (step: Doc): string =>
  typeof step.run === "string" ? step.run : "";

const withOf = (step: Doc): Doc => (isRecord(step.with) ? step.with : {});

const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const isCheckout = (step: Doc): boolean =>
  usesOf(step)?.startsWith("actions/checkout@") === true;

const isAppToken = (step: Doc): boolean =>
  usesOf(step)?.startsWith("actions/create-github-app-token@") === true;

function expressionProblems(doc: Doc): string[] {
  const problems: string[] = [];
  const text = JSON.stringify(doc);
  for (const [, body] of text.matchAll(EXPRESSION_BODY)) {
    const unquoted = (body ?? "").replace(/'[^']*'/g, "''");
    for (const [, name] of unquoted.matchAll(FUNCTION_CALL)) {
      if (!KNOWN_FUNCTIONS.has(name ?? "")) {
        problems.push(
          `an expression calls ${name}, which Actions does not provide`,
        );
      }
    }
  }
  return problems;
}

// This repository is public. A public repository cannot run an action or a
// reusable workflow from an internal or private repository of the org.
const INTERNAL_OWNER = "uipath/";
const INTERNAL_REASON =
  "and a public repository cannot use an action or a workflow from an internal UiPath repository";

export function commonProblems(doc: Doc): string[] {
  const problems: string[] = [...expressionProblems(doc)];
  if (triggers(doc).includes("pull_request_target")) {
    problems.push("the workflow is triggered by pull_request_target");
  }
  for (const [id, job] of jobsOf(doc)) {
    const reusable = typeof job.uses === "string" ? job.uses : undefined;
    if (reusable?.toLowerCase().startsWith(INTERNAL_OWNER)) {
      problems.push(`job ${id} uses ${reusable}, ${INTERNAL_REASON}`);
    }
    if (reusable && !reusable.startsWith("./") && !PINNED.test(reusable)) {
      problems.push(
        `job ${id} uses ${reusable} without a 40 character commit SHA`,
      );
    }
    stepsOf(job).forEach((step, index) => {
      const uses = usesOf(step);
      if (uses?.toLowerCase().startsWith(INTERNAL_OWNER)) {
        problems.push(
          `job ${id} step ${index} uses ${uses}, ${INTERNAL_REASON}`,
        );
      }
      if (uses && !uses.startsWith("./") && !PINNED.test(uses)) {
        problems.push(
          `job ${id} step ${index} uses ${uses} without a 40 character commit SHA`,
        );
      }
      if (EXPRESSION.test(runOf(step))) {
        problems.push(
          `job ${id} step ${index} interpolates an expression into a run script`,
        );
      }
      if (isCheckout(step) && withOf(step)["persist-credentials"] !== false) {
        problems.push(
          `job ${id} step ${index} checks out without persist-credentials: false`,
        );
      }
    });
  }
  return problems;
}

const WORKFLOW_RUN_FILES = ["gate.yml", "pr-status.yml"];
const PULL_REQUEST_FILES = ["ci.yml"];
const PULL_REQUEST_REVIEW_FILES = ["review-signal.yml"];
const MERGE_GROUP_FILES = ["ci.yml"];

export function triggerProblems(workflows: Record<string, Doc>): string[] {
  const problems: string[] = [];
  for (const [name, doc] of Object.entries(workflows)) {
    const listens = triggers(doc).includes("workflow_run");
    const allowed = WORKFLOW_RUN_FILES.includes(name);
    if (listens && !allowed) {
      problems.push(`${name} is triggered by workflow_run`);
    }
    if (
      !PULL_REQUEST_FILES.includes(name) &&
      triggers(doc).includes("pull_request")
    ) {
      problems.push(`${name} is triggered by pull_request`);
    }
    if (
      !PULL_REQUEST_REVIEW_FILES.includes(name) &&
      triggers(doc).includes("pull_request_review")
    ) {
      problems.push(`${name} is triggered by pull_request_review`);
    }
    if (
      !MERGE_GROUP_FILES.includes(name) &&
      triggers(doc).includes("merge_group")
    ) {
      problems.push(`${name} is triggered by merge_group`);
    }
    if (allowed && !listens) {
      problems.push(`${name} is not triggered by workflow_run`);
    }
  }
  if (workflows["ci.yml"]?.name !== "CI") {
    problems.push("ci.yml must keep the name CI");
  }
  return problems;
}

function permissionProblems(doc: Doc): string[] {
  const problems: string[] = [];
  if (!sameJson(doc.permissions, {})) {
    problems.push("the workflow level permissions must be empty");
  }
  for (const [id, job] of jobsOf(doc)) {
    if (!isRecord(job.permissions)) {
      problems.push(`job ${id} must list its permissions`);
      continue;
    }
    const writes = Object.values(job.permissions).some((v) => v !== "read");
    if (id === "report") {
      if (!sameJson(job.permissions, REPORT_PERMISSIONS)) {
        problems.push(
          "the report job permissions must be exactly contents read, pull-requests write, statuses write and actions read",
        );
      }
    } else if (writes) {
      problems.push(`job ${id} has a write permission`);
    }
    if (id === "gate") {
      if (!sameJson(job.permissions, GATE_PERMISSIONS)) {
        problems.push(
          "the gate job permissions must be exactly contents read and actions read",
        );
      }
    } else if ("packages" in job.permissions) {
      problems.push(`job ${id} may not ask for the packages permission`);
    }
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
  }
  return problems;
}

function checkoutProblems(doc: Doc): string[] {
  const problems: string[] = [];
  for (const [id, job] of jobsOf(doc)) {
    for (const step of stepsOf(job).filter(isCheckout)) {
      const { ref, repository } = withOf(step);
      const allowed = repository === undefined && ref === DEFAULT_REF;
      if (!allowed || /head_|pull_request/.test(JSON.stringify(step))) {
        problems.push(
          `job ${id} checks out something other than the default branch`,
        );
      }
    }
  }
  return problems;
}

interface SecretRules {
  secrets: Record<string, string[]>;
  environments: Record<string, string>;
  appTokenJobs: string[];
}

const GATE_SECRET_RULES: SecretRules = {
  secrets: SECRETS_BY_JOB,
  environments: GATE_ENVIRONMENTS,
  appTokenJobs: APP_TOKEN_JOBS,
};

function secretProblems(
  doc: Doc,
  rules: SecretRules = GATE_SECRET_RULES,
): string[] {
  const problems: string[] = [];
  for (const [id, job] of jobsOf(doc)) {
    const text = JSON.stringify(job);
    const names = [...text.matchAll(SECRET_REFERENCE)].map((m) => m[1]);
    const allowed = rules.secrets[id] ?? [];
    for (const name of new Set(names)) {
      if (!allowed.includes(name ?? "")) {
        problems.push(`job ${id} references secrets.${name}`);
      }
    }
    if (/secrets\[|toJSON\(secrets/.test(text) || job.secrets !== undefined) {
      problems.push(`job ${id} reads the secrets context as a whole`);
    }
    const environment = rules.environments[id];
    if (environment !== undefined) {
      if (job.environment !== environment) {
        problems.push(`job ${id} must name the environment ${environment}`);
      }
    } else if (job.environment !== undefined) {
      problems.push(`job ${id} may not name an environment`);
    }
    const appToken = stepsOf(job).some(isAppToken);
    if (appToken !== rules.appTokenJobs.includes(id)) {
      problems.push(
        rules.appTokenJobs.length === 0
          ? `job ${id} may not mint an App token`
          : `the App token step belongs only to the ${rules.appTokenJobs.join(" and ")} jobs (job ${id})`,
      );
    }
  }
  return problems;
}

function nodeCodeProblems(doc: Doc): string[] {
  const problems: string[] = [];
  for (const [id, job] of jobsOf(doc)) {
    for (const step of stepsOf(job)) {
      for (const line of runOf(step).split("\n")) {
        if (
          /\bnpm (ci|install)\b/.test(line) &&
          !line.includes("--ignore-scripts")
        ) {
          problems.push(`job ${id} installs without --ignore-scripts`);
        }
        if (/\bnpx\b|\bnpm (run|test|exec|start)\b/.test(line)) {
          problems.push(`job ${id} runs a package script`);
        }
      }
    }
  }
  return problems;
}

function commandsOf(step: Doc): string[] {
  return runOf(step)
    .split("\n")
    .flatMap((line) => line.split(/[;|&]/))
    .map((segment) => segment.trim().replace(/^([A-Z_]+=\S*\s+)+/, ""))
    .filter((segment) => segment !== "");
}

function selectProblems(jobs: Record<string, Doc>): string[] {
  const select = jobs.select;
  if (!select) return [];
  const problems: string[] = [];
  const outputs = isRecord(select.outputs) ? select.outputs : {};
  const consumed = new Set(
    JSON.stringify(jobs).match(/needs\.select\.outputs\.[a-z0-9_]+/g) ?? [],
  );
  for (const reference of [...consumed].sort()) {
    const name = reference.slice("needs.select.outputs.".length);
    if (outputs[name] !== expression(`steps.select.outputs.${name}`)) {
      problems.push(`the select job must export the output ${name}`);
    }
  }
  return problems;
}

const GATE_DOWNLOAD =
  "the gate job must download node-pack once, from the triggering CI run (run-id github.event.workflow_run.id, github.token), and nothing else";
const GATE_LINK =
  "the gate job must link the installed gate library with one step, after the npm install and before run-gates.ts source, and source must read that link as LIBRARY_DIR";
const GATE_TOKEN =
  "the gate job may hand the workflow token only to the prepare step and to the node-pack download";

function gateDownloadProblems(steps: Doc[]): string[] {
  const downloads = steps.filter(
    (s) => usesOf(s)?.startsWith("actions/download-artifact@") === true,
  );
  const inputs = downloads[0] ? withOf(downloads[0]) : {};
  return downloads.length === 1 &&
    inputs.name === "node-pack" &&
    inputs.repository === undefined &&
    inputs["run-id"] === TRIGGER_RUN &&
    inputs["github-token"] === expression("github.token")
    ? []
    : [GATE_DOWNLOAD];
}

// The gate runs the library that npm ci installed from the committed
// lockfile, so nothing else may stand in for it.
function gateLibraryProblems(steps: Doc[]): string[] {
  const links = steps.filter((s) => runOf(s).includes("$RUNNER_TEMP/library"));
  const link = links[0] ? steps.indexOf(links[0]) : -1;
  const install = steps.findIndex((s) => runOf(s).trim() === GATE_INSTALL);
  const source = steps.findIndex((s) =>
    runOf(s).endsWith("run-gates.ts source"),
  );
  const env = steps[source]?.env;
  const linked =
    links.length === 1 &&
    runOf(links[0] as Doc).trim() === LINK_LIBRARY &&
    links[0]?.if === undefined &&
    install !== -1 &&
    install < link &&
    link < source &&
    isRecord(env) &&
    env.LIBRARY_DIR === LIBRARY_PATH;
  return linked ? [] : [GATE_LINK];
}

function gateStepProblems(doc: Doc, job: Doc): string[] {
  const problems: string[] = [];
  const steps = stepsOf(job);
  const phaseOf = (step: Doc): string | undefined =>
    GATE_PHASES.find((phase) => runOf(step).endsWith(`run-gates.ts ${phase}`));
  const phaseAt = (phase: string): number =>
    steps.findIndex((s) => phaseOf(s) === phase);
  const order = GATE_PHASES.map(phaseAt);
  if (
    GATE_PHASES.some(
      (phase) => steps.filter((s) => phaseOf(s) === phase).length !== 1,
    ) ||
    order.join() !== [...order].sort((a, b) => a - b).join()
  ) {
    problems.push(
      "the gate job must run run-gates.ts prepare once, then run-gates.ts source once",
    );
  }
  problems.push(...gateDownloadProblems(steps));
  problems.push(...gateLibraryProblems(steps));
  const prepare = steps.find((s) => phaseOf(s) === "prepare");
  const pack = steps.find(
    (s) =>
      usesOf(s)?.startsWith("actions/download-artifact@") === true &&
      withOf(s).name === "node-pack",
  );
  const env = prepare && isRecord(prepare.env) ? prepare.env : {};
  if (env.GITHUB_TOKEN !== expression("github.token")) {
    problems.push(
      "the gate prepare step must receive github.token as GITHUB_TOKEN",
    );
  }
  if (
    [doc.env, job.env].some((e) => WORKFLOW_TOKEN.test(JSON.stringify(e))) ||
    steps.some(
      (s) =>
        WORKFLOW_TOKEN.test(JSON.stringify(s)) && s !== prepare && s !== pack,
    )
  ) {
    problems.push(GATE_TOKEN);
  }
  if (steps.some(cachesAnything)) {
    problems.push("the gate job may not use a cache");
  }
  return problems;
}

function jobProblems(jobs: Record<string, Doc>): string[] {
  const problems: string[] = [];
  const gate = jobs.gate;
  if (!gate || !needsOf(gate).includes("select")) {
    problems.push("the gate job must need select");
  }
  if (
    !["select", "membership", "gate"].every((id) =>
      needsOf(jobs.report).includes(id),
    )
  ) {
    problems.push("the report job must need select, membership and gate");
  }
  if (
    !sameJson(gate?.concurrency, {
      group: GATE_GROUP,
      "cancel-in-progress": true,
    }) ||
    gate?.["timeout-minutes"] !== 15
  ) {
    problems.push(
      "the gate job needs concurrency gate-<pr>-pull_request for a pull request run and gate-<pr>-<queue commit> for a merge queue run, with cancel-in-progress and timeout-minutes 15",
    );
  }
  if (jobs.select?.if !== GATE_RUN_IF) {
    problems.push(
      `the select job must run only after a successful pull_request or merge_group CI run (if: ${GATE_RUN_IF})`,
    );
  }
  const report = String(jobs.report?.if);
  if (!report.startsWith("always()")) {
    problems.push("the report job must run even when an earlier job fails");
  } else if (report !== `always() && ${GATE_RUN_IF}`) {
    problems.push(
      `the report job must run only after a successful pull_request or merge_group CI run (if: always() && ${GATE_RUN_IF})`,
    );
  }
  const envOf = (job: Doc | undefined, id: string): Doc => {
    const step = job && stepsOf(job).find((s) => s.id === id);
    return step && isRecord(step.env) ? step.env : {};
  };
  const selectEnv = envOf(jobs.select, "select");
  if (
    selectEnv.EVENT !== TRIGGER_EVENT ||
    selectEnv.HEAD_SHA !== TRIGGER_HEAD ||
    selectEnv.HEAD_REPO !==
      expression("github.event.workflow_run.head_repository.full_name") ||
    selectEnv.HEAD_BRANCH !==
      expression("github.event.workflow_run.head_branch")
  ) {
    problems.push(
      "the select step must receive github.event.workflow_run.event as EVENT, github.event.workflow_run.head_sha as HEAD_SHA, github.event.workflow_run.head_repository.full_name as HEAD_REPO and github.event.workflow_run.head_branch as HEAD_BRANCH",
    );
  }
  const reportEnv = envOf(jobs.report, "report");
  if (
    reportEnv.HEAD_SHA !== TRIGGER_HEAD ||
    reportEnv.PR_HEAD_SHA !== expression("needs.select.outputs.head_sha")
  ) {
    problems.push(
      "the report step must post on github.event.workflow_run.head_sha as HEAD_SHA and compare the gate report with needs.select.outputs.head_sha as PR_HEAD_SHA",
    );
  }
  if (reportEnv.EVENT !== TRIGGER_EVENT) {
    problems.push(
      "the report step must receive github.event.workflow_run.event as EVENT",
    );
  }
  if (
    reportEnv.HEAD_REPO !==
      expression("github.event.workflow_run.head_repository.full_name") ||
    reportEnv.HEAD_BRANCH !==
      expression("github.event.workflow_run.head_branch")
  ) {
    problems.push(
      "the report step must receive github.event.workflow_run.head_repository.full_name as HEAD_REPO and github.event.workflow_run.head_branch as HEAD_BRANCH",
    );
  }
  if (reportEnv.MEMBER !== expression("needs.membership.outputs.member")) {
    problems.push(
      "the report step must read needs.membership.outputs.member as MEMBER and nothing else",
    );
  }
  return problems;
}

// The membership job holds a token that reads the members of the organization,
// so the token has that one permission and reaches only the step that asks.
function membershipProblems(job: Doc | undefined): string[] {
  if (!job) return [];
  const problems: string[] = [];
  if (!sameJson(needsOf(job), ["select"]) || job.if !== MEMBERSHIP_IF) {
    problems.push(
      `the membership job must need select and run only for a node pull request (if: ${MEMBERSHIP_IF})`,
    );
  }
  if (!sameJson(job.permissions, MEMBERSHIP_PERMISSIONS)) {
    problems.push(
      "the membership job permissions must be exactly contents read and pull-requests read",
    );
  }
  if (
    !sameJson(job.outputs, {
      member: expression("steps.member.outputs.member"),
    })
  ) {
    problems.push(
      "the membership job must export member from the step member and nothing else",
    );
  }
  if (job.env !== undefined) {
    problems.push("the membership job may not set a job level env");
  }
  const steps = stepsOf(job);
  const apps = steps.filter(isAppToken);
  if (
    apps.length !== 1 ||
    apps[0]?.id !== "app" ||
    !sameJson(apps[0]?.with, MEMBERSHIP_APP)
  ) {
    problems.push(
      "the membership job must mint one App token, in the step app, with members read and no other permission",
    );
  }
  const scripts = steps.filter((s) => runOf(s).trim() === MEMBERSHIP_RUN);
  if (
    scripts.length !== 1 ||
    scripts[0]?.id !== "member" ||
    !sameJson(scripts[0]?.env, MEMBERSHIP_ENV) ||
    scripts[0]?.with !== undefined
  ) {
    problems.push(
      `the membership job must run ${MEMBERSHIP_RUN} once, in the step member, with exactly GH_TOKEN, MEMBERS_TOKEN, REPO and PR in its env`,
    );
  }
  for (const step of steps) {
    const uses = usesOf(step);
    if (uses && !MEMBERSHIP_ACTIONS.some((action) => uses.startsWith(action))) {
      problems.push(`the membership job uses ${uses}, which it may not`);
    }
    const command = runOf(step).trim();
    if (command !== "" && command !== MEMBERSHIP_RUN) {
      problems.push(`the membership job runs "${command}", which it may not`);
    }
    const text = JSON.stringify(step);
    if (
      command !== MEMBERSHIP_RUN &&
      (text.includes("steps.app.outputs.token") || WORKFLOW_TOKEN.test(text))
    ) {
      problems.push(
        `the membership job may hand its tokens only to the step that runs ${MEMBERSHIP_RUN}`,
      );
    }
  }
  return problems;
}

export function gateProblems(doc: Doc): string[] {
  const problems = [...commonProblems(doc), ...cacheProblems(doc)];
  const on = isRecord(doc.on) ? doc.on : {};
  const run = isRecord(on.workflow_run) ? on.workflow_run : {};
  if (
    !sameJson(Object.keys(on), ["workflow_run"]) ||
    !sameJson(run.workflows, ["CI"]) ||
    !sameJson(run.types, ["completed"])
  ) {
    problems.push("gate.yml must run only on workflow_run of CI, completed");
  }
  const jobs = Object.fromEntries(jobsOf(doc));
  if (!sameJson(Object.keys(jobs), GATE_JOBS)) {
    problems.push(`gate.yml must have the jobs ${GATE_JOBS.join(", ")}`);
  }
  problems.push(
    ...permissionProblems(doc),
    ...checkoutProblems(doc),
    ...secretProblems(doc),
    ...nodeCodeProblems(doc),
    ...(jobs.gate ? gateStepProblems(doc, jobs.gate) : []),
    ...membershipProblems(jobs.membership),
    ...selectProblems(jobs),
    ...jobProblems(jobs),
  );
  return problems;
}

const needsOf = (job: Doc | undefined): unknown[] =>
  ([] as unknown[]).concat(job?.needs ?? []);

const NO_SECRETS: SecretRules = {
  secrets: {},
  environments: {},
  appTokenJobs: [],
};

const privilegedJob = (doc: Doc, job: Doc): boolean => {
  const permissions = isRecord(job.permissions)
    ? job.permissions
    : doc.permissions;
  const granted = isRecord(permissions) ? permissions : {};
  return (
    typeof permissions === "string" ||
    granted["id-token"] !== undefined ||
    granted.contents === "write" ||
    job.environment !== undefined ||
    /secrets\./.test(JSON.stringify(job))
  );
};

const SETUP_UV = "astral-sh/setup-uv@";

const cachesAnything = (step: Doc): boolean =>
  usesOf(step)?.startsWith("actions/cache") === true ||
  (usesOf(step)?.startsWith(SETUP_UV) === true &&
    withOf(step)["enable-cache"] !== false) ||
  Object.entries(withOf(step)).some(
    ([key, value]) =>
      (key === "enable-cache" && value !== false) || key.startsWith("cache"),
  );

export function cacheProblems(doc: Doc): string[] {
  return jobsOf(doc)
    .filter(
      ([, job]) => privilegedJob(doc, job) && stepsOf(job).some(cachesAnything),
    )
    .map(
      ([id]) =>
        `job ${id} holds id-token, a secret or contents write and may not use a cache`,
    );
}

const CI_JOBS = ["verify", "pack", "node-tests", "starter"];
const ROOT_LOCKFILE_CHECK =
  "node --experimental-strip-types scripts/check-root-lockfile.ts";
const PACK_PERMISSIONS = { contents: "read" };
const PACK_ACTIONS = [
  "actions/checkout@",
  "actions/setup-node@",
  "actions/upload-artifact@",
  SETUP_UV,
];
const UV_VERSION = "0.13.4";
const PACK_SCRIPT =
  /^node --experimental-strip-types scripts\/pack-node\.ts (plan|install|pack)$/;
const PACK_ROOT_INSTALL = "npm ci --omit=dev --ignore-scripts";
const PACK_PHASES = ["plan", "install", "pack"];
const PACK_ARTIFACT_NAME = "node-pack";
const HEAD_REF = expression(
  "github.event.pull_request.head.sha || github.event.merge_group.head_sha",
);
const NODE_TESTS_PERMISSIONS = { contents: "read" };
const NODE_TESTS_ACTIONS = [
  "actions/checkout@",
  "actions/setup-node@",
  SETUP_UV,
];
const NODE_TESTS_SCRIPT =
  /^node --experimental-strip-types scripts\/pack-node\.ts (plan|test)$/;
const NODE_TESTS_PHASES = ["plan", "test"];
const NODE_TESTS_PLAN_ENV = {
  BASE_SHA: expression(
    "github.event.pull_request.base.sha || github.event.merge_group.base_sha",
  ),
  HEAD_SHA: HEAD_REF,
};
const FETCH_ENV = {
  ...NODE_TESTS_PLAN_ENV,
  GH_TOKEN: expression("github.token"),
};
const FETCH_HISTORY =
  "node --experimental-strip-types scripts/fetch-history.ts";
const VERIFY_FETCH_HISTORY = `${FETCH_HISTORY} --doc-markers`;
const isFetchHistory = (step: Doc): boolean =>
  runOf(step).trim() === FETCH_HISTORY;
const setsNodeId = (env: unknown): boolean => isRecord(env) && "NODE_ID" in env;

function packPhaseProblems(
  steps: Doc[],
  id: string,
  extraCommands: string[] = [],
): string[] {
  const problems: string[] = [];
  const isPhase = (s: Doc, phase: string): boolean =>
    runOf(s).endsWith(`pack-node.ts ${phase}`);
  const phaseAt = (phase: string): number =>
    steps.findIndex((s) => isPhase(s, phase));
  const phaseCount = (phase: string): number =>
    steps.filter((s) => isPhase(s, phase)).length;
  const order = PACK_PHASES.map(phaseAt);
  if (
    PACK_PHASES.some((phase) => phaseCount(phase) !== 1) ||
    order.join() !== [...order].sort((a, b) => a - b).join()
  ) {
    problems.push(
      `the ${id} job must run pack-node.ts plan, install and pack once each, in that order`,
    );
  }
  for (const step of steps) {
    const uses = usesOf(step);
    if (uses && !PACK_ACTIONS.some((prefix) => uses.startsWith(prefix))) {
      problems.push(`job ${id} uses ${uses}, which it may not`);
    }
    if (step["working-directory"] !== undefined) {
      problems.push(`job ${id} may not run a step in another directory`);
    }
    if (/\$\(|`|\beval\b/.test(runOf(step))) {
      problems.push(`job ${id} builds a command from text at run time`);
    }
    for (const command of commandsOf(step)) {
      if (
        command !== PACK_ROOT_INSTALL &&
        !PACK_SCRIPT.test(command) &&
        !extraCommands.includes(command)
      ) {
        problems.push(`job ${id} runs "${command}", which it may not`);
      }
    }
    if (WORKFLOW_TOKEN.test(JSON.stringify(step)) && !isFetchHistory(step)) {
      problems.push(
        `job ${id} hands the workflow token to a step other than fetch-history`,
      );
    }
    if (
      runOf(step).endsWith("pack-node.ts install") &&
      step.env !== undefined
    ) {
      problems.push(`the ${id} install step may not have an env`);
    }
  }
  return problems;
}

function packStepProblems(steps: Doc[]): string[] {
  const problems = packPhaseProblems(steps, "pack", [
    ROOT_LOCKFILE_CHECK,
    FETCH_HISTORY,
  ]);
  const uv = steps.filter((s) => usesOf(s)?.startsWith(SETUP_UV));
  const packAt = steps.findIndex((s) => runOf(s).endsWith("pack-node.ts pack"));
  const [setup] = uv;
  if (
    uv.length !== 1 ||
    !setup ||
    setup.if !== undefined ||
    setup["continue-on-error"] !== undefined ||
    steps.indexOf(setup) > packAt
  ) {
    problems.push(
      "the pack job must set up uv once before pack-node.ts pack, with no if or continue-on-error",
    );
  }
  for (const step of steps) {
    if (isCheckout(step) && withOf(step).ref !== HEAD_REF) {
      problems.push("the pack job must check out the pull request head sha");
    }
    if (
      (usesOf(step)?.startsWith("actions/setup-node@") &&
        "cache" in withOf(step)) ||
      (usesOf(step)?.startsWith(SETUP_UV) &&
        withOf(step)["enable-cache"] !== false)
    ) {
      problems.push("the pack job may not cache");
    }
    if (
      usesOf(step)?.startsWith(SETUP_UV) &&
      withOf(step).version !== UV_VERSION
    ) {
      problems.push(`the pack job must pin uv to ${UV_VERSION}`);
    }
    if (usesOf(step)?.startsWith("actions/upload-artifact@")) {
      const inputs = withOf(step);
      if (
        inputs.name !== PACK_ARTIFACT_NAME ||
        inputs.path !== `${expression("runner.temp")}/node-pack` ||
        inputs["if-no-files-found"] !== "error"
      ) {
        problems.push(
          "the pack artifact must be node-pack, read from runner.temp/node-pack, and fail when empty",
        );
      }
    }
  }
  return problems;
}

function fetchHistoryProblems(
  id: string,
  job: Doc,
  command: string,
  before: (step: Doc) => boolean,
): string[] {
  const steps = stepsOf(job);
  const fetches = steps.filter((step) => runOf(step).trim() === command);
  const [fetch] = fetches;
  const target = steps.findIndex(before);
  const skippable = [job, fetch].some(
    (unit) =>
      unit !== undefined &&
      (unit.if !== undefined || unit["continue-on-error"] !== undefined),
  );
  const problems: string[] = [];
  if (
    fetches.length !== 1 ||
    !fetch ||
    skippable ||
    target === -1 ||
    steps.indexOf(fetch) > target
  ) {
    problems.push(
      `the ${id} job must run "${command}" once, before the step that reads the history, with no if or continue-on-error`,
    );
  }
  if (fetch && !sameJson(fetch.env, FETCH_ENV)) {
    problems.push(
      `the ${id} fetch-history step must receive the pull request base sha as BASE_SHA, the head sha as HEAD_SHA and github.token as GH_TOKEN, and nothing else`,
    );
  }
  for (const step of steps.filter(isCheckout)) {
    if (withOf(step)["fetch-depth"] !== 1) {
      problems.push(
        `the ${id} job must check out with fetch-depth 1, because fetch-history reads the commits it needs`,
      );
    }
  }
  return problems;
}

function rootLockfileCheckProblems(id: string, job: Doc): string[] {
  const steps = stepsOf(job);
  const at = steps.findIndex(
    (step) => runOf(step).trim() === ROOT_LOCKFILE_CHECK,
  );
  const installs = steps.filter((step) => /\bnpm ci\b/.test(runOf(step)));
  const install = installs[0] ? steps.indexOf(installs[0]) : -1;
  const skippable = [job, steps[at], ...installs].some(
    (unit) =>
      unit !== undefined &&
      (unit.if !== undefined || unit["continue-on-error"] !== undefined),
  );
  return at === -1 || skippable || (install !== -1 && install < at)
    ? [
        `the ${id} job must run scripts/check-root-lockfile.ts before npm ci, with no if or continue-on-error`,
      ]
    : [];
}

// The library tests register only when GATE_LIBRARY_DIR names the installed
// library, so verify must link it and set the variable.
export const LIBRARY_TESTS_ENV = "GATE_LIBRARY_DIR";
const VERIFY_LIBRARY_STEPS = ["npm test ", "npm run docs:check"];
const VERIFY_STEPS = [
  LINK_LIBRARY,
  "npm run lint",
  "npm run typecheck",
  'npm test -- --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"',
  'node --experimental-strip-types scripts/check-skips.ts "$RUNNER_TEMP/vitest.json" scripts/skips.allowlist.txt',
  "npm run docs:check",
];

function verifyStepProblems(job: Doc): string[] {
  const steps = stepsOf(job);
  const matches = VERIFY_STEPS.map((command) =>
    steps.filter((step) => runOf(step).trim() === command),
  );
  const once = matches.every((found) => found.length === 1);
  const positions = matches.map(([step]) => (step ? steps.indexOf(step) : -1));
  const inOrder = positions.every(
    (at, i) => i === 0 || at > (positions[i - 1] ?? -1),
  );
  const skippable = [job, ...matches.flat()].some(
    (unit) => unit.if !== undefined || unit["continue-on-error"] !== undefined,
  );
  const problems =
    once && inOrder && !skippable
      ? []
      : [
          "job verify must link the gate library, then run lint, typecheck, test, check-skips and docs:check once each, in order, with no if or continue-on-error",
        ];
  const readsLibrary = steps.filter((step) =>
    VERIFY_LIBRARY_STEPS.some((start) => runOf(step).startsWith(start)),
  );
  if (
    readsLibrary.some(
      (step) => !sameJson(step.env, { [LIBRARY_TESTS_ENV]: LIBRARY_PATH }),
    )
  ) {
    problems.push(
      `job verify must run npm test and docs:check with ${LIBRARY_TESTS_ENV} set to the linked library`,
    );
  }
  return problems;
}

const COMMITLINT_DIR = "scripts/commit-tooling";
const COMMITLINT_INSTALL = `npm ci --prefix ${COMMITLINT_DIR} --ignore-scripts --no-audit --no-fund`;
const COMMITLINT_BIN = `${COMMITLINT_DIR}/node_modules/.bin/commitlint`;
const VERIFY_ROOT_INSTALL = "npm ci --ignore-scripts";
const COMMITLINT_FLAGS = `--config commitlint.config.mjs --cwd "$GITHUB_WORKSPACE"`;
const COMMITLINT_RUNS = [
  `${COMMITLINT_BIN} ${COMMITLINT_FLAGS} --from "$BASE_SHA" --to "$HEAD_SHA" --verbose`,
  `printf '%s\\n' "$PR_TITLE" | ${COMMITLINT_BIN} ${COMMITLINT_FLAGS}`,
];
const VERIFY_NPM_COMMANDS = [
  COMMITLINT_INSTALL,
  VERIFY_ROOT_INSTALL,
  ...VERIFY_STEPS.filter((command) => command.startsWith("npm ")),
];
const PULL_REQUEST_ONLY = "github.event_name == 'pull_request'";
const PACKAGE_MANAGERS = ["npm", "npx", "pnpm", "yarn", "corepack"];

const runsPackageManager = (line: string): boolean =>
  line
    .split(/[\s;&|()]+/)
    .some((word) => PACKAGE_MANAGERS.includes(word.split("/").pop() ?? ""));

function verifyInstallProblems(job: Doc): string[] {
  const problems: string[] = [];
  const commands = stepsOf(job).flatMap((step) =>
    runOf(step)
      .split("\n")
      .map((line) => line.trim()),
  );
  const count = (command: string) =>
    commands.filter((line) => line === command).length;
  if (count(COMMITLINT_INSTALL) !== 1) {
    problems.push(
      `job verify must install commitlint once with ${COMMITLINT_INSTALL}, from the committed lockfile`,
    );
  }
  if (count(VERIFY_ROOT_INSTALL) !== 1) {
    problems.push(
      `job verify must install the root with ${VERIFY_ROOT_INSTALL}`,
    );
  }
  if (
    commands.some(
      (line) => runsPackageManager(line) && !VERIFY_NPM_COMMANDS.includes(line),
    )
  ) {
    problems.push(
      "job verify may run only the two pinned npm installs and the npm lint, typecheck, test and docs:check commands",
    );
  }
  const commitlintLines = commands.filter((line) =>
    line.includes("commitlint"),
  );
  if (
    COMMITLINT_RUNS.some((run) => count(run) !== 1) ||
    commitlintLines.length !== COMMITLINT_RUNS.length
  ) {
    problems.push(
      `job verify must run commitlint from ${COMMITLINT_BIN} once for the commit messages and once for the pull request title, and no other commitlint line may appear`,
    );
  }
  const commitlintSteps = stepsOf(job).filter((step) =>
    runOf(step)
      .split("\n")
      .some((line) => COMMITLINT_RUNS.includes(line.trim())),
  );
  if (
    commitlintSteps.some(
      (step) =>
        step.if !== PULL_REQUEST_ONLY ||
        step["continue-on-error"] !== undefined,
    )
  ) {
    problems.push(
      `job verify must run each commitlint step only for a pull request (if: ${PULL_REQUEST_ONLY}), because a merge queue commit carries the pull request number in its subject, and may not set continue-on-error on it`,
    );
  }
  return problems;
}

function nodeTestsProblems(job: Doc, workflowEnv: unknown): string[] {
  const problems: string[] = [];
  const steps = stepsOf(job);
  if (!sameJson(job.permissions, NODE_TESTS_PERMISSIONS)) {
    problems.push(
      "the node-tests job permissions must be exactly contents read",
    );
  }
  const isPhase = (step: Doc, phase: string): boolean =>
    runOf(step).endsWith(`pack-node.ts ${phase}`);
  const order = NODE_TESTS_PHASES.map((phase) =>
    steps.findIndex((step) => isPhase(step, phase)),
  );
  if (
    NODE_TESTS_PHASES.some(
      (phase) => steps.filter((step) => isPhase(step, phase)).length !== 1,
    ) ||
    order.join() !== [...order].sort((a, b) => a - b).join()
  ) {
    problems.push(
      "the node-tests job must run pack-node.ts plan and test once each, in that order",
    );
  }
  const planStep = steps.find((step) => isPhase(step, "plan"));
  if (planStep && !sameJson(planStep.env, NODE_TESTS_PLAN_ENV)) {
    problems.push(
      "the node-tests plan step must receive the pull request base sha as BASE_SHA and the head sha as HEAD_SHA, and nothing else",
    );
  }
  if (
    [workflowEnv, job.env, ...steps.map((step) => step.env)].some(setsNodeId)
  ) {
    problems.push(
      "the node-tests job may not set NODE_ID in any env, because it makes plan pick a node without reading the pull request diff",
    );
  }
  if (
    [job, ...steps].some(
      (unit) =>
        unit.if !== undefined || unit["continue-on-error"] !== undefined,
    )
  ) {
    problems.push(
      "the node-tests job and its steps may not set if or continue-on-error",
    );
  }
  for (const step of steps) {
    const uses = usesOf(step);
    if (uses && !NODE_TESTS_ACTIONS.some((prefix) => uses.startsWith(prefix))) {
      problems.push(`job node-tests uses ${uses}, which it may not`);
    }
    if (uses?.startsWith(SETUP_UV) && withOf(step)["enable-cache"] !== false) {
      problems.push("the node-tests job must disable the uv cache");
    }
    if (step["working-directory"] !== undefined) {
      problems.push("job node-tests may not run a step in another directory");
    }
    if (/\$\(|`|\beval\b/.test(runOf(step))) {
      problems.push("job node-tests builds a command from text at run time");
    }
    for (const command of commandsOf(step)) {
      if (
        command !== PACK_ROOT_INSTALL &&
        command !== ROOT_LOCKFILE_CHECK &&
        command !== FETCH_HISTORY &&
        !NODE_TESTS_SCRIPT.test(command)
      ) {
        problems.push(`job node-tests runs "${command}", which it may not`);
      }
    }
    if (WORKFLOW_TOKEN.test(JSON.stringify(step)) && !isFetchHistory(step)) {
      problems.push("job node-tests hands the workflow token to a step");
    }
    if (isCheckout(step) && withOf(step).ref !== HEAD_REF) {
      problems.push(
        "the node-tests job must check out the pull request head sha",
      );
    }
    if (uses?.startsWith("actions/setup-node@") && "cache" in withOf(step)) {
      problems.push("the node-tests job may not cache");
    }
    if (
      uses?.startsWith("actions/setup-node@") &&
      withOf(step)["package-manager-cache"] !== false
    ) {
      problems.push(
        "the node-tests job must set package-manager-cache to false on setup-node",
      );
    }
  }
  return problems;
}

export function ciProblems(doc: Doc): string[] {
  const problems = [
    ...commonProblems(doc),
    ...cacheProblems(doc),
    ...secretProblems(doc, NO_SECRETS),
  ];
  if (!sameJson(triggers(doc), ["pull_request", "merge_group"])) {
    problems.push("ci.yml must run only on pull_request and merge_group");
  }
  if (!sameJson(doc.permissions, { contents: "read" })) {
    problems.push(
      "the ci.yml workflow level permissions must be contents read",
    );
  }
  if (doc.defaults !== undefined) {
    problems.push("ci.yml may not set workflow level defaults");
  }
  const sharedEnv = [doc.env, ...jobsOf(doc).map(([, job]) => job.env)];
  if (sharedEnv.some((env) => WORKFLOW_TOKEN.test(JSON.stringify(env)))) {
    problems.push(
      "ci.yml hands the workflow token to every step through a workflow or job env",
    );
  }
  const jobs = Object.fromEntries(jobsOf(doc));
  if (!sameJson(Object.keys(jobs), CI_JOBS)) {
    problems.push(
      `ci.yml must have the jobs ${CI_JOBS.join(", ")} and no other`,
    );
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (job.permissions !== undefined && !isRecord(job.permissions)) {
      problems.push(`job ${id} permissions must be a mapping, not a string`);
    }
    const permissions = isRecord(job.permissions) ? job.permissions : {};
    if (Object.values(permissions).some((value) => value !== "read")) {
      problems.push(`job ${id} has a write permission`);
    }
    if ("packages" in permissions) {
      problems.push(`job ${id} may not ask for the packages permission`);
    }
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
  }
  const pack = jobs.pack;
  if (pack) {
    if (!sameJson(pack.permissions, PACK_PERMISSIONS)) {
      problems.push("the pack job permissions must be exactly contents read");
    }
    problems.push(...packStepProblems(stepsOf(pack)));
  }
  for (const id of ["verify", "pack", "node-tests", "starter"]) {
    const job = jobs[id];
    if (job) problems.push(...rootLockfileCheckProblems(id, job));
  }
  const nodeTests = jobs["node-tests"];
  if (nodeTests) problems.push(...nodeTestsProblems(nodeTests, doc.env));
  const planPhase = (step: Doc): boolean =>
    runOf(step).endsWith("pack-node.ts plan");
  if (pack) {
    problems.push(
      ...fetchHistoryProblems("pack", pack, FETCH_HISTORY, planPhase),
    );
  }
  if (nodeTests) {
    problems.push(
      ...fetchHistoryProblems(
        "node-tests",
        nodeTests,
        FETCH_HISTORY,
        planPhase,
      ),
    );
  }
  if (jobs.verify) {
    problems.push(
      ...fetchHistoryProblems(
        "verify",
        jobs.verify,
        VERIFY_FETCH_HISTORY,
        (step) => runOf(step).includes("commitlint --config"),
      ),
    );
  }
  if (jobs.starter) problems.push(...starterProblems(jobs.starter, doc.env));
  if (jobs.verify) problems.push(...verifyStepProblems(jobs.verify));
  if (jobs.verify) problems.push(...verifyInstallProblems(jobs.verify));
  return problems;
}

const PUBLISH_STATUS_PATHS = ["nodes/*/*/*/registration.yaml"];
const PUBLISH_STATUS_PERMISSIONS = {
  contents: "read",
  "pull-requests": "write",
};
const PUBLISH_STATUS_GUARDED_NAME = "BUILD_TRIGGER_TOKEN";
const PUBLISH_STATUS_SCRIPT = "scripts/publish-status.ts";
const PUBLISH_STATUS_COMMAND = `node --experimental-strip-types ${PUBLISH_STATUS_SCRIPT}`;
const PUBLISH_STATUS_RULES: SecretRules = {
  secrets: { status: [PUBLISH_STATUS_GUARDED_NAME] },
  environments: { status: "build-trigger" },
  appTokenJobs: [],
};

const sameSet = (a: unknown, b: string[]): boolean =>
  Array.isArray(a) && sameJson([...a].sort(), [...b].sort());

const sameEntries = (a: unknown, b: Doc): boolean =>
  isRecord(a) &&
  sameJson(
    Object.entries(a).sort(([x], [y]) => x.localeCompare(y)),
    Object.entries(b).sort(([x], [y]) => x.localeCompare(y)),
  );

function publishStatusTriggerProblems(doc: Doc): string[] {
  if (!sameJson(triggers(doc), ["push"])) {
    return ["publish-status.yml must run only on push"];
  }
  const push = isRecord(doc.on) && isRecord(doc.on.push) ? doc.on.push : {};
  const problems: string[] = [];
  if (!sameJson(Object.keys(push).sort(), ["branches", "paths"])) {
    problems.push(
      "the publish-status.yml push trigger must set only branches and paths",
    );
  }
  if (!sameJson(push.branches, ["main"])) {
    problems.push("publish-status.yml must run only for pushes to main");
  }
  if (!sameSet(push.paths, PUBLISH_STATUS_PATHS)) {
    problems.push(
      `publish-status.yml must run only for the paths ${PUBLISH_STATUS_PATHS.join(", ")}`,
    );
  }
  return problems;
}

const isStatusCommand = (step: Doc): boolean =>
  runOf(step).trim() === PUBLISH_STATUS_COMMAND;

function publishStatusSecretProblems(doc: Doc): string[] {
  const message = `${PUBLISH_STATUS_GUARDED_NAME} may appear only in the env of the step that runs ${PUBLISH_STATUS_SCRIPT}`;
  const outside = structuredClone(doc);
  let exempt = false;
  for (const [, job] of jobsOf(outside)) {
    job.steps = stepsOf(job).filter((step) => {
      if (exempt || !isStatusCommand(step)) return true;
      exempt = true;
      return false;
    });
  }
  const problems: string[] = [];
  if (JSON.stringify(outside).includes(PUBLISH_STATUS_GUARDED_NAME)) {
    problems.push(message);
  }
  const first = jobsOf(doc)
    .flatMap(([, job]) => stepsOf(job))
    .find(isStatusCommand);
  if (first) {
    const { env: _env, ...rest } = first;
    if (JSON.stringify(rest).includes(PUBLISH_STATUS_GUARDED_NAME)) {
      problems.push(message);
    }
  }
  return problems;
}

// The rules shared by the workflows that hold one job, named status, with a write permission.
function statusJobProblems(
  doc: Doc,
  file: string,
  permissions: Doc,
  granted: string,
): string[] {
  const problems: string[] = [];
  if (!sameJson(doc.permissions, {})) {
    problems.push(`the ${file} workflow level permissions must be empty`);
  }
  if (doc.env !== undefined) {
    problems.push(`the ${file} workflow may not set a workflow level env`);
  }
  const jobs = Object.fromEntries(jobsOf(doc));
  if (!sameJson(Object.keys(jobs), ["status"])) {
    problems.push(`${file} must have the job status and no other`);
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (!sameEntries(job.permissions, permissions)) {
      problems.push(`job ${id} permissions must be exactly ${granted}`);
    }
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
  }
  return problems;
}

export function publishStatusProblems(doc: Doc): string[] {
  return [
    ...commonProblems(doc),
    ...cacheProblems(doc),
    ...checkoutProblems(doc),
    ...secretProblems(doc, PUBLISH_STATUS_RULES),
    ...publishStatusTriggerProblems(doc),
    ...publishStatusSecretProblems(doc),
    ...statusJobProblems(
      doc,
      "publish-status.yml",
      PUBLISH_STATUS_PERMISSIONS,
      "contents read and pull-requests write",
    ),
  ];
}

const CLA_PERMISSIONS = {
  contents: "read",
  "pull-requests": "write",
  statuses: "write",
};
const CLA_SCRIPT = "scripts/cla.ts";
const CLA_RUN = `node --experimental-strip-types ${CLA_SCRIPT}`;
const CLA_COMMANDS = ["npm ci --omit=dev --ignore-scripts", CLA_RUN];
const CLA_RULES: SecretRules = {
  secrets: {},
  environments: {},
  appTokenJobs: [],
};
const CLA_PULL_REQUEST_ONLY = "github.event.issue.pull_request";
const CLA_EVENT_NUMBER = "github.event.issue.number";
const EVENT_REFERENCE = /github\.event\.[A-Za-z_.]+/g;

function claStepProblems(job: Doc): string[] {
  const problems: string[] = [];
  for (const step of stepsOf(job)) {
    const command = runOf(step).trim();
    if (command !== "" && !CLA_COMMANDS.includes(command)) {
      problems.push(`job status runs "${command}", which it may not`);
    }
    const { env: _env, ...rest } = step;
    if (
      WORKFLOW_TOKEN.test(JSON.stringify(command === CLA_RUN ? rest : step))
    ) {
      problems.push(
        `the workflow token may appear only in the env of the step that runs ${CLA_SCRIPT}`,
      );
    }
    // The comment text and the pull request title come from anyone, so a step reads none of them.
    for (const [reference] of JSON.stringify(step).matchAll(EVENT_REFERENCE)) {
      if (reference !== CLA_EVENT_NUMBER) {
        problems.push(
          `job status passes ${reference} to a step, and a step may read only ${CLA_EVENT_NUMBER}`,
        );
      }
    }
  }
  return problems;
}

const RULESET_TRIGGERS = {
  schedule: [{ cron: "17 6 * * *" }],
  workflow_dispatch: null,
};
const RULESET_SECRET = "RULESET_READ_TOKEN";
const RULESET_COMMAND =
  "node --experimental-strip-types scripts/check-ruleset.ts UiPath/uipath-extensions 29242906 --skip-bypass-actors";
const RULESET_RULES: SecretRules = {
  secrets: { check: [RULESET_SECRET] },
  environments: { check: "ruleset" },
  appTokenJobs: [],
};

const RULESET_CHECK_JOB_KEYS = [
  "environment",
  "permissions",
  "runs-on",
  "steps",
  "timeout-minutes",
];
const RULESET_CHECK_STEP_KEYS = [
  ["uses", "with"],
  ["uses", "with"],
  ["env", "name", "run"],
];
const RULESET_CHECKOUT_WITH = {
  ref: expression("github.sha"),
  "persist-credentials": false,
};
const RULESET_SETUP_NODE_WITH = {
  "node-version": 22,
  "package-manager-cache": false,
};

function rulesetCheckJobProblems(job: Doc): string[] {
  const problems: string[] = [];
  if (!sameEntries(job.permissions, { contents: "read" })) {
    problems.push("job check permissions must be exactly contents read");
  }
  const steps = stepsOf(job);
  const actions = steps.map((s) => usesOf(s)?.split("@")[0]);
  if (
    !sameJson(actions, ["actions/checkout", "actions/setup-node", undefined])
  ) {
    problems.push(
      "job check must run checkout, setup-node and then the one script step",
    );
  }
  const last = steps.at(-1) ?? {};
  if (runOf(last) !== RULESET_COMMAND) {
    problems.push(`the check job must run exactly ${RULESET_COMMAND}`);
  }
  if (
    !sameJson(last.env, { GH_TOKEN: expression(`secrets.${RULESET_SECRET}`) })
  ) {
    problems.push(
      `the script step env must be exactly GH_TOKEN from secrets.${RULESET_SECRET}`,
    );
  }
  if (
    [job, ...steps].some(
      (unit) =>
        unit.if !== undefined || unit["continue-on-error"] !== undefined,
    )
  ) {
    problems.push(
      "the check job and its steps may not set if or continue-on-error",
    );
  }
  if (
    [job, ...steps].some(
      (unit) => unit.shell !== undefined || unit.defaults !== undefined,
    )
  ) {
    problems.push("the check job and its steps may not set shell or defaults");
  }
  if (
    !sameJson(Object.keys(job).sort(), RULESET_CHECK_JOB_KEYS) ||
    job["runs-on"] !== "ubuntu-latest" ||
    !sameJson(
      steps.map((step) => Object.keys(step).sort()),
      RULESET_CHECK_STEP_KEYS,
    ) ||
    !sameJson(steps[0]?.with, RULESET_CHECKOUT_WITH) ||
    !sameJson(steps[1]?.with, RULESET_SETUP_NODE_WITH)
  ) {
    problems.push(
      "the check job and its steps must have exactly the expected keys and inputs, so no env, working-directory or other option can change the script",
    );
  }
  const { env: _scriptEnv, ...lastRest } = last;
  const { steps: _steps, ...jobRest } = job;
  const outside = [jobRest, ...steps.slice(0, -1), lastRest];
  if (JSON.stringify(outside).includes(RULESET_SECRET)) {
    problems.push(
      `${RULESET_SECRET} may appear only in the env of the step that runs scripts/check-ruleset.ts`,
    );
  }
  return problems;
}

const RULESET_ALERT_IF = "failure() && github.ref == 'refs/heads/main'";

function rulesetAlertJobProblems(job: Doc): string[] {
  const problems: string[] = [];
  if (!sameEntries(job.permissions, { issues: "write" })) {
    problems.push("job alert permissions must be exactly issues write");
  }
  if (job.needs !== "check" || job.if !== RULESET_ALERT_IF) {
    problems.push(
      `job alert must need check and run only on ${RULESET_ALERT_IF}`,
    );
  }
  if (stepsOf(job).some(usesOf)) {
    problems.push("job alert may not use an action");
  }
  return problems;
}

export function rulesetProblems(doc: Doc): string[] {
  const problems = [
    ...commonProblems(doc),
    ...cacheProblems(doc),
    ...checkoutProblems(doc),
    ...secretProblems(doc, RULESET_RULES),
  ];
  if (!sameJson(doc.on, RULESET_TRIGGERS)) {
    problems.push(
      "ruleset.yml must run only on its daily schedule and workflow_dispatch with no inputs",
    );
  }
  if (!sameJson(doc.permissions, {})) {
    problems.push("the ruleset.yml workflow level permissions must be empty");
  }
  if (doc.env !== undefined) {
    problems.push("ruleset.yml may not set a workflow level env");
  }
  if (doc.defaults !== undefined) {
    problems.push("ruleset.yml may not set workflow level defaults");
  }
  const jobs = Object.fromEntries(jobsOf(doc));
  if (!sameJson(Object.keys(jobs), ["check", "alert"])) {
    problems.push(
      "ruleset.yml must have the jobs check and alert and no other",
    );
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
  }
  if (jobs.check) problems.push(...rulesetCheckJobProblems(jobs.check));
  if (jobs.alert) problems.push(...rulesetAlertJobProblems(jobs.alert));
  return problems;
}

export function claProblems(doc: Doc): string[] {
  const problems = [
    ...commonProblems(doc),
    ...cacheProblems(doc),
    ...checkoutProblems(doc),
    ...secretProblems(doc, CLA_RULES),
  ];
  const comment =
    isRecord(doc.on) && isRecord(doc.on.issue_comment)
      ? doc.on.issue_comment
      : {};
  if (
    !sameJson(triggers(doc), ["issue_comment"]) ||
    !sameJson(comment, { types: ["created"] })
  ) {
    problems.push("cla.yml must run only on issue_comment, created");
  }
  problems.push(
    ...statusJobProblems(
      doc,
      "cla.yml",
      CLA_PERMISSIONS,
      "contents read, pull-requests write and statuses write",
    ),
  );
  for (const [id, job] of jobsOf(doc)) {
    if (!String(job.if).startsWith(`${CLA_PULL_REQUEST_ONLY} &&`)) {
      problems.push(`job ${id} must run only for a comment on a pull request`);
    }
    if (job.env !== undefined) {
      problems.push(`job ${id} may not set a job level env`);
    }
    problems.push(...claStepProblems(job));
  }
  return problems;
}

const STARTER_PERMISSIONS = { contents: "read" };
const STARTER_ACTIONS = ["actions/checkout@", "actions/setup-node@"];
const STARTER_DIR = "starter";
const STARTER_COMMANDS = [
  ROOT_LOCKFILE_CHECK,
  "npm ci --ignore-scripts",
  "npm run lint",
  "npm run typecheck",
  "npm test",
];

function starterProblems(job: Doc, workflowEnv: unknown): string[] {
  const problems: string[] = [];
  const steps = stepsOf(job);
  if (!sameJson(job.permissions, STARTER_PERMISSIONS)) {
    problems.push("the starter job permissions must be exactly contents read");
  }
  if (workflowEnv !== undefined) {
    problems.push(
      "the workflow env must be unset while the starter job runs, because every step inherits it and an npm setting such as NPM_CONFIG_SCRIPT_SHELL changes what the npm commands run",
    );
  }
  if (
    [job, ...steps].some(
      (unit) =>
        unit.env !== undefined ||
        unit.if !== undefined ||
        unit["continue-on-error"] !== undefined,
    )
  ) {
    problems.push(
      "the starter job and its steps may not set env, if or continue-on-error",
    );
  }
  if (
    [job, ...steps].some(
      (unit) => unit.shell !== undefined || unit.defaults !== undefined,
    )
  ) {
    problems.push(
      "the starter job and its steps may not set shell or defaults",
    );
  }
  const runs = steps.filter((step) => step.run !== undefined).map(runOf);
  if (!sameJson(runs, STARTER_COMMANDS)) {
    problems.push(
      "the starter job must run the root lockfile check, install, lint, typecheck and test once each, in that order",
    );
  }
  for (const step of steps) {
    const uses = usesOf(step);
    if (uses && !STARTER_ACTIONS.some((prefix) => uses.startsWith(prefix))) {
      problems.push(`job starter uses ${uses}, which it may not`);
    }
    if (/\$\(|`|\beval\b/.test(runOf(step))) {
      problems.push("job starter builds a command from text at run time");
    }
    for (const command of commandsOf(step)) {
      if (!STARTER_COMMANDS.includes(command)) {
        problems.push(`job starter runs "${command}", which it may not`);
      }
    }
    if (
      /^npm /.test(runOf(step)) &&
      step["working-directory"] !== STARTER_DIR
    ) {
      problems.push(
        `the starter job must run each npm step in working-directory ${STARTER_DIR}`,
      );
    }
    if (isCheckout(step)) {
      const inputs = withOf(step);
      if (inputs.ref !== HEAD_REF || inputs["persist-credentials"] !== false) {
        problems.push(
          "the starter job must check out the pull request head sha with persist-credentials false",
        );
      }
    }
    if (uses?.startsWith("actions/setup-node@")) {
      const inputs = withOf(step);
      if ("cache" in inputs || "registry-url" in inputs) {
        problems.push(
          "the starter job may not set cache or registry-url on setup-node",
        );
      }
      if (inputs["package-manager-cache"] !== false) {
        problems.push(
          "the starter job must set package-manager-cache to false on setup-node",
        );
      }
    }
  }
  return problems;
}

const PR_STATUS_TRIGGERS = {
  workflow_run: {
    workflows: ["CI", "Review signal"],
    types: ["requested", "completed"],
  },
};
const PR_STATUS_PERMISSIONS = {
  contents: "read",
  "pull-requests": "write",
  actions: "read",
  statuses: "read",
};
const PR_STATUS_COMMANDS = [
  PACK_ROOT_INSTALL,
  "node --experimental-strip-types scripts/pr-status.ts",
];
export function prStatusProblems(doc: Doc): string[] {
  const problems = [
    ...commonProblems(doc),
    ...cacheProblems(doc),
    ...checkoutProblems(doc),
    ...secretProblems(doc, NO_SECRETS),
  ];
  if (!sameJson(doc.on, PR_STATUS_TRIGGERS)) {
    problems.push(
      "pr-status.yml must run only on workflow_run of CI and Review signal, for the types requested and completed",
    );
  }
  if (!sameJson(doc.permissions, {})) {
    problems.push("the pr-status.yml workflow level permissions must be empty");
  }
  if (doc.env !== undefined) {
    problems.push("pr-status.yml may not set a workflow level env");
  }
  const jobs = Object.fromEntries(jobsOf(doc));
  if (!sameJson(Object.keys(jobs), ["status"])) {
    problems.push("pr-status.yml must have the job status and no other");
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (!sameEntries(job.permissions, PR_STATUS_PERMISSIONS)) {
      problems.push(
        `job ${id} permissions must be exactly contents read, pull-requests write, actions read and statuses read`,
      );
    }
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
    const runs = stepsOf(job)
      .filter((step) => step.run !== undefined)
      .map(runOf);
    if (!sameJson(runs, PR_STATUS_COMMANDS)) {
      problems.push(
        `the pr-status.yml run steps must be exactly ${PR_STATUS_COMMANDS.join(" and then ")}`,
      );
    }
  }
  return problems;
}

const REVIEW_SIGNAL_TRIGGERS = {
  pull_request_review: { types: ["submitted", "dismissed"] },
};

export function reviewSignalProblems(doc: Doc): string[] {
  const problems = commonProblems(doc);
  if (doc.name !== "Review signal") {
    problems.push("review-signal.yml must keep the name Review signal");
  }
  if (!sameJson(doc.on, REVIEW_SIGNAL_TRIGGERS)) {
    problems.push(
      "review-signal.yml must run only on pull_request_review, for the types submitted and dismissed",
    );
  }
  if (!sameJson(doc.permissions, {})) {
    problems.push(
      "the review-signal.yml workflow level permissions must be empty",
    );
  }
  const jobs = jobsOf(doc);
  if (jobs.length !== 1) {
    problems.push("review-signal.yml must have one job");
  }
  for (const [id, job] of jobs) {
    if (job.permissions !== undefined) {
      problems.push(`job ${id} may not set permissions`);
    }
    if (typeof job["timeout-minutes"] !== "number") {
      problems.push(`job ${id} needs timeout-minutes`);
    }
    if (job.uses !== undefined || stepsOf(job).some(usesOf)) {
      problems.push(`job ${id} may not use an action or a reusable workflow`);
    }
    if (!sameJson(job.steps, [{ run: "true" }])) {
      problems.push(`job ${id} must have the one step run: "true"`);
    }
  }
  return problems;
}
