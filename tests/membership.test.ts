import { describe, expect, it } from "vitest";
import type { GhApi } from "../scripts/gh-api.ts";
import { authorIsMember, isOrgMember } from "../scripts/membership.ts";
import { fakeApi, REPO } from "./fake-api.ts";

const AUTHOR = { login: "octo-dev", id: 4242 };
const MEMBERSHIP = "orgs/UiPath/memberships/octo-dev";

const members = (membership?: unknown) =>
  fakeApi({ get: membership === undefined ? {} : { [MEMBERSHIP]: membership } })
    .api;

const failing = (message: string): GhApi => ({
  ...fakeApi({}).api,
  get: async (path) => {
    throw new Error(`gh api ${path} failed: ${message}`);
  },
});

describe("isOrgMember", () => {
  it("accepts an active member with the same user id", async () => {
    const api = members({ state: "active", user: { id: AUTHOR.id } });

    expect(await isOrgMember(api, "UiPath", AUTHOR)).toBe(true);
  });

  it.each([
    ["a pending invitation", { state: "pending", user: { id: AUTHOR.id } }],
    [
      "a member whose login another user took over",
      { state: "active", user: { id: 77 } },
    ],
    ["an answer with no state", { user: { id: AUTHOR.id } }],
  ])("refuses %s", async (_name, membership) => {
    expect(await isOrgMember(members(membership), "UiPath", AUTHOR)).toBe(
      false,
    );
  });

  it("refuses a user that is not a member", async () => {
    const { api } = fakeApi({ strict: true, absent: [MEMBERSHIP] });

    expect(await isOrgMember(api, "UiPath", AUTHOR)).toBe(false);
  });

  it("refuses a bot without asking", async () => {
    const bot = { login: "dependabot[bot]", id: 49699333 };

    expect(await isOrgMember(failing("HTTP 500"), "UiPath", bot)).toBe(false);
  });

  it("stops when the organization does not answer, so no author is let through by an error", async () => {
    await expect(
      isOrgMember(
        failing("Resource not accessible by integration (HTTP 403)"),
        "UiPath",
        AUTHOR,
      ),
    ).rejects.toThrow("HTTP 403");
  });

  it("refuses a login that is not a GitHub login before it builds a path", async () => {
    await expect(
      isOrgMember(members(), "UiPath", { login: "../octo", id: 1 }),
    ).rejects.toThrow('invalid login "../octo"');
  });
});

describe("authorIsMember", () => {
  it("asks the organization that owns the repository about the author of the pull request", async () => {
    const pulls = fakeApi({
      get: { [`repos/${REPO}/pulls/7`]: { user: AUTHOR } },
    }).api;
    const api = members({ state: "active", user: { id: AUTHOR.id } });

    expect(await authorIsMember(pulls, api, REPO, 7)).toBe(true);
  });
});
