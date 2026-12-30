import { readFileSync } from "node:fs";

export type Rule = { type: string; parameters?: Record<string, unknown> };
export type Ruleset = Record<string, unknown> & { rules: Rule[] };

export const SECURITY_PATHS = [
  "nodes/**",
  "scripts/**",
  ".github/**",
  "policy/**",
  "schemas/**",
  "package.json",
  "package-lock.json",
];

export const securityReviewer = () => ({
  minimum_approvals: 1,
  file_patterns: SECURITY_PATHS,
  reviewer: { id: 20942367, type: "Team" },
});

export const mergeQueue = () => ({
  check_response_timeout_minutes: 60,
  grouping_strategy: "ALLGREEN",
  max_entries_to_build: 1,
  max_entries_to_merge: 1,
  merge_method: "SQUASH",
  min_entries_to_merge: 1,
  min_entries_to_merge_wait_minutes: 5,
});

export const preA1 = (): Ruleset =>
  JSON.parse(
    readFileSync(
      new URL("./fixtures/ruleset/pre-a1.json", import.meta.url),
      "utf8",
    ),
  );

export const rule = (
  ruleset: Ruleset,
  type: string,
): Record<string, unknown> => {
  const found = ruleset.rules.find((candidate) => candidate.type === type);
  if (!found?.parameters) throw new Error(`fixture has no ${type} rule`);
  return found.parameters;
};

export function postA1(): Ruleset {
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

export const WORKFLOWS = "UiPath/uipath-extensions-workflows";
export const WORKFLOWS_ID = "26785374";

export const workflowsRuleset = (): Ruleset => ({
  target: "branch",
  enforcement: "active",
  bypass_actors: [],
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "required_linear_history" },
    {
      type: "pull_request",
      parameters: {
        required_approving_review_count: 2,
        required_review_thread_resolution: true,
        allowed_merge_methods: ["squash", "rebase"],
        require_code_owner_review: true,
        dismiss_stale_reviews_on_push: false,
        require_last_push_approval: true,
        required_reviewers: [],
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: true,
        do_not_enforce_on_create: false,
        required_status_checks: [
          { context: "build-compat", integration_id: 15368 },
          { context: "lint", integration_id: 15368 },
        ],
      },
    },
  ],
});
