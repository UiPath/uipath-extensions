import { describe, expect, it } from "vitest";
import { checkSettings, SETTINGS } from "../scripts/check-settings.ts";
import { fakeApi } from "./fake-api.ts";
import { postA1, rule, workflowsRuleset } from "./ruleset-fixtures.ts";

const EXTENSIONS = "UiPath/uipath-extensions";
const WORKFLOWS = "UiPath/uipath-extensions-workflows";

type Routes = {
  get: Record<string, unknown>;
  getAll: Record<string, unknown[]>;
};

function matching(): Routes {
  const routes: Routes = { get: {}, getAll: {} };
  for (const [repository, expected] of Object.entries(SETTINGS)) {
    const base = `repos/${repository}`;
    routes.get[base] = { default_branch: "main" };
    routes.get[`${base}/rulesets/${expected.rulesetId}`] =
      repository === EXTENSIONS ? postA1() : workflowsRuleset();
    routes.getAll[
      `${base}/collaborators?affiliation=direct&permission=admin&per_page=100`
    ] = expected.admins.map((login) => ({ login }));
    routes.get[`${base}/actions/secrets`] = {
      secrets: expected.repoSecrets.map((name) => ({ name })),
    };
    routes.get[`${base}/dependabot/secrets`] = {
      secrets: expected.dependabotSecrets.map((name) => ({ name })),
    };
    routes.get[`${base}/environments`] = {
      environments: Object.entries(expected.environments).map(
        ([name, environment]) => ({
          name,
          can_admins_bypass: environment.adminsBypass,
          deployment_branch_policy:
            environment.branches === "any"
              ? null
              : { protected_branches: false, custom_branch_policies: true },
        }),
      ),
    };
    for (const [name, environment] of Object.entries(expected.environments)) {
      routes.get[`${base}/environments/${name}/secrets`] = {
        secrets: environment.secrets.map((secret) => ({ name: secret })),
      };
      if (environment.branches === "main") {
        routes.get[`${base}/environments/${name}/deployment-branch-policies`] =
          { branch_policies: [{ name: "main", type: "branch" }] };
      }
    }
  }
  return routes;
}

async function check(change: (routes: Routes) => void): Promise<string[]> {
  const routes = matching();
  change(routes);
  return checkSettings(fakeApi({ ...routes, strict: true }).api);
}

const ADMINS = `collaborators?affiliation=direct&permission=admin&per_page=100`;
const environments = (routes: Routes, repository: string) =>
  routes.get[`repos/${repository}/environments`] as {
    environments: Record<string, unknown>[];
  };

describe("checkSettings", () => {
  it("reports no difference when every setting matches", async () => {
    expect(await check(() => {})).toEqual([]);
  });

  it("reports a direct admin that is not expected", async () => {
    const problems = await check((routes) => {
      routes.getAll[`repos/${EXTENSIONS}/${ADMINS}`]?.push({
        login: "mallory",
      });
    });
    expect(problems).toEqual([
      `${EXTENSIONS} admins: expected ${JSON.stringify(SETTINGS[EXTENSIONS]?.admins)}, found ${JSON.stringify([...(SETTINGS[EXTENSIONS]?.admins ?? []), "mallory"].sort())}`,
    ]);
  });

  it("reports an environment that is missing and one that is not expected", async () => {
    const problems = await check((routes) => {
      const list = environments(routes, WORKFLOWS);
      list.environments = list.environments.filter(
        (environment) => environment.name !== "library",
      );
      list.environments.push({
        name: "extra",
        can_admins_bypass: false,
        deployment_branch_policy: null,
      });
      routes.get[`repos/${WORKFLOWS}/environments/extra/secrets`] = {
        secrets: [],
      };
    });
    expect(problems).toEqual([
      `${WORKFLOWS} environment extra: not expected`,
      `${WORKFLOWS} environment library: missing`,
    ]);
  });

  it("reports an environment that lets admins bypass its protection", async () => {
    const problems = await check((routes) => {
      const found = environments(routes, EXTENSIONS).environments.find(
        (environment) => environment.name === "ruleset",
      );
      if (found) found.can_admins_bypass = true;
    });
    expect(problems).toEqual([
      `${EXTENSIONS} environment ruleset can_admins_bypass: expected false, found true`,
    ]);
  });

  it("reports a branch policy with a second branch", async () => {
    const problems = await check((routes) => {
      routes.get[
        `repos/${EXTENSIONS}/environments/build-trigger/deployment-branch-policies`
      ] = {
        branch_policies: [
          { name: "main", type: "branch" },
          { name: "release", type: "branch" },
        ],
      };
    });
    expect(problems).toEqual([
      `${EXTENSIONS} environment build-trigger branches: expected main, found branches ["main (branch)","release (branch)"]`,
    ]);
  });

  it("reports a tag policy named main, which is not the main branch", async () => {
    const problems = await check((routes) => {
      routes.get[
        `repos/${EXTENSIONS}/environments/ruleset/deployment-branch-policies`
      ] = { branch_policies: [{ name: "main", type: "tag" }] };
    });
    expect(problems).toEqual([
      `${EXTENSIONS} environment ruleset branches: expected main, found branches ["main (tag)"]`,
    ]);
  });

  it("reports a default branch other than main", async () => {
    const problems = await check((routes) => {
      routes.get[`repos/${WORKFLOWS}`] = { default_branch: "release" };
    });
    expect(problems).toEqual([
      `${WORKFLOWS} default branch: expected "main", found "release"`,
    ]);
  });

  it("reports an unexpected environment named like an inherited property", async () => {
    const problems = await check((routes) => {
      environments(routes, EXTENSIONS).environments.push({
        name: "constructor",
        can_admins_bypass: false,
        deployment_branch_policy: null,
      });
    });
    expect(problems).toEqual([
      `${EXTENSIONS} environment constructor: not expected`,
    ]);
  });

  it("reports an environment open to any branch where main is expected", async () => {
    const problems = await check((routes) => {
      const found = environments(routes, WORKFLOWS).environments.find(
        (environment) => environment.name === "catalog",
      );
      if (found) found.deployment_branch_policy = null;
    });
    expect(problems).toEqual([
      `${WORKFLOWS} environment catalog branches: expected main, found any`,
    ]);
  });

  it("reports an environment limited to protected branches", async () => {
    const problems = await check((routes) => {
      const found = environments(routes, WORKFLOWS).environments.find(
        (environment) => environment.name === "catalog",
      );
      if (found) {
        found.deployment_branch_policy = {
          protected_branches: true,
          custom_branch_policies: false,
        };
      }
    });
    expect(problems).toEqual([
      `${WORKFLOWS} environment catalog branches: expected main, found protected branches`,
    ]);
  });

  it("reports an extra environment secret", async () => {
    const problems = await check((routes) => {
      routes.get[`repos/${EXTENSIONS}/environments/copilot/secrets`] = {
        secrets: [{ name: "COPILOT_TOKEN" }],
      };
    });
    expect(problems).toEqual([
      `${EXTENSIONS} environment copilot secrets: expected [], found ["COPILOT_TOKEN"]`,
    ]);
  });

  it("reports a repository secret and a Dependabot secret", async () => {
    const problems = await check((routes) => {
      routes.get[`repos/${WORKFLOWS}/actions/secrets`] = {
        secrets: [{ name: "PAT" }],
      };
      routes.get[`repos/${WORKFLOWS}/dependabot/secrets`] = {
        secrets: [{ name: "NPM_TOKEN" }],
      };
    });
    expect(problems).toEqual([
      `${WORKFLOWS} secrets: expected [], found ["PAT"]`,
      `${WORKFLOWS} dependabot secrets: expected [], found ["NPM_TOKEN"]`,
    ]);
  });

  it("prefixes a ruleset difference with its repository", async () => {
    const problems = await check((routes) => {
      const changed = workflowsRuleset();
      rule(changed, "pull_request").require_last_push_approval = false;
      routes.get[
        `repos/${WORKFLOWS}/rulesets/${SETTINGS[WORKFLOWS]?.rulesetId}`
      ] = changed;
    });
    expect(problems).toEqual([
      `${WORKFLOWS} pull_request.require_last_push_approval: expected true, found false`,
    ]);
  });

  it("reports a bypass actor on the workflows ruleset", async () => {
    const problems = await check((routes) => {
      const changed = workflowsRuleset();
      changed.bypass_actors = [
        { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" },
      ];
      routes.get[
        `repos/${WORKFLOWS}/rulesets/${SETTINGS[WORKFLOWS]?.rulesetId}`
      ] = changed;
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(`${WORKFLOWS} bypass_actors: expected []`);
  });
});
