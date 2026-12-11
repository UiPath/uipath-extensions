import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { isEntryPoint, run } from "./exec.ts";
import { createApi, type GhApi, runMain, setOutputs } from "./gh-api.ts";
import { check } from "./patterns.ts";

export const LIBRARY_BRANCH = "main";
export const LIBRARY_PIN_FILE = "policy/gate-library.yaml";

const TEMPLATE_SCHEMA = 2;
const VERSION = /^\d+\.\d+\.\d+$/;

export interface LibraryPin {
  commit: string;
  version: string;
}

export function parseLibraryPin(text: string): LibraryPin {
  const data = parse(text) as Record<string, unknown> | null;
  const keys = Object.keys(data ?? {}).sort();
  if (keys.join() !== "commit,template_schema,version") {
    throw new Error(
      `${LIBRARY_PIN_FILE} must hold commit, version and template_schema only`,
    );
  }
  if (data?.template_schema !== TEMPLATE_SCHEMA) {
    throw new Error(
      `${LIBRARY_PIN_FILE} template_schema must be ${TEMPLATE_SCHEMA}`,
    );
  }
  if (typeof data.version !== "string" || !VERSION.test(data.version)) {
    throw new Error(
      `${LIBRARY_PIN_FILE} version must be a plain x.y.z version, got ${JSON.stringify(data.version)}`,
    );
  }
  return {
    commit: check("commit", data.commit, "library commit"),
    version: data.version,
  };
}

export async function assertOnMain(
  api: GhApi,
  pin: LibraryPin,
  repository: string | undefined = process.env.LIBRARY_REPOSITORY,
): Promise<void> {
  if (!repository) {
    throw new Error(
      "set LIBRARY_REPOSITORY to the owner/name of the gate library source repository",
    );
  }
  const compare = (await api.get(
    `repos/${repository}/compare/${pin.commit}...${LIBRARY_BRANCH}`,
  )) as { status?: string };
  if (compare.status !== "ahead" && compare.status !== "identical") {
    throw new Error(
      `library commit ${pin.commit} is not an ancestor of ${repository} ${LIBRARY_BRANCH}`,
    );
  }
}

if (isEntryPoint(import.meta.url)) {
  runMain(async () => {
    const pin = parseLibraryPin(await readFile(LIBRARY_PIN_FILE, "utf8"));
    await assertOnMain(createApi(run), pin);
    setOutputs({ commit: pin.commit });
  });
}
