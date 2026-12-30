import { checkRuleset, list, record, show } from "./check-ruleset.ts";
import { isEntryPoint, run } from "./exec.ts";
import { createApi, type GhApi, runMain } from "./gh-api.ts";

interface Environment {
  adminsBypass: boolean;
  branches: "main" | "any";
  secrets: string[];
}

interface Settings {
  rulesetId: string;
  admins: string[];
  environments: Record<string, Environment>;
  repoSecrets: string[];
  dependabotSecrets: string[];
}

export const SETTINGS: Record<string, Settings> = {
  "UiPath/uipath-extensions": {
    rulesetId: "29242906",
    admins: ["baishalighosh", "nikhil-maryala", "rliuup"],
    environments: {
      "build-trigger": {
        adminsBypass: false,
        branches: "main",
        secrets: ["BUILD_TRIGGER_TOKEN"],
      },
      copilot: { adminsBypass: false, branches: "any", secrets: [] },
      ruleset: {
        adminsBypass: false,
        branches: "main",
        secrets: ["RULESET_READ_TOKEN"],
      },
    },
    repoSecrets: [],
    dependabotSecrets: [],
  },
  "UiPath/uipath-extensions-workflows": {
    rulesetId: "26785374",
    admins: [
      "HaowenZhangBD",
      "nikhil-maryala",
      "rge-uipath",
      "rliuup",
      "rohitjain-uipath",
    ],
    environments: {
      catalog: {
        adminsBypass: false,
        branches: "main",
        secrets: ["CATALOG_SAS_URL"],
      },
      "catalog-notifications": {
        adminsBypass: false,
        branches: "main",
        secrets: [],
      },
      "catalog-rollout": { adminsBypass: false, branches: "main", secrets: [] },
      copilot: { adminsBypass: false, branches: "any", secrets: [] },
      library: {
        adminsBypass: false,
        branches: "main",
        secrets: ["SDK_READ_TOKEN"],
      },
    },
    repoSecrets: [],
    dependabotSecrets: [],
  },
};

const sorted = (values: unknown[]): string[] => values.map(String).sort();

const namesOf = (items: unknown, key: string): string[] =>
  sorted(list(items).map((item) => record(item)[key]));

function differ(label: string, expected: string[], found: string[]): string[] {
  const want = sorted(expected);
  return JSON.stringify(want) === JSON.stringify(found)
    ? []
    : [`${label}: expected ${show(want)}, found ${show(found)}`];
}

async function branchesOf(
  api: GhApi,
  path: string,
  policy: unknown,
): Promise<string> {
  if (policy === null || policy === undefined) return "any";
  const { protected_branches, custom_branch_policies } = record(policy);
  if (protected_branches !== false || custom_branch_policies !== true) {
    return "protected branches";
  }
  const policies = list(
    record(await api.get(`${path}/deployment-branch-policies`)).branch_policies,
  ).map(record);
  const found = policies.map((policy) => `${policy.name} (${policy.type})`);
  return policies.length === 1 &&
    policies[0]?.name === "main" &&
    policies[0]?.type === "branch"
    ? "main"
    : `branches ${show(found.sort())}`;
}

async function environmentProblems(
  api: GhApi,
  repository: string,
  expected: Record<string, Environment>,
): Promise<string[]> {
  const path = `repos/${repository}/environments`;
  const live = list(record(await api.get(path)).environments).map(record);
  const problems = live
    .map((environment) => String(environment.name))
    .filter((name) => !Object.hasOwn(expected, name))
    .sort()
    .map((name) => `environment ${name}: not expected`);
  for (const [name, want] of Object.entries(expected)) {
    const environment = live.find((candidate) => candidate.name === name);
    if (!environment) {
      problems.push(`environment ${name}: missing`);
      continue;
    }
    if (environment.can_admins_bypass !== want.adminsBypass) {
      problems.push(
        `environment ${name} can_admins_bypass: expected ${show(want.adminsBypass)}, found ${show(environment.can_admins_bypass)}`,
      );
    }
    const branches = await branchesOf(
      api,
      `${path}/${name}`,
      environment.deployment_branch_policy,
    );
    if (branches !== want.branches) {
      problems.push(
        `environment ${name} branches: expected ${want.branches}, found ${branches}`,
      );
    }
    problems.push(
      ...differ(
        `environment ${name} secrets`,
        want.secrets,
        namesOf(
          record(await api.get(`${path}/${name}/secrets`)).secrets,
          "name",
        ),
      ),
    );
  }
  return problems;
}

async function repositoryProblems(
  api: GhApi,
  repository: string,
  expected: Settings,
): Promise<string[]> {
  const base = `repos/${repository}`;
  const defaultBranch = record(await api.get(base)).default_branch;
  const admins = await api.getAll(
    `${base}/collaborators?affiliation=direct&permission=admin&per_page=100`,
  );
  return [
    ...(defaultBranch === "main"
      ? []
      : [`default branch: expected "main", found ${show(defaultBranch)}`]),
    ...(await checkRuleset(api, repository, expected.rulesetId, false)),
    ...differ("admins", expected.admins, namesOf(admins, "login")),
    ...(await environmentProblems(api, repository, expected.environments)),
    ...differ(
      "secrets",
      expected.repoSecrets,
      namesOf(record(await api.get(`${base}/actions/secrets`)).secrets, "name"),
    ),
    ...differ(
      "dependabot secrets",
      expected.dependabotSecrets,
      namesOf(
        record(await api.get(`${base}/dependabot/secrets`)).secrets,
        "name",
      ),
    ),
  ];
}

export async function checkSettings(api: GhApi): Promise<string[]> {
  const problems: string[] = [];
  for (const [repository, expected] of Object.entries(SETTINGS)) {
    const found = await repositoryProblems(api, repository, expected);
    problems.push(...found.map((line) => `${repository} ${line}`));
  }
  return problems;
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const problems = await checkSettings(createApi(run));
    if (problems.length > 0) throw new Error(problems.join("\n"));
    console.log("repository settings match the expected state");
  });
}
