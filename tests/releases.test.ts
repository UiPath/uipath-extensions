import { describe, expect, it } from "vitest";
import type { ExecResult, Run } from "../scripts/exec.ts";
import {
  createReleaseStore,
  immutableBlocker,
  immutableReleasesEnabled,
} from "../scripts/releases.ts";
import { fakeApi, REPO } from "./fake-api.ts";
import { fakeStore, release } from "./helpers/fake-store.ts";

const TARGET = "e".repeat(40);
const ok: ExecResult = { code: 0, stdout: "", stderr: "" };
const apiRelease = (patch: Record<string, unknown> = {}) => ({
  id: 7,
  tag_name: "index-prod-5",
  draft: false,
  immutable: true,
  published_at: "2026-12-10T00:00:00Z",
  body: "content-sha256: x",
  assets: [
    { name: "a.json", digest: `sha256:${"a".repeat(64)}` },
    { name: "b", digest: null },
  ],
  ...patch,
});

function setup(
  options: {
    runs?: ExecResult | ((args: string[]) => ExecResult);
    routes?: Parameters<typeof fakeApi>[0];
  } = {},
) {
  const calls: string[][] = [];
  const run: Run = async (command, args) => {
    calls.push([command, ...args]);
    const { runs = ok } = options;
    return typeof runs === "function" ? runs(args) : runs;
  };
  const { api, calls: apiCalls } = fakeApi(options.routes ?? {});
  return {
    store: createReleaseStore({ api, run, repo: REPO }),
    calls,
    apiCalls,
  };
}

describe("createReleaseStore", () => {
  it("maps releases and strips the digest prefix", async () => {
    const { store } = setup({
      routes: {
        getAll: {
          [`repos/${REPO}/releases?per_page=100`]: [
            apiRelease(),
            apiRelease({
              id: 8,
              draft: true,
              immutable: undefined,
              published_at: null,
              body: null,
            }),
          ],
        },
      },
    });
    expect(await store.list()).toEqual([
      {
        id: 7,
        tag: "index-prod-5",
        draft: false,
        immutable: true,
        publishedAt: "2026-12-10T00:00:00Z",
        body: "content-sha256: x",
        assets: [
          { name: "a.json", sha256: "a".repeat(64) },
          { name: "b", sha256: "" },
        ],
      },
      expect.objectContaining({
        id: 8,
        draft: true,
        immutable: false,
        publishedAt: null,
        body: "",
      }),
    ]);
  });

  it("lists tags by prefix through matching-refs", async () => {
    const { store } = setup({
      routes: {
        getAll: {
          [`repos/${REPO}/git/matching-refs/tags/index-prod-`]: [
            { ref: "refs/tags/index-prod-1" },
            { ref: "refs/tags/index-prod-22" },
          ],
        },
      },
    });
    expect(await store.tags("index-prod-")).toEqual([
      "index-prod-1",
      "index-prod-22",
    ]);
  });

  it.each(["-x", "a b", "a\nb"])(
    "refuses the tag prefix %j",
    async (prefix) => {
      const { store } = setup();
      await expect(store.tags(prefix)).rejects.toThrow("invalid prefix");
    },
  );

  describe("createDraft", () => {
    const request = {
      tag: "acme__tool__1.0.0",
      target: TARGET,
      title: "acme__tool__1.0.0",
      body: "sha256: x\n",
      files: ["/stage/a.nupkg", "/stage/a.nupkg.sigstore.jsonl"],
    };
    const createPath = `repos/${REPO}/releases`;
    const draftRoutes = (draft = apiRelease({ id: 9, draft: true })) => ({
      send: { [`POST ${createPath}`]: draft },
    });
    const uploaded = (args: string[]): ExecResult => {
      const name = decodeURIComponent(args.at(-1)?.split("name=")[1] ?? "");
      return {
        code: 0,
        stdout: JSON.stringify({ name, digest: `sha256:${"f".repeat(64)}` }),
        stderr: "",
      };
    };
    const uploadUrl = (id: number, name: string) =>
      `https://uploads.github.com/repos/${REPO}/releases/${id}/assets?name=${name}`;

    it("creates the draft through the REST call and uploads to the returned id", async () => {
      const { store, calls, apiCalls } = setup({
        runs: uploaded,
        routes: draftRoutes(),
      });
      const created = await store.createDraft(request);
      expect(apiCalls).toEqual([
        {
          method: "POST",
          path: createPath,
          body: {
            tag_name: request.tag,
            target_commitish: TARGET,
            name: request.title,
            body: request.body,
            draft: true,
          },
        },
      ]);
      expect(calls).toEqual(
        request.files.map((file) => [
          "gh",
          "api",
          "-X",
          "POST",
          "-H",
          "Content-Type: application/octet-stream",
          "--input",
          file,
          uploadUrl(9, file.split("/").at(-1) as string),
        ]),
      );
      expect(created).toMatchObject({
        id: 9,
        tag: "index-prod-5",
        draft: true,
      });
      expect(created.assets).toEqual([
        { name: "a.nupkg", sha256: "f".repeat(64) },
        { name: "a.nupkg.sigstore.jsonl", sha256: "f".repeat(64) },
      ]);
    });

    it.each([
      ["none", 0],
      ["two other", 2],
    ])(
      "does not need the release list to show the new draft (%s listed)",
      async (_label, count) => {
        const listed = Array.from({ length: count }, (_, i) =>
          apiRelease({ id: i + 1, draft: true, tag_name: request.tag }),
        );
        const { store } = setup({
          runs: uploaded,
          routes: {
            ...draftRoutes(),
            getAll: { [`${createPath}?per_page=100`]: listed },
          },
        });
        expect((await store.createDraft(request)).id).toBe(9);
      },
    );

    it("encodes an asset name in the upload url", async () => {
      const { store, calls } = setup({ runs: uploaded, routes: draftRoutes() });
      await store.createDraft({ ...request, files: ["/stage/a+b#c.json"] });
      expect(calls[0]?.at(-1)).toBe(uploadUrl(9, "a%2Bb%23c.json"));
    });

    it("creates an empty draft when there is nothing to upload", async () => {
      const { store, calls } = setup({ routes: draftRoutes() });
      expect(
        (await store.createDraft({ ...request, files: [] })).assets,
      ).toEqual([]);
      expect(calls).toEqual([]);
    });

    it("fails without an upload when the REST create fails", async () => {
      const { store, calls } = setup({
        routes: { failSend: [`POST ${createPath}`] },
      });
      await expect(store.createDraft(request)).rejects.toThrow("HTTP 500");
      expect(calls).toEqual([]);
    });

    it("removes the draft by its id when an upload fails", async () => {
      const { store, apiCalls } = setup({
        runs: { code: 1, stdout: "", stderr: "x\nboom" },
        routes: draftRoutes(),
      });
      await expect(store.createDraft(request)).rejects.toThrow(
        `cannot create the draft ${request.tag}, the draft was removed: cannot upload a.nupkg: boom`,
      );
      expect(apiCalls.map(({ method, path }) => `${method} ${path}`)).toEqual([
        `POST ${createPath}`,
        `DELETE ${createPath}/9`,
      ]);
    });

    it("names the draft when it cannot be removed after a failed upload", async () => {
      const { store } = setup({
        runs: { code: 1, stdout: "", stderr: "boom" },
        routes: {
          ...draftRoutes(),
          failSend: [`DELETE ${createPath}/9`],
        },
      });
      await expect(store.createDraft(request)).rejects.toThrow(
        "the draft 9 could not be removed",
      );
    });

    it("refuses a tag that gh would read as an option", async () => {
      const { store, calls, apiCalls } = setup();
      await expect(
        store.createDraft({ ...request, tag: "--web" }),
      ).rejects.toThrow("invalid tag");
      expect(calls).toEqual([]);
      expect(apiCalls).toEqual([]);
    });
  });

  it("publishes by clearing the draft flag", async () => {
    const { store, apiCalls } = setup({
      routes: {
        send: { [`PATCH repos/${REPO}/releases/9`]: apiRelease({ id: 9 }) },
      },
    });
    expect((await store.publish(9)).draft).toBe(false);
    expect(apiCalls).toEqual([
      {
        method: "PATCH",
        path: `repos/${REPO}/releases/9`,
        body: { draft: false },
      },
    ]);
  });

  it("deletes a release with DELETE", async () => {
    const { store, apiCalls } = setup();
    await store.remove(9);
    expect(apiCalls).toEqual([
      { method: "DELETE", path: `repos/${REPO}/releases/9`, body: undefined },
    ]);
  });

  it("deletes a tag ref with DELETE", async () => {
    const { store, apiCalls } = setup();
    await store.removeTag("acme__tool__1.0.0");
    expect(apiCalls).toEqual([
      {
        method: "DELETE",
        path: `repos/${REPO}/git/refs/tags/acme__tool__1.0.0`,
        body: undefined,
      },
    ]);
  });

  it("refuses a tag that would read as an option when it deletes a ref", async () => {
    const { store, apiCalls } = setup();
    await expect(store.removeTag("--web")).rejects.toThrow("invalid tag");
    expect(apiCalls).toEqual([]);
  });

  it("downloads one asset to stdout", async () => {
    const { store, calls } = setup({ runs: { ...ok, stdout: "{}" } });
    expect(await store.download("index-prod-5", "control.json")).toBe("{}");
    expect(calls).toEqual([
      [
        "gh",
        "release",
        "download",
        "index-prod-5",
        "--repo",
        REPO,
        "--pattern",
        "control.json",
        "--output",
        "-",
      ],
    ]);
  });

  it("fails when the download fails", async () => {
    const { store } = setup({ runs: { code: 1, stdout: "", stderr: "" } });
    await expect(store.download("t", "a")).rejects.toThrow(
      "cannot download a of t",
    );
  });
});

describe("immutableReleasesEnabled", () => {
  const route = (value: unknown) => ({
    get: { [`repos/${REPO}/immutable-releases`]: value },
  });

  it.each([
    [{ enabled: true }, true],
    [{ enabled: false }, false],
    [{}, false],
  ])("reads %j as %s", async (flag, expected) => {
    expect(await immutableReleasesEnabled(fakeApi(route(flag)).api, REPO)).toBe(
      expected,
    );
  });

  it("answers undefined when the endpoint is hidden with a 404", async () => {
    expect(
      await immutableReleasesEnabled(fakeApi({}).api, REPO),
    ).toBeUndefined();
  });

  it("answers undefined when the token has no permission for the endpoint", async () => {
    const api = fakeApi({}).api;
    api.get = async () => {
      throw new Error(
        "gh api x failed: gh: Resource not accessible by integration (HTTP 403)",
      );
    };
    expect(await immutableReleasesEnabled(api, REPO)).toBeUndefined();
  });

  it.each([
    "gh api x failed: HTTP 500",
    "gh api x failed: gh: API rate limit exceeded (HTTP 403)",
  ])("rethrows other errors, such as %s", async (message) => {
    const api = fakeApi({}).api;
    api.get = async () => {
      throw new Error(message);
    };
    await expect(immutableReleasesEnabled(api, REPO)).rejects.toThrow(message);
  });
});

describe("immutableBlocker", () => {
  const blocker = (
    flag: unknown,
    releases: Parameters<typeof fakeStore>[0] = [],
  ) =>
    immutableBlocker({
      api: fakeApi(
        flag === undefined
          ? {}
          : { get: { [`repos/${REPO}/immutable-releases`]: flag } },
      ).api,
      store: fakeStore(releases).store,
      repo: REPO,
    });

  it("lets a repo with the setting on through", async () => {
    expect(await blocker({ enabled: true })).toBeUndefined();
  });

  it("blocks a repo with the setting off, whatever its releases say", async () => {
    expect(await blocker({ enabled: false }, [release({ tag: "a" })])).toBe(
      "immutable releases are not enabled on this repo",
    );
  });

  it("trusts the newest published release when the setting cannot be read", async () => {
    const older = release({ tag: "old", publishedAt: "2026-01-01T00:00:00Z" });
    const newer = release({ tag: "new", publishedAt: "2026-02-01T00:00:00Z" });
    expect(await blocker(undefined, [older, newer])).toBeUndefined();
    expect(
      await blocker(undefined, [
        { ...older, immutable: false },
        { ...newer, immutable: false },
      ]),
    ).toBe(
      "the immutable releases setting cannot be read and the newest release new is not immutable",
    );
    expect(
      await blocker(undefined, [{ ...older, immutable: false }, newer]),
    ).toBeUndefined();
  });

  it("ignores drafts when it looks for the newest release", async () => {
    const draft = release({
      tag: "d",
      draft: true,
      immutable: false,
      publishedAt: null,
    });
    expect(
      await blocker(undefined, [release({ tag: "p" }), draft]),
    ).toBeUndefined();
  });

  it("lets the first release through when nothing exists to trust", async () => {
    expect(await blocker(undefined)).toBeUndefined();
  });
});
