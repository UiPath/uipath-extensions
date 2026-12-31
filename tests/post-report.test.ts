import { describe, expect, it, vi } from "vitest";
import type { GateResult } from "../scripts/library.ts";
import {
  actionsIdToken,
  COMMENT_LIMIT,
  fence,
  formatResults,
  GATE_STATUS_PATH,
  GATE_STATUS_SERVICE,
  MARKER,
  postAppStatus,
  postStatus,
  type ReportView,
  renderReport,
  upsertComment,
  visible,
} from "../scripts/post-report.ts";
import { fakeApi, HEAD, REPO } from "./fake-api.ts";

const view = (patch: Partial<ReportView> = {}): ReportView => ({
  node: "acme/data-cleanup",
  version: "1.2.0",
  verdict: "success",
  problems: [],
  results: [{ id: "type-check", status: "pass", findings: [] }],
  runUrl: "https://github.com/UiPath/uipath-extensions/actions/runs/1",
  ...patch,
});

describe("fence", () => {
  it("is longer than every backtick run in the text", () => {
    expect(fence("a")).toBe("```\na\n```");
    expect(fence("a ``` b", "text")).toBe("````text\na ``` b\n````");
    expect(fence("`````` x")).toBe("```````\n`````` x\n```````");
  });
});

describe("visible", () => {
  it("shows bidirectional and zero width characters as escapes", () => {
    const text = `a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x200b)}c`;
    expect(visible(text)).toBe("a\\u202eb\\u200bc");
    expect(visible("plain")).toBe("plain");
  });
});

describe("formatResults", () => {
  it("shows the computed hash for a new registration entry", () => {
    const surfaceHash = "a".repeat(64);
    expect(
      formatResults([
        {
          id: "schema-diff",
          status: "pass",
          findings: [],
          data: { surfaceHash },
        },
      ]),
    ).toContain(`surface_hash: "${surfaceHash}"`);
  });

  it("lists each gate with its findings on one line each", () => {
    const results: GateResult[] = [
      {
        id: "egress",
        status: "fail",
        findings: [
          {
            gate: "egress",
            severity: "error",
            message: "bad\nhost",
            file: "src/a.ts",
            line: 3,
          },
        ],
      },
      { id: "lockfile", status: "review", findings: [] },
    ];
    expect(formatResults(results)).toBe(
      "fail    egress\n    bad host (src/a.ts:3)\nreview  lockfile",
    );
  });
});

describe("renderReport", () => {
  it("renders the verdict and the results as code blocks and points to the pull request diff", () => {
    const text = renderReport(view());
    expect(text.startsWith(MARKER)).toBe(true);
    expect(text).toContain("## Gate report for acme/data-cleanup 1.2.0");
    expect(text).toContain("```text\npass    type-check\n```");
    expect(text).toContain(
      "A person still reads the pull request diff.\n\nNext: a code owner reviews and approves this pull request, then merges it. Publishing usually takes about 5 minutes. The status comment on this pull request follows each step.\n\n### Gate results",
    );
    expect(text).not.toContain("source diff");
    expect(text).toContain(
      "[Workflow run](https://github.com/UiPath/uipath-extensions/actions/runs/1)",
    );
  });

  it("states a failure and keeps problems in a code block", () => {
    const text = renderReport(
      view({
        verdict: "failure",
        problems: ["[click](http://evil) @everyone"],
      }),
    );
    expect(text).toContain(
      "The gates did not pass.\n\nNext: fix the findings below and run uip extension submit again.\n\n```text",
    );
    expect(text).toContain("```text\n[click](http://evil) @everyone\n```");
  });

  it("cannot be broken out of by hostile findings", () => {
    const hostile = "```\n# injected\n```";
    const text = renderReport(
      view({
        results: [
          {
            id: "x",
            status: "fail",
            findings: [{ gate: "x", severity: "error", message: hostile }],
          },
        ],
      }),
    );
    expect(text).toContain("````text\nfail    x\n    ``` # injected ```\n````");
  });

  it("cuts a huge results block", () => {
    const findings = Array.from({ length: 5000 }, () => ({
      gate: "g",
      severity: "error" as const,
      message: "m".repeat(100),
    }));
    const text = renderReport(
      view({ results: [{ id: "g", status: "fail", findings }] }),
    );
    expect(text).toContain("more characters not shown");
    expect(text.length).toBeLessThanOrEqual(COMMENT_LIMIT);
  });
});

describe("upsertComment", () => {
  const path = `repos/${REPO}/issues/7/comments?per_page=100`;
  const body = `${MARKER}\nreport`;

  it("creates a comment when none carries the marker", async () => {
    const { api, calls } = fakeApi({
      getAll: { [path]: [{ id: 1, body: "hi", user: { login: "x" } }] },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls).toEqual([
      {
        method: "POST",
        path: `repos/${REPO}/issues/7/comments`,
        body: { body },
      },
    ]);
  });

  it("updates the comment the workflow posted before", async () => {
    const { api, calls } = fakeApi({
      getAll: {
        [path]: [
          {
            id: 5,
            body: `${MARKER}\nold`,
            user: { login: "github-actions[bot]" },
          },
        ],
      },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: `repos/${REPO}/issues/comments/5`,
        body: { body },
      },
    ]);
  });

  it("marks reports with the uipath-extensions name", () => {
    expect(MARKER).toBe("<!-- uipath-extensions:gate-report -->");
  });

  it("updates a full gate report found by its marker", async () => {
    const { api, calls } = fakeApi({
      getAll: {
        [path]: [
          {
            id: 6,
            body: "<!-- uipath-extensions:gate-report -->\n## Gate report for acme/x 1.0.0\nold",
            user: { login: "github-actions[bot]" },
          },
        ],
      },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ["PATCH", `repos/${REPO}/issues/comments/6`],
    ]);
  });

  it("ignores a comment that copies the marker but comes from someone else", async () => {
    const { api, calls } = fakeApi({
      getAll: { [path]: [{ id: 5, body, user: { login: "attacker" } }] },
    });
    await upsertComment(api, REPO, 7, body);
    expect(calls[0]?.method).toBe("POST");
  });
});

describe("postStatus", () => {
  it("posts the validate context on the head commit with a one line description", async () => {
    const { api, calls } = fakeApi({});
    await postStatus(
      api,
      REPO,
      HEAD,
      "failure",
      `two\nlines ${"x".repeat(300)}`,
      "https://example.test/run",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: `repos/${REPO}/statuses/${HEAD}`,
      body: {
        state: "failure",
        context: "validate",
        target_url: "https://example.test/run",
      },
    });
    const description = String(calls[0]?.body?.description);
    expect(description).toHaveLength(140);
    expect(description).not.toContain("\n");
  });
});

const TOKEN_ENV = {
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.test/oidc?api=1",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret",
};

const answer = (status: number, body = "") =>
  vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(body || null, { status }),
  );

describe("actionsIdToken", () => {
  it.each([
    ["both", {}],
    [
      "the request token",
      { ACTIONS_ID_TOKEN_REQUEST_URL: "https://t.test/?a=1" },
    ],
    ["the request url", { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "x" }],
  ])("throws when %s is missing", async (_name, env) => {
    const fetchFn = answer(200);
    await expect(
      actionsIdToken(env, GATE_STATUS_SERVICE, fetchFn),
    ).rejects.toThrow("the job has no id-token permission");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("asks for the audience with the bearer request token and returns the value", async () => {
    const fetchFn = answer(200, JSON.stringify({ value: "x" }));
    expect(await actionsIdToken(TOKEN_ENV, GATE_STATUS_SERVICE, fetchFn)).toBe(
      "x",
    );
    expect(fetchFn).toHaveBeenCalledWith(
      "https://token.test/oidc?api=1&audience=https%3A%2F%2Fcla.prd.uipath.systems",
      {
        headers: {
          Authorization: "bearer request-secret",
          Accept: "application/json; api-version=2.0",
        },
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("masks the token in the job log before returning it", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => {
      lines.push(String(line));
    });
    try {
      await actionsIdToken(
        TOKEN_ENV,
        GATE_STATUS_SERVICE,
        answer(200, JSON.stringify({ value: "secret-token" })),
      );
    } finally {
      spy.mockRestore();
    }
    expect(lines).toEqual(["::add-mask::secret-token"]);
  });

  it("throws the status without the request token on a non-2xx answer", async () => {
    const error = await actionsIdToken(
      TOKEN_ENV,
      GATE_STATUS_SERVICE,
      answer(403, "request-secret"),
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("403");
    expect((error as Error).message).not.toContain("request-secret");
  });

  it("gives the request a deadline and surfaces its timeout", async () => {
    const { fetchFn, signals } = timesOut();
    const error = await actionsIdToken(
      TOKEN_ENV,
      GATE_STATUS_SERVICE,
      fetchFn,
    ).catch((e: Error) => e);
    expect((error as Error).name).toBe("TimeoutError");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["no value", {}],
    ["an empty value", { value: "" }],
    ["a value that is not a string", { value: 7 }],
  ])("throws on a response with %s", async (_name, body) => {
    await expect(
      actionsIdToken(
        TOKEN_ENV,
        GATE_STATUS_SERVICE,
        answer(200, JSON.stringify(body)),
      ),
    ).rejects.toThrow("the id token response has no value");
  });
});

describe("postAppStatus", () => {
  const input = {
    sha: HEAD,
    state: "failure" as const,
    description: `two\nlines ${"x".repeat(300)}`,
    targetUrl: "https://github.com/UiPath/uipath-extensions/actions/runs/9",
  };

  it("posts the token and the status as json to the service path", async () => {
    const fetchFn = answer(204);
    await postAppStatus(fetchFn, "oidc-token", input);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(`${GATE_STATUS_SERVICE}${GATE_STATUS_PATH}`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "content-type": "application/json" });
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      token: "oidc-token",
      sha: HEAD,
      state: "failure",
      description: expect.any(String),
      target_url: input.targetUrl,
    });
    expect(body.description).toHaveLength(140);
    expect(body.description).not.toContain("\n");
  });

  it("posts to another service when given one", async () => {
    const fetchFn = answer(204);
    await postAppStatus(fetchFn, "t", input, "https://service.test");
    expect(fetchFn.mock.calls[0]?.[0]).toBe("https://service.test/gate/status");
  });

  it("throws the status and the text of a 400 without the token", async () => {
    const fetchFn = answer(400, "target_url must name this run");
    const error = await postAppStatus(
      fetchFn,
      "oidc-token",
      input,
      GATE_STATUS_SERVICE,
      0,
    ).catch((e: Error) => e);
    expect((error as Error).message).toBe(
      "the gate status service answered 400: target_url must name this run",
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("cuts the answer text to 200 characters", async () => {
    const fetchFn = answer(502, "y".repeat(500));
    const error = await postAppStatus(
      fetchFn,
      "oidc-token",
      input,
      GATE_STATUS_SERVICE,
      0,
    ).catch((e: Error) => e);
    expect((error as Error).message).toBe(
      `the gate status service answered 502: ${"y".repeat(200)}`,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("retries once after a 5xx or a failed request, then resolves", async () => {
    const responses = [
      new Response(null, { status: 503 }),
      new Response(null, { status: 204 }),
    ];
    const fetchFn = vi.fn(async () => {
      const next = responses.shift();
      if (!next) throw new Error("no more answers");
      return next;
    });
    await expect(
      postAppStatus(fetchFn, "oidc-token", input, GATE_STATUS_SERVICE, 0),
    ).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => {
      if (failing.mock.calls.length === 1) throw new TypeError("fetch failed");
      return new Response(null, { status: 204 });
    });
    await expect(
      postAppStatus(failing, "oidc-token", input, GATE_STATUS_SERVICE, 0),
    ).resolves.toBeUndefined();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("resolves on a 204", async () => {
    await expect(
      postAppStatus(answer(204), "oidc-token", input),
    ).resolves.toBeUndefined();
  });

  it("gives the post a deadline and surfaces its timeout", async () => {
    const { fetchFn, signals } = timesOut();
    const error = await postAppStatus(
      fetchFn,
      "oidc-token",
      input,
      GATE_STATUS_SERVICE,
      0,
    ).catch((e: Error) => e);
    expect((error as Error).name).toBe("TimeoutError");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});

const timesOut = () => {
  const signals: unknown[] = [];
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  }) as unknown as typeof fetch;
  return { fetchFn, signals };
};
