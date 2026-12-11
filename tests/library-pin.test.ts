import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertOnMain,
  LIBRARY_PIN_FILE,
  parseLibraryPin,
} from "../scripts/library-pin.ts";
import { fakeApi } from "./fake-api.ts";

const COMMIT = "3ae155fcc20f7083ad496591e9a1fe73da9cdd47";
const REPOSITORY = "acme/example";
const pin = {
  commit: COMMIT,
  version: "0.1.37",
};
const SCHEMA = "version: 0.1.37\ntemplate_schema: 2";
const ONLY = "must hold commit, version and template_schema only";

describe("parseLibraryPin", () => {
  it("reads the committed pin", () => {
    expect(parseLibraryPin(readFileSync(LIBRARY_PIN_FILE, "utf8"))).toEqual(
      pin,
    );
  });

  it.each([
    [
      "a branch name",
      `commit: main\n${SCHEMA}`,
      'invalid library commit "main"',
    ],
    [
      "a short sha",
      `commit: ec6bb68\n${SCHEMA}`,
      'invalid library commit "ec6bb68"',
    ],
    [
      "an upper case sha",
      `commit: ${COMMIT.toUpperCase()}\n${SCHEMA}`,
      `invalid library commit "${COMMIT.toUpperCase()}"`,
    ],
    ["a missing commit", `${SCHEMA}`, ONLY],
    [
      "a repository key",
      `repository: ${REPOSITORY}
commit: ${COMMIT}
${SCHEMA}`,
      ONLY,
    ],
    ["an extra key", `commit: ${COMMIT}\n${SCHEMA}\nbranch: dev`, ONLY],
    ["a missing version", `commit: ${COMMIT}\ntemplate_schema: 2`, ONLY],
    [
      "a version with a prerelease suffix",
      `commit: ${COMMIT}\nversion: 0.1.37-rc.1\ntemplate_schema: 2`,
      'version must be a plain x.y.z version, got "0.1.37-rc.1"',
    ],
    [
      "a version with two parts",
      `commit: ${COMMIT}\nversion: "0.1"\ntemplate_schema: 2`,
      'version must be a plain x.y.z version, got "0.1"',
    ],
    [
      "a version that YAML reads as a number",
      `commit: ${COMMIT}\nversion: 1.5\ntemplate_schema: 2`,
      "version must be a plain x.y.z version, got 1.5",
    ],
    ["a missing template_schema", `commit: ${COMMIT}\nversion: 0.1.37`, ONLY],
    [
      "template_schema 1",
      `commit: ${COMMIT}\nversion: 0.1.37\ntemplate_schema: 1`,
      "template_schema must be 2",
    ],
    [
      "template_schema as text",
      `commit: ${COMMIT}\nversion: 0.1.37\ntemplate_schema: "2"`,
      "template_schema must be 2",
    ],
    ["an empty file", "", ONLY],
  ])("rejects %s", (_name, text, reason) => {
    expect(() => parseLibraryPin(text)).toThrow(reason);
  });
});

describe("assertOnMain", () => {
  afterEach(() => vi.unstubAllEnvs());

  const path = `repos/${REPOSITORY}/compare/${COMMIT}...main`;

  it.each(["ahead", "identical"])(
    "accepts a commit that main is %s of",
    async (status) => {
      const { api } = fakeApi({ get: { [path]: { status } } });
      await expect(assertOnMain(api, pin, REPOSITORY)).resolves.toBeUndefined();
    },
  );

  it.each(["behind", "diverged", undefined])(
    "rejects status %s",
    async (status) => {
      const { api } = fakeApi({ get: { [path]: { status } } });
      await expect(assertOnMain(api, pin, REPOSITORY)).rejects.toThrow(
        "not an ancestor",
      );
    },
  );

  it("reads the repository from LIBRARY_REPOSITORY", async () => {
    vi.stubEnv("LIBRARY_REPOSITORY", REPOSITORY);
    const { api } = fakeApi({ get: { [path]: { status: "ahead" } } });
    await expect(assertOnMain(api, pin)).resolves.toBeUndefined();
  });

  it.each([undefined, ""])(
    "fails when LIBRARY_REPOSITORY is %j",
    async (value) => {
      vi.stubEnv("LIBRARY_REPOSITORY", value);
      const { api } = fakeApi({});
      await expect(assertOnMain(api, pin)).rejects.toThrow(
        "set LIBRARY_REPOSITORY",
      );
    },
  );

  it("rejects a commit the library does not have", async () => {
    const { api } = fakeApi({});
    await expect(assertOnMain(api, pin, REPOSITORY)).rejects.toThrow("404");
  });
});
