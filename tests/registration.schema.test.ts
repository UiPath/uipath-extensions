import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { validateRegistration } from "../scripts/validate-registration.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixtures = join(root, "tests/fixtures/registration");

const read = (path: string) => readFileSync(path, "utf8");
const names = (dir: string) => readdirSync(join(fixtures, dir)).sort();

const rejected: Record<string, string> = {
  "bad-id-regex.yaml": "/id must match pattern",
  "bad-security-contact.yaml": '/security_contact must match format "email"',
  "bad-version.yaml": "/approved/0/version must be string",
  "bad-version-quoted.yaml": "/approved/0/version must match pattern",
  "blocked-without-reason.yaml": "/approved/0/status_reason must be string",
  "deprecated-false.yaml": "/deprecated must be null",
  "deprecated-object.yaml": "/deprecated must be null",
  "duplicate-key.yaml": "not valid YAML: Map keys must be unique",
  "duplicate-version.yaml": "duplicate approved version 1.2.0",
  "kind-unknown.yaml": "/kind must be equal to one of the allowed values",
  "missing-repo.yaml": "must have required property 'repo'",
  "missing-security-contact.yaml":
    "must have required property 'security_contact'",
  "missing-tier.yaml": "must have required property 'tier'",
  "not-yaml.yaml": "not valid YAML: Flow sequence in block collection",
  "null-sha256.yaml": "/approved/0/sha256 must be string",
  "package-not-matching-id.yaml":
    "package must be uipath-extensions.acme.data-cleanup for id acme/data-cleanup",
  "owner-id-string.yaml": "/owner_id must be integer",
  "package-too-long.yaml": "/package must NOT have more than 100 characters",
  "package-without-prefix.yaml": "/package must match pattern",
  "repo-id-fraction.yaml": "/repo_id must be integer",
  "repo-id-zero.yaml": "/repo_id must be >= 1",
  "review-not-a-pull-request.yaml": "/approved/0/review must match pattern",
  "repo-too-long.yaml": "/repo must NOT have more than 140 characters",
  "security-contact-too-long.yaml":
    "/security_contact must NOT have more than 254 characters",
  "status-reason-control-character.yaml":
    "/approved/0/status_reason must match pattern",
  "status-reason-c1-control.yaml":
    "/approved/0/status_reason must match pattern",
  "status-reason-two-lines.yaml":
    "/approved/0/status_reason must match pattern",
  "status-reason-line-separator.yaml":
    "/approved/0/status_reason must match pattern",
  "status-reason-bidi-override.yaml":
    "/approved/0/status_reason must match pattern",
  "status-reason-too-long.yaml":
    "/approved/0/status_reason must NOT have more than 500 characters",
  "short-sha256.yaml": "/approved/0/sha256 must match pattern",
  "short-surface-hash.yaml": "/approved/0/surface_hash must match pattern",
  "status-date-not-a-date.yaml":
    '/approved/0/status_date must match format "date"',
  "status-outside-enum.yaml":
    "/approved/0/status must be equal to one of the allowed values",
  "tier-outside-enum.yaml": "/tier must be equal to one of the allowed values",
  "unknown-field.yaml": "must NOT have additional properties",
  "version-empty-build-identifier.yaml":
    "/approved/0/version must match pattern",
  "version-empty-build.yaml": "/approved/0/version must match pattern",
  "version-empty-prerelease-identifier.yaml":
    "/approved/0/version must match pattern",
  "version-empty-prerelease.yaml": "/approved/0/version must match pattern",
  "version-leading-zero-prerelease.yaml":
    "/approved/0/version must match pattern",
  "version-out-of-range.yaml": 'version "9007199254740993.0.0" is out of range',
  "yanked-without-reason.yaml": "/approved/0/status_reason must be string",
};

describe("registration file", () => {
  it.each(names("valid"))("accepts valid/%s", (name) => {
    expect(validateRegistration(read(join(fixtures, "valid", name)))).toEqual(
      [],
    );
  });

  it("has a rejection expectation for every rejected fixture", () => {
    expect(Object.keys(rejected).sort()).toEqual(names("rejected"));
  });

  it.each(Object.entries(rejected))("rejects rejected/%s", (name, expected) => {
    const problems = validateRegistration(
      read(join(fixtures, "rejected", name)),
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((problem) => problem.includes(expected))).toBe(true);
  });
});

const folderRejected: Record<string, string> = {
  "bad-review.yaml": "/approved/0/review must match pattern",
  "bad-sha256.yaml": "/approved/0/sha256 must match pattern",
  "deprecated-object.yaml": "/deprecated must be null",
  "duplicate-version.yaml": "duplicate approved version 0.1.0",
  "maintainer-duplicate-id.yaml": "duplicate maintainer id 1001",
  "maintainer-duplicate-login.yaml": "duplicate maintainer login alice",
  "maintainer-login-too-long.yaml":
    "/maintainers/0/login must NOT have more than 39 characters",
  "maintainer-login-uppercase.yaml": "/maintainers/0/login must match pattern",
  "maintainer-missing-id.yaml":
    "/maintainers/0 must have required property 'id'",
  "maintainers-empty.yaml": "/maintainers must NOT have fewer than 1 items",
  "maintainers-over-limit.yaml":
    "/maintainers must NOT have more than 20 items",
  "malformed-repo.yaml": "/repo must match pattern",
  "missing-status-date.yaml":
    "/approved/0 must have required property 'status_date'",
  "package-not-matching-id.yaml":
    "package must be uipath-extensions.acme.data-cleanup for id acme/data-cleanup",
  "tier-outside-enum.yaml": "/tier must be equal to one of the allowed values",
  "tier-uipath-outside-uipath.yaml":
    "tier must be community for id acme/data-cleanup, because only nodes/uipath/ holds tier uipath",
  "unknown-field.yaml": "must NOT have additional properties",
  "yanked-without-reason.yaml": "/approved/0/status_reason must be string",
};

describe("registration file in the source folder layout", () => {
  it.each(names("folder-valid"))("accepts folder-valid/%s", (name) => {
    expect(
      validateRegistration(
        read(join(fixtures, "folder-valid", name)),
        "folder",
      ),
    ).toEqual([]);
  });

  it("has a rejection expectation for every folder-rejected fixture", () => {
    expect(Object.keys(folderRejected).sort()).toEqual(
      names("folder-rejected"),
    );
  });

  it.each(Object.entries(folderRejected))(
    "rejects folder-rejected/%s",
    (name, expected) => {
      const problems = validateRegistration(
        read(join(fixtures, "folder-rejected", name)),
        "folder",
      );
      expect(problems.some((problem) => problem.includes(expected))).toBe(true);
    },
  );

  it.each(["first-version.yaml", "listed-then-yanked.yaml"])(
    "the flat layout still rejects folder-valid/%s",
    (name) => {
      const problems = validateRegistration(
        read(join(fixtures, "folder-valid", name)),
      );
      expect(problems.join("\n")).toMatch(/required property 'repo'/);
    },
  );

  it("the flat layout is the default", () => {
    const text = read(join(fixtures, "folder-valid", "empty-approved.yaml"));
    expect(validateRegistration(text)).toEqual(
      validateRegistration(text, "flat"),
    );
    expect(validateRegistration(text, "folder")).toEqual([]);
  });
});

describe("seed lists", () => {
  it("policy/reserved-names.yaml reserves uipath and its product names", () => {
    expect(parse(read(join(root, "policy/reserved-names.yaml")))).toEqual(
      expect.arrayContaining([
        "uipath",
        "maestro",
        "orchestrator",
        "autopilot",
      ]),
    );
  });
});
