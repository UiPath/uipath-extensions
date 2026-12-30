import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRuleset } from "../scripts/check-ruleset.ts";
import { fakeApi, REPO } from "./fake-api.ts";

const ID = "29242906";
const PATH = `repos/${REPO}/rulesets/${ID}`;

type Rule = { type: string; parameters?: Record<string, unknown> };
type Ruleset = Record<string, unknown> & { rules: Rule[] };

const SECURITY_PATHS = [
  "nodes/**",
  "scripts/**",
  ".github/**",
  "policy/**",
  "publishers/**",
  "schemas/**",
  "package.json",
  "package-lock.json",
];

const securityReviewer = () => ({
  minimum_approvals: 1,
  file_patterns: SECURITY_PATHS,
  reviewer: { id: 20942367, type: "Team" },
});

const mergeQueue = () => ({
  check_response_timeout_minutes: 60,
  grouping_strategy: "ALLGREEN",
  max_entries_to_build: 1,
  max_entries_to_merge: 1,
  merge_method: "SQUASH",
  min_entries_to_merge: 1,
  min_entries_to_merge_wait_minutes: 5,
});

const EXPECTED_REVIEWERS =
  '[{"reviewer":"Team 20942367","minimum_approvals":1,"file_patterns":[".github/**","nodes/**","package-lock.json","package.json","policy/**","publishers/**","schemas/**","scripts/**"]}]';

const preA1 = (): Ruleset =>
  JSON.parse(
    readFileSync(
      new URL("./fixtures/ruleset/pre-a1.json", import.meta.url),
      "utf8",
    ),
  );

const rule = (ruleset: Ruleset, type: string): Record<string, unknown> => {
  const found = ruleset.rules.find((candidate) => candidate.type === type);
  if (!found?.parameters) throw new Error(`fixture has no ${type} rule`);
  return found.parameters;
};

function postA1(): Ruleset {
  const ruleset = preA1();
  const status = rule(ruleset, "required_status_checks");
  (status.required_status_checks as unknown[]).push(
    { context: "validate", integration_id: 15368 },
    { context: "node-tests", integration_id: 15368 },
    { context: "cla", integration_id: 6154001 },
    { context: "starter", integration_id: 15368 },
  );
  Object.assign(rule(ruleset, "pull_request"), {
    required_approving_review_count: 2,
    require_code_owner_review: true,
    dismiss_stale_reviews_on_push: true,
    require_last_push_approval: true,
    required_reviewers: [securityReviewer()],
  });
  ruleset.rules.push({ type: "merge_queue", parameters: mergeQueue() });
  return ruleset;
}

async function check(
  ruleset: Ruleset,
  skipBypassActors = false,
): Promise<string[]> {
  const { api, calls } = fakeApi({ get: { [PATH]: ruleset } });
  const problems = await checkRuleset(api, REPO, ID, skipBypassActors);
  expect(calls).toEqual([]);
  return problems;
}

describe("checkRuleset", () => {
  it("reports no difference on the restored state, whatever the other fields hold", async () => {
    const ruleset = postA1();
    ruleset.updated_at = "2027-01-01T00:00:00.000Z";
    rule(ruleset, "pull_request").dismissal_restriction = { enabled: true };
    expect(await check(ruleset)).toEqual([]);
  });

  it("reports each difference on the state before the restore", async () => {
    expect(await check(preA1())).toEqual([
      'rule_types: expected ["deletion","merge_queue","non_fast_forward","pull_request","required_linear_history","required_status_checks"], found ["deletion","non_fast_forward","pull_request","required_linear_history","required_status_checks"]',
      "required check validate: expected 15368, found missing",
      "required check node-tests: expected 15368, found missing",
      "required check cla: expected 6154001, found missing",
      "required check starter: expected 15368, found missing",
      "pull_request.required_approving_review_count: expected 2, found 1",
      "pull_request.require_code_owner_review: expected true, found false",
      "pull_request.dismiss_stale_reviews_on_push: expected true, found false",
      "pull_request.require_last_push_approval: expected true, found false",
      `pull_request.required_reviewers: expected ${EXPECTED_REVIEWERS}, found []`,
      'merge_queue.merge_method: expected "SQUASH", found missing',
      'merge_queue.grouping_strategy: expected "ALLGREEN", found missing',
      "merge_queue.max_entries_to_build: expected 1, found missing",
      "merge_queue.max_entries_to_merge: expected 1, found missing",
      "merge_queue.min_entries_to_merge: expected 1, found missing",
    ]);
  });

  it.each([
    [
      "that tests two entries at once, so the gate reads a main without the entry ahead",
      { max_entries_to_build: 2 },
      "merge_queue.max_entries_to_build: expected 1, found 2",
    ],
    [
      "that merges two entries at once",
      { max_entries_to_merge: 2 },
      "merge_queue.max_entries_to_merge: expected 1, found 2",
    ],
    [
      "that waits for a second entry",
      { min_entries_to_merge: 2 },
      "merge_queue.min_entries_to_merge: expected 1, found 2",
    ],
    [
      "that makes a merge commit",
      { merge_method: "MERGE" },
      'merge_queue.merge_method: expected "SQUASH", found "MERGE"',
    ],
    [
      "that merges an entry whose own checks failed",
      { grouping_strategy: "HEADGREEN" },
      'merge_queue.grouping_strategy: expected "ALLGREEN", found "HEADGREEN"',
    ],
  ])("reports a merge queue %s", async (_name, change, problem) => {
    const ruleset = postA1();
    Object.assign(rule(ruleset, "merge_queue"), change);
    expect(await check(ruleset)).toEqual([problem]);
  });

  it("reports a build-compat check that is still required", async () => {
    const ruleset = postA1();
    (
      rule(ruleset, "required_status_checks")
        .required_status_checks as unknown[]
    ).push({ context: "build-compat", integration_id: 15368 });
    expect(await check(ruleset)).toEqual([
      "required check build-compat: expected missing, found 15368",
    ]);
  });

  it.each([
    ["no app id", {}, "none"],
    ["another app id", { integration_id: 99 }, "99"],
  ])(
    "reports a validate check posted with %s",
    async (_name, source, found) => {
      const ruleset = postA1();
      const status = rule(ruleset, "required_status_checks");
      status.required_status_checks = (
        status.required_status_checks as { context: string }[]
      ).map((check) =>
        check.context === "validate"
          ? { context: "validate", ...source }
          : check,
      );
      expect(await check(ruleset)).toEqual([
        `required check validate: expected 15368, found ${found}`,
      ]);
    },
  );

  it("reports a flag that was turned off", async () => {
    const ruleset = postA1();
    rule(ruleset, "pull_request").require_code_owner_review = false;
    expect(await check(ruleset)).toEqual([
      "pull_request.require_code_owner_review: expected true, found false",
    ]);
  });

  it("reports a ruleset with no uipath-extensions-security reviewer", async () => {
    const ruleset = postA1();
    delete rule(ruleset, "pull_request").required_reviewers;
    expect(await check(ruleset)).toEqual([
      `pull_request.required_reviewers: expected ${EXPECTED_REVIEWERS}, found missing`,
    ]);
  });

  it.each([
    ["another team", { reviewer: { id: 1, type: "Team" } }, '"Team 1"'],
    [
      "a user with the same id",
      { reviewer: { id: 20942367, type: "User" } },
      '"User 20942367"',
    ],
    ["a wider path", { file_patterns: ["**"] }, '["**"]'],
    ["no approval", { minimum_approvals: 0 }, '"minimum_approvals":0'],
  ])("reports a security reviewer with %s", async (_name, change, found) => {
    const ruleset = postA1();
    rule(ruleset, "pull_request").required_reviewers = [
      { ...securityReviewer(), ...change },
    ];
    const problems = await check(ruleset);
    expect(problems).toHaveLength(1);
    const [field, actual] = String(problems[0]).split(", found ");
    expect(field).toMatch(/^pull_request\.required_reviewers: expected /);
    expect(actual).toContain(found);
  });

  it("reports one required approval", async () => {
    const ruleset = postA1();
    rule(ruleset, "pull_request").required_approving_review_count = 1;
    const problems = await check(ruleset);
    expect(problems).toHaveLength(1);
    expect(String(problems[0])).toMatch(
      /^pull_request\.required_approving_review_count: expected 2, found 1/,
    );
  });

  it("reports a second required reviewer next to uipath-extensions-security", async () => {
    const ruleset = postA1();
    rule(ruleset, "pull_request").required_reviewers = [
      securityReviewer(),
      { ...securityReviewer(), reviewer: { id: 1, type: "Team" } },
    ];
    expect(await check(ruleset)).toHaveLength(1);
  });

  it("accepts the security reviewer whatever the key order and extra keys", async () => {
    const ruleset = postA1();
    rule(ruleset, "pull_request").required_reviewers = [
      {
        reviewer: {
          type: "Team",
          id: 20942367,
          name: "uipath-extensions-security",
        },
        file_patterns: [...SECURITY_PATHS].reverse(),
        minimum_approvals: 1,
      },
    ];
    expect(await check(ruleset)).toEqual([]);
  });

  it("reports a bypass list that GitHub did not return as one the checker cannot verify", async () => {
    const ruleset = postA1();
    delete ruleset.bypass_actors;
    expect(await check(ruleset)).toEqual([
      "bypass_actors: cannot verify, GitHub omits the list unless the account has write access to the ruleset",
    ]);
  });

  it("skips the bypass list when the caller asks, for the scheduled read-only token", async () => {
    const omitted = postA1();
    delete omitted.bypass_actors;
    expect(await check(omitted, true)).toEqual([]);
    const actor = postA1();
    actor.bypass_actors = [
      { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" },
    ];
    expect(await check(actor, true)).toEqual([]);
    expect(await check(actor)).toHaveLength(1);
  });

  it("reports a ruleset that no longer includes refs/heads/main", async () => {
    const ruleset = postA1();
    ruleset.conditions = {
      ref_name: { include: ["refs/heads/release"], exclude: [] },
    };
    expect(await check(ruleset)).toEqual([
      'conditions.ref_name.include: expected ["refs/heads/main"], found ["refs/heads/release"]',
    ]);
  });
});

describe("checkRuleset arguments", () => {
  it.each([
    ["a repository without an owner", "uipath-extensions", ID],
    ["a ruleset id that is not a number", REPO, "main"],
  ])("rejects %s", async (_name, repository, id) => {
    await expect(checkRuleset(fakeApi({}).api, repository, id)).rejects.toThrow(
      "usage: check-ruleset.ts <owner/repo> <ruleset-id>",
    );
  });
});
