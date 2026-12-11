import { run as defaultRun, isEntryPoint, withToken } from "./exec.ts";
import {
  createApi,
  type GhApi,
  isNotFound,
  requireEnv,
  runMain,
  setOutputs,
} from "./gh-api.ts";
import { check } from "./patterns.ts";

interface User {
  login: string;
  id: number;
}

interface Membership {
  state?: string;
  user?: { id?: number };
}

// UiPath already owns what an employee writes for the job, so the cla check
// does not ask a member of the organization to accept the agreement. A pending
// invitation does not count, and the user id must match, so a login that
// someone else took over does not either.
export async function isOrgMember(
  api: GhApi,
  org: string,
  user: User,
): Promise<boolean> {
  if (user.login.endsWith("[bot]")) return false;
  let membership: Membership;
  try {
    membership = (await api.get(
      `orgs/${org}/memberships/${check("login", user.login)}`,
    )) as Membership;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
  return membership.state === "active" && membership.user?.id === user.id;
}

export async function authorIsMember(
  pulls: GhApi,
  members: GhApi,
  repo: string,
  pr: number,
): Promise<boolean> {
  const pull = (await pulls.get(`repos/${repo}/pulls/${pr}`)) as {
    user: User;
  };
  const [org = ""] = repo.split("/");
  return isOrgMember(members, org, pull.user);
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const repo = check("repo", requireEnv("REPO"));
    const pr = Number(check("number", requireEnv("PR")));
    const token = requireEnv("MEMBERS_TOKEN");
    const member = await authorIsMember(
      createApi(defaultRun),
      createApi(withToken(defaultRun, () => token)),
      repo,
      pr,
    );
    setOutputs({ member: String(member) });
  });
}
