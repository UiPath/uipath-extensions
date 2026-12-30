import { isEntryPoint, run } from "./exec.ts";
import { createApi, type GhApi, runMain } from "./gh-api.ts";

type Facts = Record<string, unknown>;

const CHECK = "required check ";
const PULL_REQUEST = "pull_request.";
const MERGE_QUEUE = "merge_queue.";
const GITHUB_ACTIONS = 15368;
const CLA_APP = 6154001;
const SECURITY_ENG = 20942367;
const SECURITY_PATHS = [
  ".github/**",
  "nodes/**",
  "package-lock.json",
  "package.json",
  "policy/**",
  "schemas/**",
  "scripts/**",
];

const EXTENSIONS: Facts = {
  target: "branch",
  enforcement: "active",
  bypass_actors: [],
  "conditions.ref_name.include": ["refs/heads/main"],
  "conditions.ref_name.exclude": [],
  rule_types: [
    "deletion",
    "merge_queue",
    "non_fast_forward",
    "pull_request",
    "required_linear_history",
    "required_status_checks",
  ],
  [`${CHECK}verify`]: GITHUB_ACTIONS,
  [`${CHECK}validate`]: GITHUB_ACTIONS,
  [`${CHECK}node-tests`]: GITHUB_ACTIONS,
  [`${CHECK}cla`]: CLA_APP,
  [`${CHECK}starter`]: GITHUB_ACTIONS,
  strict_required_status_checks_policy: true,
  do_not_enforce_on_create: true,
  [`${PULL_REQUEST}required_approving_review_count`]: 2,
  [`${PULL_REQUEST}required_review_thread_resolution`]: true,
  [`${PULL_REQUEST}allowed_merge_methods`]: ["squash", "rebase"],
  [`${PULL_REQUEST}require_code_owner_review`]: true,
  [`${PULL_REQUEST}dismiss_stale_reviews_on_push`]: true,
  [`${PULL_REQUEST}require_last_push_approval`]: true,
  [`${PULL_REQUEST}required_reviewers`]: [
    {
      reviewer: `Team ${SECURITY_ENG}`,
      minimum_approvals: 1,
      file_patterns: SECURITY_PATHS,
    },
  ],
  [`${MERGE_QUEUE}merge_method`]: "SQUASH",
  [`${MERGE_QUEUE}grouping_strategy`]: "ALLGREEN",
  [`${MERGE_QUEUE}max_entries_to_build`]: 1,
  [`${MERGE_QUEUE}max_entries_to_merge`]: 1,
  [`${MERGE_QUEUE}min_entries_to_merge`]: 1,
};

const WORKFLOWS: Facts = {
  target: "branch",
  enforcement: "active",
  bypass_actors: [],
  "conditions.ref_name.include": ["~DEFAULT_BRANCH"],
  "conditions.ref_name.exclude": [],
  rule_types: [
    "deletion",
    "non_fast_forward",
    "required_linear_history",
    "pull_request",
    "required_status_checks",
  ],
  [`${CHECK}build-compat`]: GITHUB_ACTIONS,
  [`${CHECK}lint`]: GITHUB_ACTIONS,
  strict_required_status_checks_policy: true,
  do_not_enforce_on_create: false,
  [`${PULL_REQUEST}required_approving_review_count`]: 2,
  [`${PULL_REQUEST}required_review_thread_resolution`]: true,
  [`${PULL_REQUEST}allowed_merge_methods`]: ["squash", "rebase"],
  [`${PULL_REQUEST}require_code_owner_review`]: true,
  [`${PULL_REQUEST}dismiss_stale_reviews_on_push`]: false,
  [`${PULL_REQUEST}require_last_push_approval`]: true,
  [`${PULL_REQUEST}required_reviewers`]: [],
};

export const EXPECTED_BY_REPO: Record<string, Facts> = {
  "UiPath/uipath-extensions": EXTENSIONS,
  "UiPath/uipath-extensions-workflows": WORKFLOWS,
};

const fieldsOf = (expected: Facts, prefix: string): string[] =>
  Object.keys(expected)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const reviewers = (value: unknown): unknown =>
  Array.isArray(value)
    ? value
        .map(record)
        .map((entry) => {
          const reviewer = record(entry.reviewer);
          return {
            reviewer: `${String(reviewer.type)} ${String(reviewer.id)}`,
            minimum_approvals: entry.minimum_approvals,
            file_patterns: normalize(entry.file_patterns),
          };
        })
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    : value;

function observe(ruleset: unknown, expected: Facts): Facts {
  const body = record(ruleset);
  const refName = record(record(body.conditions).ref_name);
  const rules = list(body.rules).map(record);
  const parameters = (type: string) =>
    record(rules.find((rule) => rule.type === type)?.parameters);
  const status = parameters("required_status_checks");
  const pullRequest = parameters("pull_request");
  const mergeQueue = parameters("merge_queue");
  const checks = list(status.required_status_checks).map(record);
  return {
    target: body.target,
    enforcement: body.enforcement,
    bypass_actors: body.bypass_actors,
    "conditions.ref_name.include": refName.include,
    "conditions.ref_name.exclude": refName.exclude,
    rule_types: rules.map((rule) => rule.type),
    ...Object.fromEntries(
      checks.map((check) => [
        `${CHECK}${String(check.context)}`,
        check.integration_id ?? null,
      ]),
    ),
    strict_required_status_checks_policy:
      status.strict_required_status_checks_policy,
    do_not_enforce_on_create: status.do_not_enforce_on_create,
    ...Object.fromEntries(
      fieldsOf(expected, PULL_REQUEST).map((field) => [
        `${PULL_REQUEST}${field}`,
        field === "required_reviewers"
          ? reviewers(pullRequest[field])
          : pullRequest[field],
      ]),
    ),
    ...Object.fromEntries(
      fieldsOf(expected, MERGE_QUEUE).map((field) => [
        `${MERGE_QUEUE}${field}`,
        mergeQueue[field],
      ]),
    ),
  };
}

const normalize = (value: unknown): unknown =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? [...value].sort()
    : value;

export function show(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "none";
  return JSON.stringify(value);
}

function differences(
  ruleset: unknown,
  expectedFacts: Facts,
  skipBypassActors: boolean,
): string[] {
  const live = observe(ruleset, expectedFacts);
  const fields = [
    ...new Set([...Object.keys(expectedFacts), ...Object.keys(live)]),
  ].filter((field) => !(skipBypassActors && field === "bypass_actors"));
  return fields.flatMap((field) => {
    const expected = normalize(expectedFacts[field]);
    const found = normalize(live[field]);
    if (field === "bypass_actors" && found === undefined) {
      return [
        "bypass_actors: cannot verify, GitHub omits the list unless the account has write access to the ruleset",
      ];
    }
    return JSON.stringify(expected) === JSON.stringify(found)
      ? []
      : [`${field}: expected ${show(expected)}, found ${show(found)}`];
  });
}

export async function checkRuleset(
  api: GhApi,
  repository: string,
  rulesetId: string,
  skipBypassActors = false,
): Promise<string[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^\d+$/.test(rulesetId)) {
    throw new Error(
      "usage: check-ruleset.ts <owner/repo> <ruleset-id> [--skip-bypass-actors]",
    );
  }
  const expected = Object.entries(EXPECTED_BY_REPO).find(
    ([key]) => key.toLowerCase() === repository.toLowerCase(),
  )?.[1];
  if (!expected) throw new Error(`no expected ruleset for ${repository}`);
  return differences(
    await api.get(`repos/${repository}/rulesets/${rulesetId}`),
    expected,
    skipBypassActors,
  );
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const [repository = "", rulesetId = "", ...flags] = process.argv.slice(2);
    if (flags.some((flag) => flag !== "--skip-bypass-actors")) {
      throw new Error(
        "usage: check-ruleset.ts <owner/repo> <ruleset-id> [--skip-bypass-actors]",
      );
    }
    const problems = await checkRuleset(
      createApi(run),
      repository,
      rulesetId,
      flags.length > 0,
    );
    if (problems.length > 0) throw new Error(problems.join("\n"));
    console.log("ruleset matches the expected state");
  });
}
