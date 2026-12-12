import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import scrape, {
  buildRequest,
  type ScrapeInput,
  type ScrapeOutput,
  toOutput,
  vendorMessage,
} from "../functions/scrape.ts";

const { executeHttp } = vi.hoisted(() => ({ executeHttp: vi.fn() }));
vi.mock("@uipath/uipath-typescript/connections", () => ({ executeHttp }));
vi.mock("@uipath/uipath-typescript/core", () => ({
  UiPath: class {
    constructor(readonly ctx: unknown) {}
  },
}));

const root = join(import.meta.dirname, "..");
const readJson = (file: string) =>
  JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;

const schema = scrape.input as {
  properties: Record<string, { description?: string; pattern?: string }>;
};
const acceptsUrl = (url: string) =>
  new RegExp(schema.properties.url.pattern as string).test(url);

const page = (output: ScrapeOutput, links?: string[]) => ({
  success: true,
  data: {
    markdown: output.markdown,
    links,
    metadata: {
      title: output.title,
      description: output.description,
      url: output.url,
      sourceURL: "https://example.com",
      statusCode: output.statusCode,
    },
  },
});

describe("buildRequest", () => {
  it("asks for main-content markdown by default and drops unset fields", () => {
    expect(
      buildRequest({ connection: "c", url: " https://example.com " }),
    ).toEqual({
      url: "https://example.com",
      formats: ["markdown"],
      onlyMainContent: true,
      includeTags: undefined,
      excludeTags: undefined,
      waitFor: undefined,
    });
  });

  it("adds links and splits comma-separated tags", () => {
    expect(
      buildRequest({
        connection: "c",
        url: "https://example.com",
        onlyMainContent: false,
        includeLinks: true,
        includeTags: " article, ,.content ",
        excludeTags: "nav",
        waitFor: 1000,
      }),
    ).toEqual({
      url: "https://example.com",
      formats: ["markdown", "links"],
      onlyMainContent: false,
      includeTags: ["article", ".content"],
      excludeTags: ["nav"],
      waitFor: 1000,
    });
  });

  it("sends no tag list for a blank value", () => {
    expect(
      buildRequest({ connection: "c", url: "https://x.example", includeTags: " , " })
        .includeTags,
    ).toBeUndefined();
  });
});

describe("toOutput", () => {
  it("prefers the final url and joins array metadata", () => {
    expect(
      toOutput({
        success: true,
        data: {
          markdown: "# Hi",
          metadata: {
            title: ["A", "B"],
            sourceURL: "https://x.example",
            url: "https://x.example/",
            statusCode: 200,
          },
        },
      }),
    ).toEqual({
      markdown: "# Hi",
      title: "A, B",
      description: "",
      url: "https://x.example/",
      statusCode: 200,
    });
  });

  it("falls back to the source url and returns links only when asked", () => {
    const response = {
      success: true,
      data: {
        markdown: "",
        links: ["https://a.example"],
        metadata: { sourceURL: "https://x.example", statusCode: 404 },
      },
    };
    expect(toOutput(response)).not.toHaveProperty("links");
    expect(toOutput(response, true)).toMatchObject({
      url: "https://x.example",
      statusCode: 404,
      links: ["https://a.example"],
    });
    expect(toOutput({ success: true, data: { markdown: "" } }, true).links).toEqual([]);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["unsuccessful", { success: false, error: "boom" }],
    ["empty", { success: true }],
  ])("fails with NO_DATA on an %s response", (_label, response) => {
    expect(() => toOutput(response)).toThrow(
      expect.objectContaining({ errorCode: "NO_DATA" }),
    );
  });

  it("keeps the Firecrawl error text in the NO_DATA message", () => {
    expect(() =>
      toOutput({ success: false, error: " DNS resolution failed " }),
    ).toThrow(
      expect.objectContaining({
        errorCode: "NO_DATA",
        message: "Firecrawl returned no page data: DNS resolution failed",
      }),
    );
    expect(() => toOutput({ success: true })).toThrow(
      "Firecrawl returned no page data.",
    );
  });
});

describe("vendorMessage", () => {
  it("uses the Firecrawl error text", () => {
    expect(vendorMessage(402, { success: false, error: "Insufficient credits" }))
      .toBe("Insufficient credits (402)");
  });

  it("falls back for an empty body", () => {
    expect(vendorMessage(500, undefined)).toBe("Firecrawl error (500)");
  });
});

describe("handler", () => {
  const input: ScrapeInput = {
    connection: "my-firecrawl-connection",
    url: "https://example.com",
  };
  const ctx = {} as Parameters<typeof scrape.handler>[1];

  beforeEach(() => executeHttp.mockReset());

  it("posts /v2/scrape through the connection", async () => {
    const output = {
      markdown: "# Example",
      title: "Example",
      description: "",
      url: "https://example.com/",
      statusCode: 200,
    };
    executeHttp.mockResolvedValue({ ok: true, body: page(output) });
    await expect(scrape.handler(input, ctx)).resolves.toEqual(output);
    expect(executeHttp).toHaveBeenCalledWith(
      expect.anything(),
      "my-firecrawl-connection",
      "/v2/scrape",
      "POST",
      { body: buildRequest(input), signal: expect.any(AbortSignal) },
    );
  });

  it("turns a vendor error into a FunctionError with the status in the code", async () => {
    executeHttp.mockResolvedValue({
      ok: false,
      isVendorError: true,
      status: 401,
      body: { success: false, error: "Unauthorized: Invalid token" },
    });
    await expect(scrape.handler(input, ctx)).rejects.toMatchObject({
      errorCode: "FIRECRAWL_401",
      message: "Unauthorized: Invalid token (401)",
    });
  });

  it("reports an Integration Service failure separately", async () => {
    executeHttp.mockResolvedValue({ ok: false, isVendorError: false, status: 403 });
    await expect(scrape.handler(input, ctx)).rejects.toThrow(
      "Integration Service rejected the call (403)",
    );
  });
});

describe("fixtures", () => {
  const names = readdirSync(join(root, "fixtures")).filter((n) =>
    n.endsWith(".json"),
  );

  it("holds a fixture that must pass", () => {
    expect(names.some((n) => !n.endsWith(".fault.json"))).toBe(true);
  });

  for (const name of names) {
    const fixture = readJson(`fixtures/${name}`) as {
      operation: string;
      input: ScrapeInput;
      output?: ScrapeOutput;
    };
    it(`${name} names the operation`, () => {
      expect(fixture.operation).toBe(scrape.name);
    });
    if (name.endsWith(".fault.json")) {
      it(`${name} is rejected by the input schema`, () => {
        expect(acceptsUrl(fixture.input.url)).toBe(false);
      });
    } else {
      it(`${name} matches the mapped response`, () => {
        expect(acceptsUrl(fixture.input.url)).toBe(true);
        const output = fixture.output as ScrapeOutput;
        expect(toOutput(page(output))).toEqual(output);
      });
    }
  }
});

describe("node template", () => {
  it("agrees with package.json and uipath.json", () => {
    const template = readJson("uipath-extensions.json") as {
      operations: { name: string }[];
    };
    const { functions } = readJson("uipath.json") as {
      functions: Record<string, string>;
    };
    expect(readJson("package.json").name).toBe(
      "uipath-extensions.uipath.firecrawl",
    );
    expect(template.operations.map((o) => o.name)).toEqual([scrape.name]);
    expect(functions).toEqual({
      [scrape.name]: "functions/scrape.ts:default",
    });
  });

  it("describes every input property and closes the output", () => {
    for (const [name, property] of Object.entries(schema.properties)) {
      expect(property.description, `input ${name}`).toBeTruthy();
    }
    expect(scrape.output).toMatchObject({ additionalProperties: false });
  });

  it("keeps waitFor within half of Firecrawl's default 60 s timeout", () => {
    expect(schema.properties.waitFor).toMatchObject({ maximum: 30000 });
  });
});

it("rejects missing Markdown and produces an integer status for an unexpected value", () => {
  expect(() => toOutput({ success: true, data: { metadata: { statusCode: 200 } } })).toThrow(
    expect.objectContaining({ errorCode: "NO_DATA" }),
  );
  expect(toOutput({ success: true, data: { markdown: "sample", metadata: { statusCode: "unknown" } } }).statusCode).toBe(0);
});
